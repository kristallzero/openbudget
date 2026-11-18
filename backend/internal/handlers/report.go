package handlers

import (
	"fmt"
	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"strconv"
	"time"
)

func (a *API) overview(c *gin.Context) {
	f := models.ReportFilter{Currency: c.Query("currency"), Level: 1}
	if raw := c.Query("level"); raw != "" {
		level, e := strconv.Atoi(raw)
		if e != nil || level < 1 || level > 5 {
			fail(c, 400, "VALIDATION_ERROR", "Invalid category level.")
			return
		}
		f.Level = level
	}
	mode := c.DefaultQuery("period", "month")
	interval := c.DefaultQuery("interval", "month")
	account, err := a.service.Account(c, userID(c))
	if err != nil {
		failError(c, err)
		return
	}
	loc, err := time.LoadLocation(account.Preferences.Timezone)
	if err != nil {
		failError(c, err)
		return
	}
	today := time.Now().In(loc)
	switch mode {
	case "all":
		if c.Query("date_from") != "" || c.Query("date_to") != "" {
			fail(c, 400, "VALIDATION_ERROR", "All time cannot have date bounds.")
			return
		}
	case "custom":
		f.DateFrom = c.Query("date_from")
		f.DateTo = c.Query("date_to")
		if f.DateFrom == "" || f.DateTo == "" {
			fail(c, 400, "VALIDATION_ERROR", "Custom period requires both dates.")
			return
		}
	case "month", "year":
		year := today.Year()
		month := int(today.Month())
		if raw := c.Query("year"); raw != "" {
			year, err = strconv.Atoi(raw)
			if err != nil || year < 1 || year > 9999 {
				fail(c, 400, "VALIDATION_ERROR", "Invalid year.")
				return
			}
		}
		if mode == "month" {
			if raw := c.Query("month"); raw != "" {
				month, err = strconv.Atoi(raw)
				if err != nil || month < 1 || month > 12 {
					fail(c, 400, "VALIDATION_ERROR", "Invalid month.")
					return
				}
			}
			first := time.Date(year, time.Month(month), 1, 0, 0, 0, 0, time.UTC)
			f.DateFrom = first.Format("2006-01-02")
			f.DateTo = first.AddDate(0, 1, -1).Format("2006-01-02")
		} else {
			f.DateFrom = fmt.Sprintf("%04d-01-01", year)
			f.DateTo = fmt.Sprintf("%04d-12-31", year)
		}
	default:
		fail(c, 400, "VALIDATION_ERROR", "Invalid period.")
		return
	}
	if value := c.Query("category_id"); value != "" {
		id, e := strconv.ParseInt(value, 10, 64)
		if e != nil || id < 1 {
			fail(c, 400, "VALIDATION_ERROR", "Invalid category.")
			return
		}
		f.CategoryID = &id
	}
	if value := c.Query("subtree"); value != "" {
		f.Subtree, err = strconv.ParseBool(value)
		if err != nil {
			fail(c, 400, "VALIDATION_ERROR", "Invalid subtree.")
			return
		}
	}
	report, err := a.service.Report(c, userID(c), f, interval)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(200, report)
}
