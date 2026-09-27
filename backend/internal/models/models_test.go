package models

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestMoneyMarshalJSONSupportsNegativeBalances(t *testing.T) {
	t.Parallel()
	for amount, expected := range map[Money]string{-1: "-0.01", -50: "-0.50", -150: "-1.50", 0: "0.00", 105: "1.05"} {
		raw, err := json.Marshal(amount)
		if err != nil {
			t.Fatalf("marshal %d: %v", amount, err)
		}
		if string(raw) != expected {
			t.Errorf("marshal %d = %s, want %s", amount, raw, expected)
		}
	}
}

func TestMoneyUnmarshalJSONRejectsOverflowAndStrings(t *testing.T) {
	t.Parallel()
	for _, raw := range []string{`"1.00"`, `9223372036854775807.00`, `1.`, `0`, `-1`} {
		var amount Money
		if err := json.Unmarshal([]byte(raw), &amount); err == nil {
			t.Errorf("expected %s to be rejected", raw)
		}
	}
}

func TestMoneyUnmarshalJSONAcceptsMaximum(t *testing.T) {
	t.Parallel()
	var amount Money
	if err := json.Unmarshal([]byte(`999999999999.99`), &amount); err != nil {
		t.Fatal(err)
	}
	if amount != 99999999999999 {
		t.Fatalf("amount = %d", amount)
	}
}

func TestMoneyFilterParserAcceptsZero(t *testing.T) {
	t.Parallel()
	amount, err := ParseMoney("0")
	if err != nil {
		t.Fatal(err)
	}
	if amount != 0 {
		t.Fatalf("amount = %d", amount)
	}
}

func TestRecordOccurrenceDateRemainsDateOnly(t *testing.T) {
	t.Parallel()
	raw, err := json.Marshal(Record{OccurredOn: "2026-09-09"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"occurred_on":"2026-09-09"`) {
		t.Fatalf("unexpected JSON: %s", raw)
	}
}
