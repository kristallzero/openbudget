package repositories

import "context"

// ApplicationReadinessRepository is the initial readiness implementation. A
// PostgreSQL-backed check will replace it when persistence is introduced.
type ApplicationReadinessRepository struct{}

func NewApplicationReadinessRepository() *ApplicationReadinessRepository {
	return &ApplicationReadinessRepository{}
}

func (r *ApplicationReadinessRepository) Check(context.Context) error {
	return nil
}
