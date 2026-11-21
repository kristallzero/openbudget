package services

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

type accountAcceptanceStore struct {
	Store
	user           models.User
	hash           string
	err            error
	registered     bool
	createdSession bool
	rotated        bool
	revoked        bool
	newHash        *string
}

func (f *accountAcceptanceStore) CreateUserWithSession(_ context.Context, email, hash, token, timezone string, expires time.Time) (models.User, int64, error) {
	if token == "" || hash == "" || expires.Before(time.Now().Add(29*24*time.Hour)) {
		panic("invalid registration session")
	}
	f.registered = true
	f.hash = hash
	u := f.user
	u.Email = email
	u.Preferences.Timezone = timezone
	return u, 10, f.err
}
func (f *accountAcceptanceStore) UserByEmail(context.Context, string) (models.User, string, error) {
	return f.user, f.hash, f.err
}
func (f *accountAcceptanceStore) UserByID(context.Context, int64) (models.User, error) {
	return f.user, f.err
}
func (f *accountAcceptanceStore) CreateSession(_ context.Context, id int64, _, _ string, token string, expires time.Time) (int64, error) {
	if id != f.user.ID || token == "" || !expires.After(time.Now()) {
		panic("invalid login session")
	}
	f.createdSession = true
	return 10, f.err
}
func (f *accountAcceptanceStore) RotateSession(_ context.Context, old, next string, _ time.Time) (int64, int64, error) {
	if old != "old-token" || next == old || next == "" {
		panic("invalid rotation")
	}
	f.rotated = true
	return f.user.ID, 10, f.err
}
func (f *accountAcceptanceStore) ActiveSession(_ context.Context, userID, sessionID int64) (bool, error) {
	return f.user.ID == userID && sessionID == 10 && !f.revoked, f.err
}
func (f *accountAcceptanceStore) RevokeSession(context.Context, string) error {
	f.revoked = true
	return f.err
}
func (f *accountAcceptanceStore) UpdateAccountAtomic(_ context.Context, id int64, key string, fp []byte, version int64, prepare func(models.User, string) (models.User, *string, error)) (models.User, error) {
	if id != f.user.ID || key != "request-key" || version != 7 || string(fp) != "fingerprint" {
		panic("lost conditional write arguments")
	}
	if f.err != nil {
		return models.User{}, f.err
	}
	u, hash, err := prepare(f.user, f.hash)
	f.newHash = hash
	return u, err
}

func str(value string) *string { return &value }

func requireAppKind(t *testing.T, err error, want apperrors.Kind) {
	t.Helper()
	kind, _, ok := apperrors.Details(err)
	if !ok || kind != want {
		t.Fatalf("error=%v, kind=%s, want=%s", err, kind, want)
	}
}

func TestRegistrationAndSessionLifecycle(t *testing.T) {
	ctx := context.Background()
	fake := &accountAcceptanceStore{user: models.User{ID: 42}}
	s := New(fake, "synthetic-test-secret-at-least-32-characters")
	u, access, refresh, err := s.Register(ctx, models.RegisterRequest{Email: "reader@example.test", Password: "Password2026"})
	if err != nil || !fake.registered || u.Preferences.Timezone != "UTC" || refresh == "" {
		t.Fatalf("registration: %+v %v", u, err)
	}
	if id, err := s.UserID(ctx, access); err != nil || id != 42 {
		t.Fatalf("access token: %d %v", id, err)
	}
	if !checkPassword("Password2026", fake.hash) || checkPassword("Wrong2026", fake.hash) {
		t.Fatal("password hash does not authenticate correctly")
	}
	_, access, refresh, err = s.Login(ctx, models.LoginRequest{Email: "reader@example.test", Password: "Password2026"})
	if err != nil || access == "" || refresh == "" || !fake.createdSession {
		t.Fatalf("login: %v", err)
	}
	access, refresh, err = s.Refresh(ctx, "old-token")
	if err != nil || access == "" || refresh == "" || !fake.rotated {
		t.Fatalf("refresh: %v", err)
	}
	if err := s.Logout(ctx, refresh); err != nil || !fake.revoked {
		t.Fatalf("logout: %v", err)
	}
}

