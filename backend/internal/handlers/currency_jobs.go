package handlers

import (
	"encoding/json"
	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"net/http"
	"regexp"
	"strconv"
)

var jobIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func validJobID(c *gin.Context) (string, bool) {
	id := c.Param("job_id")
	if !jobIDPattern.MatchString(id) {
		fail(c, 400, "VALIDATION_ERROR", "Invalid currency preview ID.")
		return "", false
	}
	return id, true
}
func (a *API) getCurrencyJob(c *gin.Context) {
	id, ok := validJobID(c)
	if !ok {
		return
	}
	job, err := a.service.CurrencyJob(c, userID(c), id)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", job.ETag)
	c.JSON(200, job)
}
func (a *API) currencyWrite(c *gin.Context, action models.CurrencyJobAction, status int) {
	key, tag, body, ok := mutationInput(c, action.Operation != "create")
	if !ok {
		return
	}
	action.ETag = tag
	switch action.Operation {
	case "create":
		var req struct {
			Target string `json:"target_currency"`
		}
		if !bindJSON(c, &req, "Invalid currency preview.") {
			return
		}
		action.Target = req.Target
	case "resolve":
		var raw map[string]json.RawMessage
		if json.Unmarshal(body, &raw) != nil || len(raw) == 0 {
			fail(c, 400, "VALIDATION_ERROR", "A rate or approval is required.")
			return
		}
		for name, value := range raw {
			if name != "manual_rate" && name != "approved" || string(value) == "null" {
				fail(c, 400, "VALIDATION_ERROR", "Invalid preview field.")
				return
			}
		}
		var req struct {
			ManualRate *string `json:"manual_rate"`
			Approved   *bool   `json:"approved"`
		}
		if !bindJSON(c, &req, "Invalid preview resolution.") {
			return
		}
		action.ManualRate = req.ManualRate
		action.Approve = req.Approved
	default:
		if len(body) > 0 {
			fail(c, 400, "VALIDATION_ERROR", "Request body is not accepted.")
			return
		}
	}
	fp := a.service.RequestFingerprint(c.Request.Method, c.Request.URL.RequestURI(), tag, body)
	job, err := a.service.CurrencyJobMutation(c, userID(c), key, fp, action)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", job.ETag)
	c.JSON(status, job)
}
func (a *API) createCurrencyJob(c *gin.Context) {
	a.currencyWrite(c, models.CurrencyJobAction{Operation: "create"}, http.StatusCreated)
}
func (a *API) refreshCurrencyJob(c *gin.Context) {
	id, ok := validJobID(c)
	if ok {
		a.currencyWrite(c, models.CurrencyJobAction{Operation: "refresh", ID: id}, 200)
	}
}
func (a *API) resolveCurrencyJob(c *gin.Context) {
	id, ok := validJobID(c)
	if !ok {
		return
	}
	recordID, err := strconv.ParseInt(c.Param("record_id"), 10, 64)
	if err != nil || recordID < 1 {
		fail(c, 400, "VALIDATION_ERROR", "Invalid record ID.")
		return
	}
	a.currencyWrite(c, models.CurrencyJobAction{Operation: "resolve", ID: id, RecordID: recordID}, 200)
}
func (a *API) applyCurrencyJob(c *gin.Context) {
	id, ok := validJobID(c)
	if ok {
		a.currencyWrite(c, models.CurrencyJobAction{Operation: "apply", ID: id}, 200)
	}
}
func (a *API) cancelCurrencyJob(c *gin.Context) {
	id, ok := validJobID(c)
	if ok {
		a.currencyWrite(c, models.CurrencyJobAction{Operation: "cancel", ID: id}, 200)
	}
}

func (a *API) currencyJobStatus(c *gin.Context) {
	key := c.Query("key")
	if key == "" || len(key) > 128 {
		fail(c, 400, "VALIDATION_ERROR", "Idempotency key is required.")
		return
	}
	job, err := a.service.CurrencyJobByKey(c, userID(c), key)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", job.ETag)
	c.JSON(200, job)
}
