package services

import "context"

type ReadinessChecker interface {
	Check(context.Context) error
}

type HealthService struct {
	readinessChecker ReadinessChecker
}

func NewHealthService(readinessChecker ReadinessChecker) *HealthService {
	return &HealthService{readinessChecker: readinessChecker}
}

func (s *HealthService) Ready(ctx context.Context) error {
	return s.readinessChecker.Check(ctx)
}
