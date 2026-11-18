package services

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"github.com/kristallzero/openbudget/backend/internal/exchange"
	"testing"
)

func TestQuoteIsBoundToContext(t *testing.T) {
	s := &Service{secret: []byte("a-test-secret-long-enough-for-hmac")}
	claims := quoteClaims{UserID: 42, ReportingRevision: 7, Base: "EUR", Target: "USD", Observation: exchange.Observation{Rate: "1.25", RequestedDate: "2026-01-10", EffectiveDate: "2026-01-09", Source: "frankfurter"}}
	raw, _ := json.Marshal(claims)
	payload := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, s.secret)
	mac.Write([]byte(payload))
	token := payload + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if _, err := s.verifyQuote(token, 42, "EUR", "USD", "2026-01-10", 7); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		user, rev          int64
		base, target, date string
	}{{43, 7, "EUR", "USD", "2026-01-10"}, {42, 8, "EUR", "USD", "2026-01-10"}, {42, 7, "GBP", "USD", "2026-01-10"}, {42, 7, "EUR", "JPY", "2026-01-10"}, {42, 7, "EUR", "USD", "2026-01-11"}} {
		if _, err := s.verifyQuote(token, tc.user, tc.base, tc.target, tc.date, tc.rev); err == nil {
			t.Fatalf("accepted mismatched quote: %+v", tc)
		}
	}
	if _, err := s.verifyQuote(token+"A", 42, "EUR", "USD", "2026-01-10", 7); err == nil {
		t.Fatal("accepted tampered token")
	}
}
