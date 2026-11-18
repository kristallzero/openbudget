package money

import (
	"encoding/json"
	"math/big"
	"os"
	"testing"
)

func TestGoldenConversions(t *testing.T) {
	var fixture struct {
		Cases         []struct{ Currency, Amount, Target, Rate, Expected string }
		AggregateCase struct {
			Currency               string
			Amounts                []string
			Target, Rate, Expected string
		} `json:"aggregate_case"`
	}
	raw, err := os.ReadFile("../../../scripts/fixtures/currency-conversions.json")
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, c := range fixture.Cases {
		got, err := Convert(c.Amount, c.Currency, c.Target, c.Rate)
		if err != nil || got != c.Expected {
			t.Errorf("%s %s -> %s at %s = %s, %v; want %s", c.Amount, c.Currency, c.Target, c.Rate, got, err, c.Expected)
		}
	}
	total := new(big.Int)
	p, _ := Precision(fixture.AggregateCase.Target)
	for _, amount := range fixture.AggregateCase.Amounts {
		value, err := Convert(amount, fixture.AggregateCase.Currency, fixture.AggregateCase.Target, fixture.AggregateCase.Rate)
		if err != nil {
			t.Fatal(err)
		}
		minor, err := ParseUnits(value, p, false)
		if err != nil {
			t.Fatal(err)
		}
		total.Add(total, minor)
	}
	if got := FormatUnits(total, p); got != fixture.AggregateCase.Expected {
		t.Fatalf("sum = %s", got)
	}
}
func TestDecimalBounds(t *testing.T) {
	for _, value := range []string{"1e2", "-1", "+1", "1.001", "0", "999999999999999999999999999999999999999"} {
		if _, err := ParseUnits(value, 2, true); err == nil {
			t.Errorf("accepted %q", value)
		}
	}
	if _, err := Convert("1", "JPY", "USD", "0.1234567890123456789"); err == nil {
		t.Fatal("accepted rate with >18 fractional digits")
	}
}
func TestFormatNegativeSmallValue(t *testing.T) {
	if got := FormatUnits(big.NewInt(-5), 2); got != "-0.05" {
		t.Fatalf("got %q", got)
	}
}
func TestNormalizeScientificRate(t *testing.T) {
	for _, tc := range []struct{ in, want string }{{"1e-8", "0.00000001"}, {"1.2300e2", "123"}, {"0.000000000000000001", "0.000000000000000001"}} {
		got, err := NormalizeRate(tc.in)
		if err != nil || got != tc.want {
			t.Errorf("%s: %s %v", tc.in, got, err)
		}
	}
}
