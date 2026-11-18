package services

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/exchange"
	"strings"
	"time"
)

type SignedQuote struct {
	Base        string               `json:"base"`
	Target      string               `json:"target"`
	Observation exchange.Observation `json:"observation"`
	Token       string               `json:"token"`
}
type quoteClaims struct {
	ReportingRevision int64                `json:"reporting_revision"`
	UserID            int64                `json:"user_id"`
	Base              string               `json:"base"`
	Target            string               `json:"target"`
	Observation       exchange.Observation `json:"observation"`
}

func (s *Service) Quote(ctx context.Context, userID int64, base, date string) (SignedQuote, error) {
	account, err := s.Account(ctx, userID)
	if err != nil {
		return SignedQuote{}, err
	}
	loc, err := time.LoadLocation(account.Preferences.Timezone)
	if err != nil {
		return SignedQuote{}, err
	}
	obs, err := s.fx.Resolve(ctx, base, account.Preferences.MainCurrency, date, time.Now().In(loc).Format("2006-01-02"))
	if err != nil {
		return SignedQuote{}, apperrors.New(apperrors.Validation, "Historical exchange rate unavailable; enter a manual rate.")
	}
	claims := quoteClaims{UserID: userID, ReportingRevision: account.ReportingRevision, Base: base, Target: account.Preferences.MainCurrency, Observation: obs}
	raw, err := json.Marshal(claims)
	if err != nil {
		return SignedQuote{}, err
	}
	payload := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, s.secret)
	mac.Write([]byte(payload))
	token := payload + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return SignedQuote{Base: base, Target: claims.Target, Observation: obs, Token: token}, nil
}
func (s *Service) verifyQuote(token string, userID int64, base, target, date string, reportingRevision int64) (exchange.Observation, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return exchange.Observation{}, apperrors.New(apperrors.Validation, "Invalid quote token.")
	}
	mac := hmac.New(sha256.New, s.secret)
	mac.Write([]byte(parts[0]))
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || !hmac.Equal(sig, mac.Sum(nil)) {
		return exchange.Observation{}, apperrors.New(apperrors.Validation, "Invalid quote token.")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	var claims quoteClaims
	if err != nil || json.Unmarshal(raw, &claims) != nil || claims.ReportingRevision != reportingRevision || claims.UserID != userID || claims.Base != base || claims.Target != target || claims.Observation.RequestedDate != date {
		return exchange.Observation{}, apperrors.New(apperrors.Validation, "Quote does not match this record.")
	}
	return claims.Observation, nil
}
