package handlers

import (
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type rateWindow struct {
	started time.Time
	count   int
}

func newRateLimiter(limit int, window time.Duration) gin.HandlerFunc {
	var mu sync.Mutex
	windows := make(map[string]rateWindow)
	var lastCleanup time.Time

	return func(c *gin.Context) {
		now := time.Now()
		host := c.ClientIP()

		mu.Lock()
		if now.Sub(lastCleanup) >= window {
			for key, entry := range windows {
				if now.Sub(entry.started) >= window {
					delete(windows, key)
				}
			}
			lastCleanup = now
		}
		entry := windows[host]
		if entry.started.IsZero() || now.Sub(entry.started) >= window {
			entry = rateWindow{started: now}
		}
		entry.count++
		windows[host] = entry
		remaining := limit - entry.count
		resetAfter := max(1, int((window - now.Sub(entry.started)).Seconds()))
		mu.Unlock()

		c.Header("X-RateLimit-Limit", strconv.Itoa(limit))
		c.Header("X-RateLimit-Remaining", strconv.Itoa(max(0, remaining)))
		if entry.count > limit {
			c.Header("Retry-After", strconv.Itoa(resetAfter))
			fail(c, http.StatusTooManyRequests, "RATE_LIMITED", "Too many authentication requests. Try again later.")
			c.Abort()
			return
		}
		c.Next()
	}
}
