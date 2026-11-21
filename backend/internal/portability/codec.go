// Package portability implements bounded, lossless file adapters. Mapping,
// ownership, duplicate decisions and commits belong to the application service.
package portability

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/xuri/excelize/v2"
)

type Format string

const (
	CSV  Format = "csv"
	TSV  Format = "tsv"
	XLSX Format = "xlsx"
)

var (
	ErrSize      = errors.New("file exceeds the configured byte limit")
	ErrRows      = errors.New("file exceeds the configured data-row limit")
	ErrStructure = errors.New("unsupported or unsafe spreadsheet structure")
)

type Limits struct {
	MaxBytes      int64
	MaxRows       int
	MaxUnzipBytes int64
	MaxColumns    int
}

func (l Limits) defaults() Limits {
	if l.MaxBytes <= 0 {
		l.MaxBytes = 10 << 20
	}
	if l.MaxRows <= 0 {
		l.MaxRows = 10000
	}
	if l.MaxUnzipBytes <= 0 {
		l.MaxUnzipBytes = 64 << 20
	}
	if l.MaxColumns <= 0 {
		l.MaxColumns = 256
	}
	return l
}

type Options struct {
	Limits    Limits
	Sheet     string
	Delimiter rune
}
type Row struct {
	Number int      `json:"number"`
	Values []string `json:"values"`
}
type Table struct {
	Columns []string `json:"columns"`
	Rows    []Row    `json:"rows"`
	Sheets  []string `json:"sheets,omitempty"`
}

// Read retains strings and physical row numbers; it never evaluates formulas.
// Worksheet choice is explicit for workbooks with more than one sheet.
func Read(ctx context.Context, format Format, input io.Reader, opts Options) (Table, error) {
	l := opts.Limits.defaults()
	if err := ctx.Err(); err != nil {
		return Table{}, err
	}
	data, err := io.ReadAll(io.LimitReader(input, l.MaxBytes+1))
	if err != nil {
		return Table{}, err
	}
	return ReadBytes(ctx, format, data, opts)
}

