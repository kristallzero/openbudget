package services

import (
	"context"
	"strconv"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (s *Service) DesktopSyncChanges(ctx context.Context, userID int64, cursor *string, limit int) (models.DesktopSyncPage, error) {
	if limit < 1 || limit > 1000 {
		return models.DesktopSyncPage{}, apperrors.New(apperrors.Validation, "Sync page size must be between 1 and 1000.")
	}
	var after *int64
	if cursor != nil {
		n, err := strconv.ParseInt(*cursor, 10, 64)
		if err != nil || n < 0 || strconv.FormatInt(n, 10) != *cursor {
			return models.DesktopSyncPage{}, apperrors.New(apperrors.Conflict, "Invalid sync cursor. Reload a full snapshot.")
		}
		after = &n
	}
	page, err := s.repo.DesktopSyncChanges(ctx, userID, after, limit)
	return page, translateStoreError(err, "Account")
}
