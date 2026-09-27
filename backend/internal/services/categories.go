package services

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (s *Service) Categories(ctx context.Context, userID int64, recordType models.RecordType) ([]*models.Category, error) {
	if recordType != models.Income && recordType != models.Expense {
		return nil, apperrors.New(apperrors.Validation, "record_type must be income or expense.")
	}
	categories, err := s.repo.ListCategories(ctx, userID, recordType)
	return categories, translateStoreError(err, "Categories")
}

func (s *Service) CreateCategory(ctx context.Context, userID int64, request models.CategoryRequest) (models.Category, error) {
	request.Name = strings.TrimSpace(request.Name)
	if request.Name == "" || utf8.RuneCountInString(request.Name) > 128 {
		return models.Category{}, apperrors.New(apperrors.Validation, "Category name must contain 1 to 128 characters.")
	}
	if request.RecordType != models.Income && request.RecordType != models.Expense {
		return models.Category{}, apperrors.New(apperrors.Validation, "record_type must be income or expense.")
	}
	category, err := s.repo.CreateCategory(ctx, userID, request)
	return category, translateStoreError(err, "Category")
}

func (s *Service) Category(ctx context.Context, userID, categoryID int64) (models.Category, error) {
	category, err := s.repo.CategoryByID(ctx, userID, categoryID)
	return category, translateStoreError(err, "Category")
}

func (s *Service) UpdateCategory(ctx context.Context, userID, categoryID int64, patch models.CategoryPatch) (models.Category, error) {
	if patch.Name != nil {
		trimmed := strings.TrimSpace(*patch.Name)
		if trimmed == "" || utf8.RuneCountInString(trimmed) > 128 {
			return models.Category{}, apperrors.New(apperrors.Validation, "Category name must contain 1 to 128 characters.")
		}
		patch.Name = &trimmed
	}
	category, err := s.repo.UpdateCategory(ctx, userID, categoryID, patch.Name, patch.ParentID, patch.ClearParent)
	return category, translateStoreError(err, "Category")
}

func (s *Service) CategoryDeletionPreview(ctx context.Context, userID, categoryID int64) (models.CategoryDeletionPreview, error) {
	preview, err := s.repo.CategoryDeletionPreview(ctx, userID, categoryID)
	return preview, translateStoreError(err, "Category")
}

func (s *Service) DeleteCategory(ctx context.Context, userID, categoryID int64, expected models.CategoryDeletionPreview) error {
	if expected.CategoryCount < 1 || expected.RecordCount < 0 || len(expected.Snapshot) != 64 {
		return apperrors.New(apperrors.Validation, "Expected deletion counts are invalid.")
	}
	return translateStoreError(s.repo.DeleteCategory(ctx, userID, categoryID, expected), "Category")
}
