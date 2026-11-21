package services

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/argon2"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func validPassword(value string) bool {
	length := utf8.RuneCountInString(value)
	if length < 8 || length > 128 {
		return false
	}
	var hasLetter, hasDigit bool
	for _, runeValue := range value {
		if (runeValue >= 'a' && runeValue <= 'z') || (runeValue >= 'A' && runeValue <= 'Z') {
			hasLetter = true
		}
		if runeValue >= '0' && runeValue <= '9' {
			hasDigit = true
		}
	}
	return hasLetter && hasDigit
}

func hashPassword(value string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	hash := argon2.IDKey([]byte(value), salt, 3, 64*1024, 4, 32)
	return base64.RawStdEncoding.EncodeToString(salt) + ":" + base64.RawStdEncoding.EncodeToString(hash), nil
}

func checkPassword(value, encoded string) bool {
	parts := strings.Split(encoded, ":")
	if len(parts) != 2 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[0])
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	got := argon2.IDKey([]byte(value), salt, 3, 64*1024, 4, 32)
	return hmac.Equal(got, want)
}

func randomToken() (string, error) {
	bytes := make([]byte, 48)
	_, err := rand.Read(bytes)
	return base64.RawURLEncoding.EncodeToString(bytes), err
}

type accessClaims struct {
	jwt.RegisteredClaims
	SessionID int64 `json:"sid"`
}

func (s *Service) accessToken(userID, sessionID int64) (string, error) {
	now := time.Now()
	claims := jwt.RegisteredClaims{
		Issuer:    "openbudget",
		Audience:  jwt.ClaimStrings{"openbudget-web"},
		Subject:   strconv.FormatInt(userID, 10),
		IssuedAt:  jwt.NewNumericDate(now),
		ExpiresAt: jwt.NewNumericDate(now.Add(15 * time.Minute)),
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, accessClaims{RegisteredClaims: claims, SessionID: sessionID}).SignedString(s.secret)
}

func (s *Service) UserID(ctx context.Context, tokenValue string) (int64, error) {
	claims := &accessClaims{}
	token, err := jwt.ParseWithClaims(
		tokenValue,
		claims,
		func(token *jwt.Token) (any, error) {
			if token.Method != jwt.SigningMethodHS256 {
				return nil, fmt.Errorf("unexpected signing method")
			}
			return s.secret, nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithIssuer("openbudget"),
		jwt.WithAudience("openbudget-web"),
		jwt.WithExpirationRequired(),
	)
	if err != nil || !token.Valid {
		return 0, apperrors.New(apperrors.Unauthorized, "Authentication is required.")
	}
	userID, err := strconv.ParseInt(claims.Subject, 10, 64)
	if err != nil || userID < 1 || claims.SessionID < 1 {
		return 0, apperrors.New(apperrors.Unauthorized, "Authentication is required.")
	}
	active, err := s.repo.ActiveSession(ctx, userID, claims.SessionID)
	if err != nil {
		return 0, translateStoreError(err, "Session")
	}
	if !active {
		return 0, apperrors.New(apperrors.Unauthorized, "Authentication is required.")
	}
	return userID, nil
}

func (s *Service) Register(ctx context.Context, request models.RegisterRequest) (models.User, string, string, error) {
	if !validPassword(request.Password) {
		return models.User{}, "", "", apperrors.New(apperrors.Validation, "Password must contain 8 to 128 characters, including letters and digits.")
	}
	timezone := request.Timezone
	if timezone == "" {
		timezone = "UTC"
	}
	if _, err := time.LoadLocation(timezone); timezone == "Local" || err != nil {
		return models.User{}, "", "", apperrors.New(apperrors.Validation, "Timezone must be a valid IANA timezone.")
	}
	hash, err := hashPassword(request.Password)
	if err != nil {
		return models.User{}, "", "", err
	}
	refresh, err := randomToken()
	if err != nil {
		return models.User{}, "", "", err
	}
	user, sessionID, err := s.repo.CreateUserWithSession(ctx, request.Email, hash, refresh, timezone, time.Now().Add(30*24*time.Hour))
	if err != nil {
		return user, "", "", translateStoreError(err, "Account")
	}
	access, err := s.accessToken(user.ID, sessionID)
	return user, access, refresh, err
}

func (s *Service) Login(ctx context.Context, request models.LoginRequest) (models.User, string, string, error) {
	if utf8.RuneCountInString(request.Password) > 128 {
		return models.User{}, "", "", apperrors.New(apperrors.Unauthorized, "Invalid email or password.")
	}
	user, hash, err := s.repo.UserByEmail(ctx, request.Email)
	if err != nil {
		// Perform the expensive operation even for unknown accounts to reduce
		// the usefulness of response timing for account discovery.
		argon2.IDKey([]byte(request.Password), []byte("openbudget-dummy"), 3, 64*1024, 4, 32)
		if errors.Is(err, pgx.ErrNoRows) {
			return models.User{}, "", "", apperrors.New(apperrors.Unauthorized, "Invalid email or password.")
		}
		return models.User{}, "", "", translateStoreError(err, "Account")
	}
	if !checkPassword(request.Password, hash) {
		return models.User{}, "", "", apperrors.New(apperrors.Unauthorized, "Invalid email or password.")
	}
	refresh, err := randomToken()
	if err != nil {
		return user, "", "", err
	}
	sessionID, err := s.repo.CreateSession(ctx, user.ID, user.Email, hash, refresh, time.Now().Add(30*24*time.Hour))
	if errors.Is(err, pgx.ErrNoRows) {
		return user, "", "", apperrors.New(apperrors.Unauthorized, "Invalid email or password.")
	}
	if err != nil {
		return user, "", "", translateStoreError(err, "Session")
	}
	access, err := s.accessToken(user.ID, sessionID)
	return user, access, refresh, err
}

func (s *Service) Refresh(ctx context.Context, token string) (string, string, error) {
	refresh, err := randomToken()
	if err != nil {
		return "", "", err
	}
	userID, sessionID, err := s.repo.RotateSession(ctx, token, refresh, time.Now().Add(30*24*time.Hour))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", apperrors.Wrap(apperrors.Unauthorized, "Refresh token is invalid.", err)
		}
		return "", "", translateStoreError(err, "Session")
	}
	access, err := s.accessToken(userID, sessionID)
	return access, refresh, err
}

func (s *Service) Logout(ctx context.Context, token string) error {
	return translateStoreError(s.repo.RevokeSession(ctx, token), "Session")
}
