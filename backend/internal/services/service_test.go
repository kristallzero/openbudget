package services

import (
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
)

func TestTranslateStoreErrorTreatsRestrictViolationAsConflict(t *testing.T) {
	cause := &pgconn.PgError{Code: "23001", ConstraintName: "records_category_id_fkey"}
	err := translateStoreError(cause, "Category")
	kind, message, ok := apperrors.Details(err)
	if !ok || kind != apperrors.Conflict {
		t.Fatalf("expected conflict, got kind=%q message=%q error=%v", kind, message, err)
	}
	if message != "Category contents changed. Review the updated deletion count and confirm again." {
		t.Fatalf("unexpected conflict message: %q", message)
	}
	if !errors.Is(err, cause) {
		t.Fatal("the database error was not retained as the cause")
	}
}
