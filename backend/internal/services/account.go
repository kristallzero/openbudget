package services

import (
	"context"
	"net/mail"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (s *Service) Account(ctx context.Context, userID int64) (models.User, error) {
	account, err := s.repo.UserByID(ctx, userID)
	return account, translateStoreError(err, "Account")
}

func (s *Service) UpdateAccount(ctx context.Context, userID int64, request models.UpdateAccountRequest) (models.User, error) {
	var email, hash *string
	if request.Email != nil {
		parsed, err := mail.ParseAddress(*request.Email)
		if err != nil || parsed.Address != *request.Email {
			return models.User{}, apperrors.New(apperrors.Validation, "Email must be valid.")
		}
		email = request.Email
	}
	if request.NewPassword != nil {
		if request.CurrentPassword == nil {
			return models.User{}, apperrors.New(apperrors.Validation, "current_password is required when changing the password.")
		}
		stored, err := s.repo.PasswordHashByID(ctx, userID)
		if err != nil {
			return models.User{}, translateStoreError(err, "Account")
		}
		if !checkPassword(*request.CurrentPassword, stored) {
			return models.User{}, apperrors.New(apperrors.Validation, "Current password is incorrect.")
		}
		if !validPassword(*request.NewPassword) {
			return models.User{}, apperrors.New(apperrors.Validation, "Password must contain 8 to 128 characters, including letters and digits.")
		}
		next, err := hashPassword(*request.NewPassword)
		if err != nil {
			return models.User{}, err
		}
		hash = &next
	}
	if email == nil && hash == nil {
		return models.User{}, apperrors.New(apperrors.Validation, "At least one account change is required.")
	}
	user, err := s.repo.UpdateUser(ctx, userID, email, hash)
	return user, translateStoreError(err, "Account")
}