func TestAuthenticationRejectsInvalidCredentialsAndStoreFailures(t *testing.T) {
	ctx := context.Background()
	fake := &accountAcceptanceStore{user: models.User{ID: 42}}
	s := New(fake, "synthetic-test-secret-at-least-32-characters")
	for _, password := range []string{"short1", "abcdefgh", "12345678", strings.Repeat("a", 128) + "1", "пароль123"} {
		_, _, _, err := s.Register(ctx, models.RegisterRequest{Password: password})
		requireAppKind(t, err, apperrors.Validation)
	}
	for _, timezone := range []string{"Local", "not/a-zone"} {
		_, _, _, err := s.Register(ctx, models.RegisterRequest{Password: "Password2026", Timezone: timezone})
		requireAppKind(t, err, apperrors.Validation)
	}
	if fake.registered {
		t.Fatal("invalid registration wrote a session")
	}
	for _, encoded := range []string{"", "not-base64:abc", "c2FsdA:???", "too:many:parts"} {
		if checkPassword("Password2026", encoded) {
			t.Fatal("malformed hash accepted")
		}
	}
	_, _, _, err := s.Login(ctx, models.LoginRequest{Password: strings.Repeat("x", 129)})
	requireAppKind(t, err, apperrors.Unauthorized)
	_, _, _, err = s.Login(ctx, models.LoginRequest{Password: "Wrong2026"})
	requireAppKind(t, err, apperrors.Unauthorized)
	fake.err = pgx.ErrNoRows
	_, _, _, err = s.Login(ctx, models.LoginRequest{Password: "Wrong2026"})
	requireAppKind(t, err, apperrors.Unauthorized)
	_, _, err = s.Refresh(ctx, "old-token")
	requireAppKind(t, err, apperrors.Unauthorized)
	fake.err = errors.New("database unavailable")
	_, _, _, err = s.Login(ctx, models.LoginRequest{Password: "Wrong2026"})
	requireAppKind(t, err, apperrors.Internal)
	_, _, err = s.Refresh(ctx, "old-token")
	requireAppKind(t, err, apperrors.Internal)
	requireAppKind(t, s.Logout(ctx, "old-token"), apperrors.Internal)
	_, err = s.Account(ctx, 42)
	requireAppKind(t, err, apperrors.Internal)
}

func TestAccountChangesValidatePreferencesAndPasswordAtomically(t *testing.T) {
	hash, err := hashPassword("Password2026")
	if err != nil {
		t.Fatal(err)
	}
	fake := &accountAcceptanceStore{user: models.User{ID: 42, Email: "old@example.test"}, hash: hash}
	s := New(fake, "synthetic-test-secret-at-least-32-characters")
	update := func(request models.UpdateAccountRequest) (models.User, error) {
		return s.UpdateAccount(context.Background(), 42, request, "request-key", []byte("fingerprint"), 7)
	}
	request := models.UpdateAccountRequest{Email: str("NEW@example.test"), CurrentPassword: str("Password2026"), Preferences: &models.PreferencesPatch{Theme: str("dark"), Language: str("ru"), DateFormat: str("YYYY-MM-DD"), Timezone: str("Europe/Istanbul"), RecordSort: str("updated_at"), RecordSortDirection: str("asc"), CategorySort: str("name"), CategorySortDirection: str("desc")}}
	u, err := update(request)
	if err != nil || u.Email != "new@example.test" || u.Preferences.Language != "ru" || u.Preferences.Timezone != "Europe/Istanbul" || u.Preferences.RecordSort != "updated_at" || fake.newHash != nil {
		t.Fatalf("preferences: %+v %v", u, err)
	}
	for _, invalid := range []models.UpdateAccountRequest{
		{}, {Email: str("Display Name <valid@example.test>")}, {Email: str("invalid")},
		{NewPassword: str("Another2026")}, {CurrentPassword: str("Wrong2026"), NewPassword: str("Another2026")}, {CurrentPassword: str("Password2026"), NewPassword: str("weak")},
		{Preferences: &models.PreferencesPatch{Theme: str("invalid")}}, {Preferences: &models.PreferencesPatch{Language: str("fr")}}, {Preferences: &models.PreferencesPatch{DateFormat: str("DD/MM/YYYY")}},
		{Preferences: &models.PreferencesPatch{RecordSort: str("amount")}}, {Preferences: &models.PreferencesPatch{RecordSortDirection: str("invalid")}}, {Preferences: &models.PreferencesPatch{CategorySort: str("amount")}}, {Preferences: &models.PreferencesPatch{CategorySortDirection: str("invalid")}},
		{Preferences: &models.PreferencesPatch{Timezone: str("Local")}}, {Preferences: &models.PreferencesPatch{Timezone: str("")}}, {Preferences: &models.PreferencesPatch{Timezone: str("not/a-zone")}},
	} {
		_, err := update(invalid)
		requireAppKind(t, err, apperrors.Validation)
	}
	_, err = update(models.UpdateAccountRequest{CurrentPassword: str("Password2026"), NewPassword: str("Password2026")})
	if err != nil || fake.newHash != nil {
		t.Fatal("unchanged password created new hash")
	}
	_, err = update(models.UpdateAccountRequest{CurrentPassword: str("Password2026"), NewPassword: str("Another2026")})
	if err != nil || fake.newHash == nil || !checkPassword("Another2026", *fake.newHash) {
		t.Fatalf("password change: %v", err)
	}
	first := s.RequestFingerprint("PATCH", "/account", "etag", []byte(`{"a":1}`))
	if !bytes.Equal(first, s.RequestFingerprint("PATCH", "/account", "etag", []byte(`{"a":1}`))) {
		t.Fatal("fingerprint is unstable")
	}
	for _, other := range [][]byte{s.RequestFingerprint("POST", "/account", "etag", []byte(`{"a":1}`)), s.RequestFingerprint("PATCH", "/other", "etag", []byte(`{"a":1}`)), s.RequestFingerprint("PATCH", "/account", "new-tag", []byte(`{"a":1}`)), s.RequestFingerprint("PATCH", "/account", "etag", []byte(`{"a":2}`))} {
		if bytes.Equal(first, other) {
			t.Fatal("fingerprint did not bind request context")
		}
	}
}
