package services

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"net/mail"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (s *Service) Account(ctx context.Context, userID int64) (models.User, error) {
	u, err := s.repo.UserByID(ctx, userID)
	return u, translateStoreError(err, "Account")
}
func (s *Service) RequestFingerprint(method, target, tag string, body []byte) []byte {
	h := hmac.New(sha256.New, s.secret)
	for _, v := range []string{method, target, tag} {
		h.Write([]byte(v))
		h.Write([]byte{0})
	}
	h.Write(body)
	return h.Sum(nil)
}
func (s *Service) UpdateAccount(ctx context.Context, userID int64, request models.UpdateAccountRequest, key string, fingerprint []byte, version int64) (models.User, error) {
	u, err := s.repo.UpdateAccountAtomic(ctx, userID, key, fingerprint, version, func(current models.User, stored string) (models.User, *string, error) {
		email := current.Email
		if request.Email != nil {
			email = strings.ToLower(*request.Email)
			parsed, err := mail.ParseAddress(email)
			if err != nil || parsed.Address != email {
				return current, nil, apperrors.New(apperrors.Validation, "Email must be valid.")
			}
		}
		if email != current.Email || request.NewPassword != nil {
			if request.CurrentPassword == nil || *request.CurrentPassword == "" {
				return current, nil, apperrors.New(apperrors.Validation, "Current password is required when changing email or password.")
			}
			if utf8.RuneCountInString(*request.CurrentPassword) > 128 || !checkPassword(*request.CurrentPassword, stored) {
				return current, nil, apperrors.New(apperrors.Validation, "Current password is incorrect.")
			}
		}
		current.Email = email
		var hash *string
		if request.NewPassword != nil {
			if !validPassword(*request.NewPassword) {
				return current, nil, apperrors.New(apperrors.Validation, "Password must contain 8 to 128 characters, including letters and digits.")
			}
			if *request.NewPassword != *request.CurrentPassword {
				next, err := hashPassword(*request.NewPassword)
				if err != nil {
					return current, nil, err
				}
				hash = &next
			}
		}
		if request.Email == nil && request.NewPassword == nil && request.Preferences == nil {
			return current, nil, apperrors.New(apperrors.Validation, "At least one account change is required.")
		}
		if p := request.Preferences; p != nil {
			values := []struct {
				value   *string
				dest    *string
				allowed []string
			}{
				{p.Theme, &current.Preferences.Theme, []string{"system", "light", "dark"}}, {p.Language, &current.Preferences.Language, []string{"en", "ru"}}, {p.DateFormat, &current.Preferences.DateFormat, []string{"DD.MM.YYYY", "MM/DD/YYYY", "YYYY-MM-DD"}},
				{p.RecordSort, &current.Preferences.RecordSort, []string{"occurred_on", "created_at", "updated_at"}}, {p.RecordSortDirection, &current.Preferences.RecordSortDirection, []string{"asc", "desc"}}, {p.CategorySort, &current.Preferences.CategorySort, []string{"manual", "name", "created_at", "updated_at"}}, {p.CategorySortDirection, &current.Preferences.CategorySortDirection, []string{"asc", "desc"}},
			}
			for _, v := range values {
				if v.value != nil {
					valid := false
					for _, choice := range v.allowed {
						if *v.value == choice {
							valid = true
							break
						}
					}
					if !valid {
						return current, nil, apperrors.New(apperrors.Validation, "Invalid preference value.")
					}
					*v.dest = *v.value
				}
			}
			if p.Timezone != nil {
				if _, err := time.LoadLocation(*p.Timezone); *p.Timezone == "" || *p.Timezone == "Local" || err != nil {
					return current, nil, apperrors.New(apperrors.Validation, "Timezone must be a valid IANA timezone.")
				}
				current.Preferences.Timezone = *p.Timezone
			}
		}
		return current, hash, nil
	})
	return u, translateStoreError(err, "Account")
}
