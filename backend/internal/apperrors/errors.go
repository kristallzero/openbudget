package apperrors

import (
	"errors"
)

type Kind string

const (
	PreconditionFailed  Kind = "precondition_failed"
	IdempotencyConflict Kind = "idempotency_conflict"
	Validation          Kind = "validation"
	NotFound            Kind = "not_found"
	Conflict            Kind = "conflict"
	Unauthorized        Kind = "unauthorized"
	Internal            Kind = "internal"
)

type Error struct {
	Kind    Kind
	Message string
	Cause   error
}

func (e *Error) Error() string { return e.Message }
func (e *Error) Unwrap() error { return e.Cause }

func New(kind Kind, message string) error {
	return &Error{Kind: kind, Message: message}
}

func Wrap(kind Kind, message string, cause error) error {
	return &Error{Kind: kind, Message: message, Cause: cause}
}

func Details(err error) (Kind, string, bool) {
	var appError *Error
	if !errors.As(err, &appError) {
		return "", "", false
	}
	return appError.Kind, appError.Message, true
}

func Cause(err error) error {
	var appError *Error
	if errors.As(err, &appError) && appError.Cause != nil {
		return appError.Cause
	}
	return err
}
