import { describe, expect, it } from "vitest";
import { displayAmount, localizeDecimal, rateSourceLabel, normalizeAmount, normalizeAmountBound } from "./money";
describe("exact transaction money", () => {
  it("localizes exact rate strings without rounding and distinguishes unverified provenance", () => {
    expect(localizeDecimal("12345678901234567890.123456789012345678", "ru")).toBe("12345678901234567890,123456789012345678");
    expect(localizeDecimal("0.000000000000000001", "en")).toBe("0.000000000000000001");
    expect(rateSourceLabel("manual", "ru")).toBe("Вручную");
    expect(rateSourceLabel("manual", "en")).toBe("Manual");
    expect(rateSourceLabel("identity", "en")).toBe("Same currency");
    expect(rateSourceLabel("frankfurter", "ru")).toBe("Frankfurter");
    expect(rateSourceLabel("imported", "en")).toContain("unverified");
    expect(rateSourceLabel("other", "en")).toBe("other");
  });
  it("normalizes decimal comma without binary floating point", () => {
    expect(normalizeAmount("123456789012345678901234567890.12", "USD")).toBe("123456789012345678901234567890.12");
    expect(normalizeAmount("1,2", "USD")).toBe("1.20");
    expect(normalizeAmount("004", "JPY")).toBe("4");
    expect(normalizeAmount("1.234", "KWD")).toBe("1.234");
  });
  it("rejects incomplete, nonnumeric, zero and excessive precision on submission", () => {
    for (const draft of ["", "1,", "1.", "abc", "1e2", "0", "1.001"]) expect(normalizeAmount(draft, "USD")).toBeUndefined();
    expect(normalizeAmount("1.1", "JPY")).toBeUndefined();
    expect(normalizeAmount("9".repeat(39), "USD")).toBeUndefined();
  });
  it("accepts server-supported 38-digit amount bounds without scaling overflow", () => {
    expect(normalizeAmountBound("9".repeat(38))).toBe(`${"9".repeat(38)}.000`);
    expect(normalizeAmountBound(`${"9".repeat(36)}.99`)).toBe(`${"9".repeat(36)}.990`);
    expect(normalizeAmountBound("9".repeat(39))).toBeUndefined();
    expect(normalizeAmountBound("1.0001")).toBeUndefined();
  });
  it("formats large exact amounts without rounding", () => {
    expect(displayAmount("12345678901234567890.12", "USD", "en")).toBe("12,345,678,901,234,567,890.12$");
  });
});
