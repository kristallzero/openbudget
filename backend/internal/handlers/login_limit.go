package handlers

import (
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	loginFailureLimit  = 5
	loginFailureWindow = 10 * time.Minute
	loginBlockDuration = 15 * time.Minute
	maxTrackedLoginIPs = 65536
)

type loginAttempts struct {
	failures int
	expires  time.Time
	inFlight bool
}

type loginGuard struct {
	mu          sync.Mutex
	attempts    map[string]loginAttempts
	nextCleanup time.Time
}

func newLoginGuard() *loginGuard {
	return &loginGuard{attempts: make(map[string]loginAttempts)}
}

func (g *loginGuard) protect(c *gin.Context) {
	ip := c.ClientIP()
	if wait := g.begin(ip, time.Now()); wait > 0 {
		rateLimited(c, wait, "Too many sign-in attempts. Wait before trying again.")
		return
	}

	status := 0
	defer func() { g.finish(ip, status, time.Now()) }()
	c.Next()
	status = c.Writer.Status()
}

// Reserve one in-flight request per IP so concurrent attempts cannot pass the
// failure threshold before their results are known.
func (g *loginGuard) begin(ip string, now time.Time) time.Duration {
	g.mu.Lock()
	defer g.mu.Unlock()

	if !now.Before(g.nextCleanup) {
		for key, attempt := range g.attempts {
			if !attempt.inFlight && !now.Before(attempt.expires) {
				delete(g.attempts, key)
			}
		}
		g.nextCleanup = now.Add(time.Minute)
	}

	attempt, tracked := g.attempts[ip]
	if attempt.inFlight || (!tracked && len(g.attempts) >= maxTrackedLoginIPs) {
		return time.Second
	}
	if !now.Before(attempt.expires) {
		attempt = loginAttempts{}
	}
	if attempt.failures >= loginFailureLimit {
		return attempt.expires.Sub(now)
	}

	attempt.inFlight = true
	g.attempts[ip] = attempt
	return 0
}

func (g *loginGuard) finish(ip string, status int, now time.Time) {
	g.mu.Lock()
	defer g.mu.Unlock()

	attempt := g.attempts[ip]
	if status == http.StatusOK || !now.Before(attempt.expires) {
		attempt = loginAttempts{}
	}
	if status == http.StatusUnauthorized {
		if attempt.failures == 0 {
			attempt.expires = now.Add(loginFailureWindow)
		}
		attempt.failures++
		if attempt.failures == loginFailureLimit {
			attempt.expires = now.Add(loginBlockDuration)
		}
	}
	if attempt.failures == 0 {
		delete(g.attempts, ip)
		return
	}

	attempt.inFlight = false
	g.attempts[ip] = attempt
}