// ReadBytes processes an already bounded upload without copying its raw bytes.
func ReadBytes(ctx context.Context, format Format, data []byte, opts Options) (Table, error) {
	l := opts.Limits.defaults()
	if int64(len(data)) > l.MaxBytes {
		return Table{}, ErrSize
	}
	if err := ctx.Err(); err != nil {
		return Table{}, err
	}
	switch format {
	case CSV, TSV:
		if !utf8.Valid(data) {
			return Table{}, errors.New("file must use UTF-8 encoding")
		}
		r := csv.NewReader(bytes.NewReader(bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})))
		r.FieldsPerRecord = -1
		if format == TSV {
			r.Comma = '\t'
		} else if opts.Delimiter != 0 {
			r.Comma = opts.Delimiter
		}
		table := Table{Rows: []Row{}}
		for {
			if err := ctx.Err(); err != nil {
				return Table{}, err
			}
			values, err := r.Read()
			if err == io.EOF {
				break
			}
			if err != nil {
				return Table{}, fmt.Errorf("read delimited file: %w", err)
			}
			line, _ := r.FieldPos(0)
			if err := appendRow(&table, values, line, l); err != nil {
				return Table{}, err
			}
		}
		if len(table.Columns) == 0 {
			return Table{}, errors.New("file has no header")
		}
		return table, nil
	case XLSX:
		return readWorkbook(ctx, data, opts, l)
	default:
		return Table{}, errors.New("supported formats are CSV, TSV and XLSX")
	}
}
func appendRow(t *Table, values []string, line int, l Limits) error {
	if len(values) > l.MaxColumns {
		return fmt.Errorf("%w: too many columns at row %d", ErrStructure, line)
	}
	blank := true
	for _, v := range values {
		if !utf8.ValidString(v) {
			return errors.New("invalid UTF-8 cell")
		}
		if strings.TrimSpace(v) != "" {
			blank = false
		}
	}
	if blank {
		return nil
	}
	if len(t.Columns) == 0 {
		t.Columns = append([]string(nil), values...)
		return nil
	}
	if len(t.Rows) >= l.MaxRows {
		return ErrRows
	}
	t.Rows = append(t.Rows, Row{Number: line, Values: append([]string(nil), values...)})
	return nil
}
func readWorkbook(ctx context.Context, data []byte, opts Options, l Limits) (Table, error) {
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return Table{}, fmt.Errorf("unreadable XLSX: %w", err)
	}
	if len(z.File) > 2048 {
		return Table{}, ErrStructure
	}
	var total uint64
	for _, entry := range z.File {
		if err := ctx.Err(); err != nil {
			return Table{}, err
		}
		name := entry.Name
		clean := path.Clean(name)
		if strings.Contains(name, "\\") || strings.HasPrefix(clean, "/") || clean == ".." || strings.HasPrefix(clean, "../") {
			return Table{}, ErrStructure
		}
		if entry.UncompressedSize64 > uint64(l.MaxUnzipBytes) || total > uint64(l.MaxUnzipBytes)-entry.UncompressedSize64 {
			return Table{}, fmt.Errorf("%w: unpacked size", ErrSize)
		}
		total += entry.UncompressedSize64
	}
	f, err := excelize.OpenReader(bytes.NewReader(data), excelize.Options{UnzipSizeLimit: l.MaxUnzipBytes, UnzipXMLSizeLimit: min(l.MaxUnzipBytes, 8<<20)})
	if err != nil {
		return Table{}, fmt.Errorf("unreadable XLSX: %w", err)
	}
	defer f.Close()
	names := f.GetSheetList()
	if len(names) == 0 {
		return Table{}, errors.New("workbook has no worksheets")
	}
	sheet := opts.Sheet
	if sheet == "" {
		if len(names) != 1 {
			return Table{Sheets: names}, errors.New("select a worksheet before importing")
		}
		sheet = names[0]
	}
	found := false
	for _, name := range names {
		if name == sheet {
			found = true
		}
	}
	if !found {
		return Table{}, errors.New("worksheet does not exist")
	}
	rows, err := f.Rows(sheet)
	if err != nil {
		return Table{}, err
	}
	defer rows.Close()
	table := Table{Sheets: names, Rows: []Row{}}
	line := 0
	for rows.Next() {
		if err := ctx.Err(); err != nil {
			return Table{}, err
		}
		line++
		// Bound sparse and empty physical ranges independently of accepted data rows.
		if line > l.MaxRows*10+1 {
			return Table{}, fmt.Errorf("%w: worksheet row range", ErrStructure)
		}
		values, err := rows.Columns()
		if err != nil {
			return Table{}, err
		}
		if len(values) > l.MaxColumns {
			return Table{}, ErrStructure
		}
		for col := range values {
			cell, _ := excelize.CoordinatesToCellName(col+1, line)
			formula, err := f.GetCellFormula(sheet, cell)
			if err != nil {
				return Table{}, err
			}
			if formula != "" {
				return Table{}, fmt.Errorf("formula cell %s must be replaced with a value", cell)
			}
		}
		if err := appendRow(&table, values, line, l); err != nil {
			return Table{}, err
		}
	}
	if err := rows.Error(); err != nil {
		return Table{}, err
	}
	if len(table.Columns) == 0 {
		return Table{}, errors.New("worksheet has no header")
	}
	return table, nil
}

const Version = "openbudget/1"

var Headers = []string{"schema_version", "text_encoding", "source", "source_account", "source_id", "record_type", "category_path", "amount", "currency", "occurred_on", "description", "conversion"}

// Record stores machine fields as strings, including IDs and exact amounts.
// Category paths are JSON arrays so category names containing '/' are lossless.
type Record struct {
	Source        string          `json:"source"`
	SourceAccount string          `json:"source_account"`
	SourceID      string          `json:"source_id"`
	RecordType    string          `json:"record_type"`
	CategoryPath  []string        `json:"category_path"`
	Amount        string          `json:"amount"`
	Currency      string          `json:"currency"`
	OccurredOn    string          `json:"occurred_on"`
	Description   string          `json:"description"`
	Conversion    json.RawMessage `json:"conversion"`
}

