package repositories

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

func loadImport(ctx context.Context, tx pgx.Tx, userID int64, id string) (models.ImportJob, error) {
	var job models.ImportJob
	var table, config, result []byte
	err := tx.QueryRow(ctx, `SELECT id::text,status,version,history_revision,category_revision,reporting_revision,source_format,source_table,configuration,result,created_at,updated_at FROM import_jobs WHERE id=$1::uuid AND user_id=$2`, id, userID).Scan(&job.ID, &job.Status, &job.Version, &job.HistoryRevision, &job.CategoryRevision, &job.ReportingRevision, &job.SourceFormat, &table, &config, &result, &job.CreatedAt, &job.UpdatedAt)
	if err != nil {
		return job, err
	}
	var history, category, reporting int64
	if err = tx.QueryRow(ctx, `SELECT history_revision,category_order_revision,reporting_revision FROM users WHERE id=$1`, userID).Scan(&history, &category, &reporting); err != nil {
		return job, err
	}
	job.ETag = fmt.Sprintf("\"import-%s-%d\"", job.ID, job.Version)
	if err = json.Unmarshal(table, &job.Table); err != nil {
		return job, err
	}
	if len(config) > 0 && string(config) != "null" {
		var c models.ImportConfig
		if err = json.Unmarshal(config, &c); err != nil {
			return job, err
		}
		job.Configuration = &c
	}
	if len(result) > 0 && string(result) != "null" {
		var r storedImportResult
		if err = json.Unmarshal(result, &r); err != nil {
			return job, err
		}
		job.Result = &r.ImportResult
		job.Rows = r.Rows
		job.ValidCount, job.InvalidCount, job.CandidateCount, job.KnownCount = r.ValidCount, r.InvalidCount, r.CandidateCount, r.KnownCount
	}
	job.Stale = job.Status == "draft" && job.Configuration != nil && (job.HistoryRevision != history || job.CategoryRevision != category || job.ReportingRevision != reporting)
	if job.Rows == nil {
		job.Rows = []models.ImportRowPreview{}
	}
	return job, nil
}
func evaluateImport(ctx context.Context, tx pgx.Tx, userID int64, job *models.ImportJob, prepare func(models.ImportRowPreview, string, *string) (*models.ConversionSnapshot, error)) error {
	if job.Configuration == nil {
		return nil
	}
	cfg := job.Configuration
	var target, localSource string
	err := tx.QueryRow(ctx, `SELECT u.main_currency,m.source_id::text FROM users u CROSS JOIN installation_metadata m WHERE u.id=$1 AND m.singleton`, userID).Scan(&target, &localSource)
	if err != nil {
		return err
	}
	columns := map[string]int{}
	for i, name := range job.Table.Columns {
		if _, ok := columns[name]; ok {
			return fmt.Errorf("duplicate source column")
		}
		columns[name] = i
	}
	for _, required := range []string{"record_type", "category_path", "amount", "currency", "occurred_on"} {
		if _, ok := columns[cfg.Columns[required]]; !ok || cfg.Columns[required] == "" {
			return fmt.Errorf("required source column is not mapped: %s", required)
		}
	}
	type category struct {
		typ    models.RecordType
		name   string
		parent *int64
	}
	categories := map[int64]category{}
	rows, err := tx.Query(ctx, `SELECT id,record_type,name,parent_id FROM categories WHERE user_id=$1`, userID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id int64
		var c category
		if err = rows.Scan(&id, &c.typ, &c.name, &c.parent); err != nil {
			rows.Close()
			return err
		}
		categories[id] = c
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	// Use PostgreSQL's lower() for proposed paths too, matching the category
	// uniqueness index and the lookup performed during commit.
	names := []string{}
	for _, c := range categories {
		names = append(names, c.name)
	}
	for _, mapping := range cfg.Categories {
		names = append(names, mapping.CreatePath...)
	}
	folded := map[string]string{}
	if len(names) > 0 {
		foldRows, e := tx.Query(ctx, `SELECT name,lower(name) FROM unnest($1::text[]) AS name`, names)
		if e != nil {
			return e
		}
		for foldRows.Next() {
			var name, lower string
			if e = foldRows.Scan(&name, &lower); e != nil {
				foldRows.Close()
				return e
			}
			folded[name] = lower
		}
		e = foldRows.Err()
		foldRows.Close()
		if e != nil {
			return e
		}
	}
	known := map[string]bool{}
	rows, err = tx.Query(ctx, `SELECT source,source_account,source_id FROM record_provenance WHERE user_id=$1`, userID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var a, b, c string
		if err = rows.Scan(&a, &b, &c); err != nil {
			rows.Close()
			return err
		}
		known[a+"\x00"+b+"\x00"+c] = true
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	candidates := map[string]bool{}
	rows, err = tx.Query(ctx, `SELECT id,record_type,category_id,occurred_on::text,amount_minor::text,currency,COALESCE(description,'') FROM records WHERE user_id=$1`, userID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, categoryID int64
		var typ, date, minor, currency, description string
		if err = rows.Scan(&id, &typ, &categoryID, &date, &minor, &currency, &description); err != nil {
			rows.Close()
			return err
		}
		known[localSource+"\x00"+strconv.FormatInt(userID, 10)+"\x00"+strconv.FormatInt(id, 10)] = true
		p, ok := money.Precision(currency)
		if !ok {
			rows.Close()
			return fmt.Errorf("invalid stored currency")
		}
		units, e := money.ParseUnits(minor, 0, false)
		if e != nil {
			rows.Close()
			return e
		}
		key := fmt.Sprintf("%s\x00%d\x00%s\x00%s\x00%s\x00%s", typ, categoryID, date, money.FormatUnits(units, p), currency, description)
		candidates[key] = true
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	get := func(row []string, field string) string {
		index, ok := columns[cfg.Columns[field]]
		if !ok || index >= len(row) {
			return ""
		}
		return row[index]
	}
	seenKnown := map[string]bool{}
	seenCandidates := map[string]bool{}
	plannedParents := map[string]string{}
	for _, row := range job.Table.Rows {
		v := models.ImportRowPreview{Number: row.Number, Status: "valid"}
		reject := func(message string) { v.Status = "invalid"; v.Message = message }
		if idx, ok := columns["__openbudget_portable_error"]; ok && idx < len(row.Values) && row.Values[idx] != "" {
			reject(row.Values[idx])
		}
		v.RecordType = models.RecordType(get(row.Values, "record_type"))
		v.CategoryPath = get(row.Values, "category_path")
		v.Amount = get(row.Values, "amount")
		sourceCurrency := get(row.Values, "currency")
		v.Currency = cfg.Currencies[sourceCurrency]
		v.OccurredOn = get(row.Values, "occurred_on")
		v.Description = get(row.Values, "description")
		v.Source = get(row.Values, "source")
		v.SourceAccount = get(row.Values, "source_account")
		v.SourceID = get(row.Values, "source_id")
		v.SourceConversion = json.RawMessage(get(row.Values, "conversion"))
		if v.Status != "valid" {
		} else if v.RecordType != models.Income && v.RecordType != models.Expense {
			reject("Map a valid record type.")
		} else if v.Currency == "" {
			reject("Map the source currency.")
		} else if _, ok := money.Precision(v.Currency); !ok {
			reject("Unsupported currency.")
		} else if _, e := time.Parse("2006-01-02", v.OccurredOn); e != nil {
			reject("Occurrence date must use YYYY-MM-DD.")
		} else if utf8.RuneCountInString(v.Description) > 128 {
			reject("Description exceeds 128 characters.")
		} else if p, ok := money.Precision(v.Currency); ok {
			units, e := money.ParseUnits(v.Amount, p, true)
			if e != nil {
				reject("Amount does not match currency precision.")
			} else {
				v.Amount = money.FormatUnits(units, p)
			}
		}
		if v.Status == "valid" {
			found := false
			for _, m := range cfg.Categories {
				if m.RecordType == v.RecordType && m.SourcePath == v.CategoryPath {
					if found {
						reject("Category mapping is ambiguous.")
						break
					}
					found = true
					if m.TargetID != nil {
						c, ok := categories[*m.TargetID]
						if !ok || c.typ != v.RecordType {
							reject("Mapped category does not belong to this account and type.")
						} else {
							v.TargetCategoryID = m.TargetID
						}
					} else if len(m.CreatePath) > 0 && len(m.CreatePath) <= 5 {
						valid := true
						for _, name := range m.CreatePath {
							if strings.TrimSpace(name) != name || name == "" || utf8.RuneCountInString(name) > 128 {
								valid = false
							}
						}
						if !valid {
							reject("Invalid category creation path.")
						} else {
							v.CreatePath = m.CreatePath
							var parent *int64
							allExisting := true
							for _, name := range m.CreatePath {
								var match *int64
								for id, cat := range categories {
									if cat.typ == v.RecordType && folded[cat.name] == folded[name] {
										candidate := id
										match = &candidate
										if !allExisting || !sameID(parent, cat.parent) {
											reject("Category name exists in another path.")
										}
										break
									}
								}
								if v.Status != "valid" {
									break
								}
								if match == nil {
									allExisting = false
									parent = nil
								} else {
									parent = match
								}
							}
							if allExisting && parent != nil {
								id := *parent
								v.TargetCategoryID = &id
								v.CreatePath = nil
							}
						}
					} else {
						reject("Choose or explicitly create a category.")
					}
				}
			}
			if !found {
				reject("Map the full category path.")
			}
		}
		if v.Status == "valid" {
			// A file can declare its source namespace while some rows have no ID.
			// Such rows use business-field candidate detection, never a reliable ID.
			partial := v.SourceID != "" && (v.Source == "" || v.SourceAccount == "")
			if partial || len(v.Source) > 256 || len(v.SourceAccount) > 256 || len(v.SourceID) > 256 {
				reject("Source identifiers must all be present and at most 256 characters.")
			}
			if v.SourceID == "" {
				v.Source, v.SourceAccount = "", ""
			}
		}
		knownKey, candidateKey := "", ""
		if v.Status == "valid" && v.Source != "" {
			knownKey = v.Source + "\x00" + v.SourceAccount + "\x00" + v.SourceID
			if known[knownKey] || seenKnown[knownKey] {
				v.Status = "known"
				v.Message = "Known source identifier; this row will be skipped."
			}
		}
		if v.Status == "valid" {
			categoryKey := ""
			if v.TargetCategoryID != nil {
				categoryKey = fmt.Sprint(*v.TargetCategoryID)
			} else {
				normalizedPath := make([]string, len(v.CreatePath))
				for i, name := range v.CreatePath {
					normalizedPath[i] = folded[name]
				}
				encoded, _ := json.Marshal(normalizedPath)
				categoryKey = "path:" + string(encoded)
			}
			candidateKey = fmt.Sprintf("%s\x00%s\x00%s\x00%s\x00%s\x00%s", v.RecordType, categoryKey, v.OccurredOn, v.Amount, v.Currency, v.Description)
			if candidates[candidateKey] || seenCandidates[candidateKey] {
				v.Status = "candidate"
				v.Message = "Choose whether to skip or add this possible duplicate."
			}
		}

		if v.Status == "valid" || v.Status == "candidate" {
			manual := cfg.ManualRates[strconv.Itoa(v.Number)]
			var mp *string
			if manual != "" {
				mp = &manual
			}
			conversion, e := prepare(v, target, mp)
			if e != nil || conversion == nil {
				reject("Resolve the exchange rate for this row.")
			} else {
				v.Conversion = conversion
			}
		}
		if (v.Status == "valid" || v.Status == "candidate") && len(v.CreatePath) > 0 && cfg.Decisions[strconv.Itoa(v.Number)] != "skip" {
			pending := map[string]string{}
			parentPath := ""
			for _, name := range v.CreatePath {
				normalized := folded[name]
				nodeKey := string(v.RecordType) + "\x00" + normalized
				if parent, exists := plannedParents[nodeKey]; exists && parent != parentPath {
					reject("Proposed category name conflicts with another path in this import.")
					break
				}
				if parent, exists := pending[nodeKey]; exists && parent != parentPath {
					reject("Proposed category name conflicts within this path.")
					break
				}
				pending[nodeKey] = parentPath
				parentPath += fmt.Sprintf("%d:%s", len(normalized), normalized)
			}
			if v.Status != "invalid" {
				for k, parent := range pending {
					plannedParents[k] = parent
				}
			}
		}
		if v.Status == "valid" || v.Status == "candidate" {
			if candidateKey != "" {
				seenCandidates[candidateKey] = true
			}
			decision := cfg.Decisions[strconv.Itoa(v.Number)]
			if knownKey != "" && (v.Status == "valid" || decision == "add") {
				seenKnown[knownKey] = true
			}
		}

		switch v.Status {
		case "invalid":
			job.InvalidCount++
		case "known":
			job.KnownCount++
		case "candidate":
			job.CandidateCount++
			job.ValidCount++
		default:
			job.ValidCount++
		}
		job.Rows = append(job.Rows, v)
	}
	return nil
}
