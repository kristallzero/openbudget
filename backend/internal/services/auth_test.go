package services

import (
	"context"
	"testing"

	"github.com/kristallzero/openbudget/backend/internal/models"
)

func TestAccessTokenRoundTrip(t *testing.T) {
	t.Parallel()
	service := New(&accountAcceptanceStore{user: models.User{ID: 42}}, "a-secret-that-is-long-enough-for-tests")
	token, err := service.accessToken(42, 10)
	if err != nil {
		t.Fatal(err)
	}
	userID, err := service.UserID(context.Background(), token)
	if err != nil {
		t.Fatal(err)
	}
	if userID != 42 {
		t.Fatalf("user id = %d", userID)
	}
}

func TestAccessTokenRejectsTampering(t *testing.T) {
	t.Parallel()
	service := &Service{secret: []byte("a-secret-that-is-long-enough-for-tests")}
	token, err := service.accessToken(42, 10)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.UserID(context.Background(), token+"x"); err == nil {
		t.Fatal("tampered token was accepted")
	}
}

func TestValidateDateRange(t *testing.T) {
	t.Parallel()
	if err := validateDateRange("2026-09-10", "2026-09-09"); err == nil {
		t.Fatal("inverted range was accepted")
	}
	if err := validateDateRange("invalid", ""); err == nil {
		t.Fatal("invalid date was accepted")
	}
	if err := validateDateRange("2026-09-09", "2026-09-10"); err != nil {
		t.Fatal(err)
	}
}
