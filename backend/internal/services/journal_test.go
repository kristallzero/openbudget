package services

import (
	"encoding/json"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"testing"
)

func TestProvenanceSemanticEquality(t *testing.T) {
	a := models.ConversionSnapshot{Rate: "1", Provenance: json.RawMessage(`[{"key":"ecb","rate":1.123456789012345678,"extra":1e2}]`)}
	b := a
	b.Provenance = json.RawMessage(`[{"extra":100,"rate":1.123456789012345678,"key":"ecb"}]`)
	if !snapshotEqual(a, b) {
		t.Fatal("equivalent provenance differs")
	}
	b.Provenance = json.RawMessage(`[{"extra":100,"rate":1.123456789012345679,"key":"ecb"}]`)
	if snapshotEqual(a, b) {
		t.Fatal("distinct high precision values compared equal")
	}
}
func TestFilterAmountsAcceptLargeMajorUnits(t *testing.T) {
	for _, v := range []string{"99999999999999999999999999999999999999", "99999999999999999999999999999999999999.999", "0.01"} {
		if _, err := parseFilterAmount(v); err != nil {
			t.Errorf("%s: %v", v, err)
		}
	}
	for _, v := range []string{"1e2", "-1", "1.0001", "999999999999999999999999999999999999999"} {
		if _, err := parseFilterAmount(v); err == nil {
			t.Errorf("accepted %s", v)
		}
	}
}