func dangerous(s string) bool {
	v := strings.TrimLeftFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || r == '\ufeff' })
	return v != "" && strings.ContainsRune("=+-@", rune(v[0]))
}
func escape(s string) string {
	// CSV readers normalize CRLF even inside quoted fields. Escape carriage
	// returns and literal backslashes before CSV encoding to retain exact text.
	s = strings.NewReplacer(`\`, `\\`, "\r", `\r`).Replace(s)
	if strings.HasPrefix(s, "'") || dangerous(s) {
		return "'" + s
	}
	return s
}
func unescape(s string) string {
	if strings.HasPrefix(s, "'") {
		s = s[1:]
	}
	return strings.NewReplacer(`\\`, `\`, `\r`, "\r").Replace(s)
}
func recordValues(r Record, encoding string) ([]string, error) {
	p, err := json.Marshal(r.CategoryPath)
	if err != nil {
		return nil, err
	}
	conversion := string(r.Conversion)
	if conversion != "" && !json.Valid(r.Conversion) {
		return nil, errors.New("invalid conversion JSON")
	}
	values := []string{Version, encoding, r.Source, r.SourceAccount, r.SourceID, r.RecordType, string(p), r.Amount, r.Currency, r.OccurredOn, r.Description, conversion}
	for i, v := range values {
		if !utf8.ValidString(v) {
			return nil, errors.New("invalid UTF-8 record")
		}
		if encoding == "spreadsheet-safe-v1" && i >= 2 {
			values[i] = escape(v)
		}
	}
	return values, nil
}

// Write exports every supplied record in its supplied order. Services must
// obtain the complete filtered collection rather than only the current page.
func Write(ctx context.Context, format Format, out io.Writer, records []Record) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	switch format {
	case CSV, TSV:
		w := csv.NewWriter(out)
		w.UseCRLF = true
		if format == TSV {
			w.Comma = '\t'
		}
		if err := w.Write(Headers); err != nil {
			return err
		}
		for _, r := range records {
			if err := ctx.Err(); err != nil {
				return err
			}
			values, err := recordValues(r, "spreadsheet-safe-v1")
			if err != nil {
				return err
			}
			if err = w.Write(values); err != nil {
				return err
			}
		}
		w.Flush()
		return w.Error()
	case XLSX:
		f := excelize.NewFile()
		defer f.Close()
		sheet := f.GetSheetList()[0]
		write := func(row int, values []string) error {
			for col, v := range values {
				if utf8.RuneCountInString(v) > 32767 {
					return errors.New("spreadsheet cell exceeds Excel text limit")
				}
				cell, err := excelize.CoordinatesToCellName(col+1, row)
				if err != nil {
					return err
				}
				if err = f.SetCellStr(sheet, cell, v); err != nil {
					return err
				}
			}
			return nil
		}
		if err := write(1, Headers); err != nil {
			return err
		}
		for i, r := range records {
			if err := ctx.Err(); err != nil {
				return err
			}
			values, err := recordValues(r, "plain")
			if err != nil {
				return err
			}
			if err = write(i+2, values); err != nil {
				return err
			}
		}
		return f.Write(out)
	default:
		return errors.New("supported formats are CSV, TSV and XLSX")
	}
}

// DecodePortable recognizes only the explicitly versioned portable schema.
// It does not classify reliable IDs, approve rows, or mutate existing data.
func DecodePortable(t Table) ([]Record, error) {
	columns := map[string]int{}
	for i, k := range t.Columns {
		if _, exists := columns[k]; exists {
			return nil, errors.New("duplicate column name")
		}
		columns[k] = i
	}
	for _, k := range Headers {
		if _, ok := columns[k]; !ok {
			return nil, fmt.Errorf("missing portable column %s", k)
		}
	}
	result := []Record{}
	for _, row := range t.Rows {
		get := func(key string) string {
			i := columns[key]
			if i >= len(row.Values) {
				return ""
			}
			return row.Values[i]
		}
		if get("schema_version") != Version {
			return nil, fmt.Errorf("row %d: unsupported schema version", row.Number)
		}
		encoding := get("text_encoding")
		if encoding != "plain" && encoding != "spreadsheet-safe-v1" {
			return nil, fmt.Errorf("row %d: unsupported text encoding", row.Number)
		}
		text := func(key string) string {
			v := get(key)
			if encoding == "spreadsheet-safe-v1" {
				return unescape(v)
			}
			return v
		}
		var p []string
		if err := json.Unmarshal([]byte(text("category_path")), &p); err != nil {
			return nil, fmt.Errorf("row %d: invalid category path", row.Number)
		}
		c := text("conversion")
		if c != "" && !json.Valid([]byte(c)) {
			return nil, fmt.Errorf("row %d: invalid conversion context", row.Number)
		}
		result = append(result, Record{Source: text("source"), SourceAccount: text("source_account"), SourceID: text("source_id"), RecordType: text("record_type"), CategoryPath: p, Amount: text("amount"), Currency: text("currency"), OccurredOn: text("occurred_on"), Description: text("description"), Conversion: optionalJSON(c)})
	}
	return result, nil
}

func optionalJSON(value string) json.RawMessage {
	if value == "" {
		return nil
	}
	return json.RawMessage(value)
}
