// Package money implements exact minor-unit conversion without floating point.
package money

import (
	"fmt"
	"math/big"
	"strconv"
	"strings"
)

// Precision identifies supported ISO currencies and their minor-unit precision.
func Precision(code string) (int, bool) {
	switch code {
	case "BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND":
		return 3, true
	case "BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF":
		return 0, true
	case "AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN", "BAM", "BBD", "BDT", "BGN", "BMD", "BND", "BOB", "BRL", "BSD", "BTN", "BWP", "BYN", "BZD", "CAD", "CDF", "CHF", "CNY", "COP", "CRC", "CUP", "CVE", "CZK", "DKK", "DOP", "DZD", "EGP", "ERN", "ETB", "EUR", "FJD", "FKP", "GBP", "GEL", "GHS", "GIP", "GMD", "GTQ", "GYD", "HKD", "HNL", "HTG", "HUF", "IDR", "ILS", "INR", "IRR", "JMD", "KES", "KGS", "KHR", "KPW", "KYD", "KZT", "LAK", "LBP", "LKR", "LRD", "LSL", "MAD", "MDL", "MGA", "MKD", "MMK", "MNT", "MOP", "MRU", "MUR", "MVR", "MWK", "MXN", "MYR", "MZN", "NAD", "NGN", "NIO", "NOK", "NPR", "NZD", "PAB", "PEN", "PGK", "PHP", "PKR", "PLN", "QAR", "RON", "RSD", "RUB", "SAR", "SBD", "SCR", "SDG", "SEK", "SGD", "SHP", "SLE", "SOS", "SRD", "SSP", "STN", "SVC", "SYP", "SZL", "THB", "TJS", "TMT", "TOP", "TRY", "TTD", "TWD", "TZS", "UAH", "USD", "UYU", "UZS", "VED", "VES", "WST", "YER", "ZAR", "ZMW", "ZWG":
		return 2, true
	}
	return 0, false
}
func pow10(n int) *big.Int { return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(n)), nil) }

// ParseUnits parses a nonnegative plain decimal, enforcing scale and a 38-digit minor-unit limit.
func ParseUnits(value string, scale int, positive bool) (*big.Int, error) {
	if value == "" || scale < 0 || scale > 18 {
		return nil, fmt.Errorf("invalid decimal")
	}
	parts := strings.Split(value, ".")
	if len(parts) > 2 || parts[0] == "" {
		return nil, fmt.Errorf("invalid decimal")
	}
	frac := ""
	if len(parts) == 2 {
		frac = parts[1]
		if frac == "" {
			return nil, fmt.Errorf("invalid precision")
		}
		if len(frac) > scale {
			if strings.Trim(frac[scale:], "0") != "" {
				return nil, fmt.Errorf("invalid precision")
			}
			frac = frac[:scale]
		}
	}
	for _, part := range parts {
		for _, c := range part {
			if c < '0' || c > '9' {
				return nil, fmt.Errorf("invalid decimal")
			}
		}
	}
	digits := strings.TrimLeft(parts[0]+frac+strings.Repeat("0", scale-len(frac)), "0")
	if digits == "" {
		digits = "0"
	}
	if len(digits) > 38 {
		return nil, fmt.Errorf("amount exceeds 38 minor-unit digits")
	}
	n, ok := new(big.Int).SetString(digits, 10)
	if !ok || positive && n.Sign() == 0 {
		return nil, fmt.Errorf("amount must be positive")
	}
	return n, nil
}
func FormatUnits(n *big.Int, scale int) string {
	digits := n.String()
	sign := ""
	if strings.HasPrefix(digits, "-") {
		sign = "-"
		digits = digits[1:]
	}
	if scale == 0 {
		return sign + digits
	}
	if len(digits) <= scale {
		digits = strings.Repeat("0", scale-len(digits)+1) + digits
	}
	return sign + digits[:len(digits)-scale] + "." + digits[len(digits)-scale:]
}

// Convert rounds each operation independently to target minor units, ties to even.
func Convert(amount, source, target, rate string) (string, error) {
	sp, ok := Precision(source)
	if !ok {
		return "", fmt.Errorf("unsupported source currency")
	}
	tp, ok := Precision(target)
	if !ok {
		return "", fmt.Errorf("unsupported target currency")
	}
	units, err := ParseUnits(amount, sp, true)
	if err != nil {
		return "", err
	}
	parts := strings.Split(rate, ".")
	scale := 0
	if len(parts) == 2 {
		scale = len(parts[1])
	}
	r, err := ParseUnits(rate, scale, true)
	if err != nil {
		return "", err
	}
	numerator := new(big.Int).Mul(units, r)
	numerator.Mul(numerator, pow10(tp))
	denominator := pow10(sp + scale)
	quotient, remainder := new(big.Int).QuoRem(numerator, denominator, new(big.Int))
	twice := new(big.Int).Lsh(remainder, 1)
	cmp := twice.Cmp(denominator)
	if cmp > 0 || cmp == 0 && quotient.Bit(0) == 1 {
		quotient.Add(quotient, big.NewInt(1))
	}
	if len(quotient.String()) > 38 {
		return "", fmt.Errorf("converted amount exceeds 38 minor-unit digits")
	}
	return FormatUnits(quotient, tp), nil
}

// NormalizeRate expands JSON decimal exponents without rounding or floating point.
func NormalizeRate(raw string) (string, error) {
	parts := strings.FieldsFunc(raw, func(r rune) bool { return r == 'e' || r == 'E' })
	if len(parts) < 1 || len(parts) > 2 {
		return "", fmt.Errorf("invalid rate")
	}
	exponent := 0
	var err error
	if len(parts) == 2 {
		exponent, err = strconv.Atoi(parts[1])
		if err != nil || exponent < -100 || exponent > 100 {
			return "", fmt.Errorf("invalid rate exponent")
		}
	}
	mantissa := strings.Split(parts[0], ".")
	if len(mantissa) > 2 || mantissa[0] == "" {
		return "", fmt.Errorf("invalid rate")
	}
	fraction := ""
	if len(mantissa) == 2 {
		fraction = mantissa[1]
		if fraction == "" {
			return "", fmt.Errorf("invalid rate")
		}
	}
	digits := mantissa[0] + fraction
	for _, r := range digits {
		if r < '0' || r > '9' {
			return "", fmt.Errorf("invalid rate")
		}
	}
	point := len(mantissa[0]) + exponent
	if point <= 0 {
		digits = "0." + strings.Repeat("0", -point) + digits
	} else if point >= len(digits) {
		digits += strings.Repeat("0", point-len(digits))
	} else {
		digits = digits[:point] + "." + digits[point:]
	}
	decimal := strings.Split(digits, ".")
	if len(decimal) == 2 {
		decimal[1] = strings.TrimRight(decimal[1], "0")
		if decimal[1] != "" {
			digits = decimal[0] + "." + decimal[1]
		} else {
			digits = decimal[0]
		}
	}
	scale := 0
	if len(decimal) == 2 {
		scale = len(decimal[1])
	}
	if _, err = ParseUnits(digits, scale, true); err != nil {
		return "", err
	}
	return digits, nil
}
