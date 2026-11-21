package handlers

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestLoginGuardTemporaryBlock(t *testing.T) {
	g := newLoginGuard()
	now := time.Unix(1000, 0)
	ip, otherIP := "192.0.2.10", "192.0.2.11"

	for i := 0; i < loginFailureLimit; i++ {
		if wait := g.begin(ip, now); wait != 0 {
			t.Fatalf("credential check %d refused: retry in %v", i+1, wait)
		}
		g.finish(ip, http.StatusUnauthorized, now)
	}

	if wait := g.begin(ip, now); wait != loginBlockDuration {
		t.Fatalf("block duration = %v", wait)
	}
	if wait := g.begin(otherIP, now); wait != 0 {
		t.Fatalf("other IP blocked for %v", wait)
	}
	g.finish(otherIP, http.StatusOK, now)
	if wait := g.begin(ip, now.Add(loginBlockDuration-time.Second)); wait != time.Second {
		t.Fatalf("remaining block duration = %v", wait)
	}
	if wait := g.begin(ip, now.Add(loginBlockDuration)); wait != 0 {
		t.Fatalf("block was extended: retry in %v", wait)
	}
}

func TestLoginGuardExpiryAndConcurrency(t *testing.T) {
	g := newLoginGuard()
	now := time.Unix(1000, 0)
	const ip = "2001:db8::10"
	for i := 0; i < loginFailureLimit-1; i++ {
		if wait := g.begin(ip, now); wait != 0 {
			t.Fatal(wait)
		}
		g.finish(ip, http.StatusUnauthorized, now)
	}

	now = now.Add(loginFailureWindow)
	if wait := g.begin(ip, now); wait != 0 {
		t.Fatal(wait)
	}
	if wait := g.begin(ip, now); wait != time.Second {
		t.Fatalf("simultaneous login retry = %v", wait)
	}
	g.finish(ip, http.StatusUnauthorized, now)
	if wait := g.begin(ip, now); wait != 0 {
		t.Fatalf("failures leaked into the new window: %v", wait)
	}
}

func TestLoginGuardCountsOnlyUnauthorizedAndClearsOnSuccess(t *testing.T) {
	g := newLoginGuard()
	router := gin.New()
	router.POST("/login", g.protect, func(c *gin.Context) {
		status, err := strconv.Atoi(c.Query("status"))
		if err != nil {
			t.Fatal(err)
		}
		c.Status(status)
	})

	request := func(status, expected int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/login?status="+strconv.Itoa(status), nil)
		req.RemoteAddr = "192.0.2.10:5000"
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != expected {
			t.Fatalf("login outcome %d returned %d, want %d", status, res.Code, expected)
		}
		return res
	}
	for i := 0; i < loginFailureLimit-1; i++ {
		request(http.StatusUnauthorized, http.StatusUnauthorized)
	}
	request(http.StatusBadRequest, http.StatusBadRequest)
	request(http.StatusInternalServerError, http.StatusInternalServerError)
	request(http.StatusOK, http.StatusOK)
	for i := 0; i < loginFailureLimit; i++ {
		request(http.StatusUnauthorized, http.StatusUnauthorized)
	}

	res := request(http.StatusOK, http.StatusTooManyRequests)
	if retry, err := strconv.Atoi(res.Header().Get("Retry-After")); err != nil || retry < 1 || retry > int(loginBlockDuration.Seconds()) {
		t.Fatalf("invalid Retry-After: %q", res.Header().Get("Retry-After"))
	}
}
