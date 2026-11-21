package services

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/exchange"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

type AuthStore interface {
	CreateUserWithSession(context.Context, string, string, string, string, time.Time) (models.User, int64, error)
	UserByEmail(context.Context, string) (models.User, string, error)
	CreateSession(context.Context, int64, string, string, string, time.Time) (int64, error)
	RotateSession(context.Context, string, string, time.Time) (int64, int64, error)
	ActiveSession(context.Context, int64, int64) (bool, error)
	RevokeSession(context.Context, string) error
}

type AccountStore interface {
	UserByID(context.Context, int64) (models.User, error)
	PasswordHashByID(context.Context, int64) (string, error)
	UpdateAccountAtomic(context.Context, int64, string, []byte, int64, func(models.User, string) (models.User, *string, error)) (models.User, error)
}

type CategoryStore interface {
	CategoryList(context.Context, int64, models.RecordType, string, string) (models.CategoryList, error)
	CategoryDetail(context.Context, int64, int64) (models.Category, error)
	CategoryMutation(context.Context, int64, string, []byte, models.CategoryAction) (models.CategoryOutcome, error)
	ListCategories(context.Context, int64, models.RecordType) ([]*models.Category, error)
	CreateCategory(context.Context, int64, models.CategoryRequest) (models.Category, error)
	CategoryByID(context.Context, int64, int64) (models.Category, error)
	UpdateCategory(context.Context, int64, int64, *string, *int64, bool) (models.Category, error)
	CategoryDeletionPreview(context.Context, int64, int64) (models.CategoryDeletionPreview, error)
	DeleteCategory(context.Context, int64, int64, models.CategoryDeletionPreview) error
}

type RecordStore interface {
	JournalList(context.Context, int64, models.JournalFilters, int, string) (models.JournalPage, error)
	JournalDetail(context.Context, int64, int64) (models.JournalRecord, error)
	JournalMutation(context.Context, int64, string, []byte, models.JournalAction, func(*models.JournalRecord, string, string, int64) (models.JournalPrepared, error)) (models.JournalOutcome, error)
	CreateRecord(context.Context, int64, models.RecordRequest) (models.Record, error)
	RecordByID(context.Context, int64, int64) (models.Record, error)
	ListRecords(context.Context, int64, models.RecordType, int, models.RecordFilters) (models.RecordsPage, error)
	UpdateRecord(context.Context, int64, int64, models.RecordPatch) (models.Record, error)
	DeleteRecord(context.Context, int64, int64) error
}

type AnalyticsStore interface {
	Report(context.Context, int64, models.ReportFilter, string) (models.Report, error)
	BreakdownExact(context.Context, int64, models.RecordType, string, string, *int64, int) (models.ExactBreakdown, error)
	SeriesExact(context.Context, int64, string, string, string) (models.ExactSeries, error)
	Breakdown(context.Context, int64, models.RecordType, string, string, *int64, int) (models.Breakdown, error)
	Series(context.Context, int64, string, string, string) (models.Series, error)
}

type CurrencyJobStore interface {
	CurrencyJobIDByKey(context.Context, int64, string) (string, error)
	CurrencyJob(context.Context, int64, string) (models.CurrencyJob, error)
	CurrencyJobMutation(context.Context, int64, string, []byte, models.CurrencyJobAction, func(models.JournalRecord, string, *string) (*models.ConversionSnapshot, error)) (models.CurrencyJob, error)
}
type ImportStore interface {
	ImportIDByKey(context.Context, int64, string) (string, error)
	ImportJob(context.Context, int64, string, func(models.ImportRowPreview, string, *string) (*models.ConversionSnapshot, error)) (models.ImportJob, error)
	ImportMutation(context.Context, int64, string, []byte, models.ImportAction, func(models.ImportRowPreview, string, *string) (*models.ConversionSnapshot, error)) (models.ImportJob, error)
}
type Store interface {
	ImportStore
	DesktopSyncChanges(context.Context, int64, *int64, int) (models.DesktopSyncPage, error)
	ApplySyncCurrency(context.Context, int64, string, []byte, models.SyncCurrencyChange, func(models.JournalRecord, models.SyncCurrencyRate) (models.ConversionSnapshot, error)) error
	ExportSourceID(context.Context) (string, error)
	ExportSourceIdentities(context.Context, int64, []int64) (map[int64]models.PortableIdentity, error)
	CurrencyJobStore
	AuthStore
	AccountStore
	CategoryStore
	RecordStore
	AnalyticsStore
}

type Service struct {
	repo   Store
	secret []byte
	fx     *exchange.Client
}

func New(repo Store, secret string) *Service {
	return NewWithExchange(repo, secret, exchange.New("https://api.frankfurter.dev", nil))
}

func NewWithExchange(repo Store, secret string, client *exchange.Client) *Service {
	return &Service{repo: repo, secret: []byte(secret), fx: client}
}

func translateStoreError(err error, resource string) error {
	if err == nil {
		return nil
	}
	if _, _, ok := apperrors.Details(err); ok {
		return err
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return apperrors.Wrap(apperrors.NotFound, resource+" was not found.", err)
	}
	var pgError *pgconn.PgError
	if errors.As(err, &pgError) {
		switch pgError.Code {
		case "23505":
			return apperrors.Wrap(apperrors.Conflict, resource+" already exists.", err)
		case "23503":
			return apperrors.Wrap(apperrors.Conflict, resource+" is still in use or references an invalid resource.", err)
		case "23001":
			if resource == "Category" {
				return apperrors.Wrap(apperrors.Conflict, "Category contents changed. Review the updated deletion count and confirm again.", err)
			}
			return apperrors.Wrap(apperrors.Conflict, resource+" is still in use.", err)
		case "23514", "22P02", "22007":
			return apperrors.Wrap(apperrors.Validation, "The supplied values are invalid.", err)
		}
	}
	return apperrors.Wrap(apperrors.Internal, "The request could not be completed.", err)
}

func (s *Service) ExportSourceID(ctx context.Context) (string, error) {
	return s.repo.ExportSourceID(ctx)
}

func (s *Service) ExportSourceIdentities(ctx context.Context, userID int64, ids []int64) (map[int64]models.PortableIdentity, error) {
	return s.repo.ExportSourceIdentities(ctx, userID, ids)
}
