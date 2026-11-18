import { describe, expect, it } from "vitest";
import { displayDate, isoToLocalDateTime, localDateTimeToISO, parseDisplayedDate } from "./DateInput";
describe("transaction dates", () => {
  it("obeys the preference independently of language", () => {
    expect(displayDate("2026-11-14", "DD.MM.YYYY")).toBe("14.11.2026");
    expect(parseDisplayedDate("11/14/2026", "MM/DD/YYYY")).toBe("2026-11-14");
    expect(parseDisplayedDate("2026-11-14", "YYYY-MM-DD")).toBe("2026-11-14");
    expect(parseDisplayedDate("31.02.2026", "DD.MM.YYYY")).toBeUndefined();
  });
  it("converts creation-time bounds in the account timezone", () => {
    const instant = localDateTimeToISO("14.11.2026", "12:30", "DD.MM.YYYY", "Europe/Istanbul");
    expect(instant).toBe("2026-11-14T09:30:00.000Z");
    expect(isoToLocalDateTime(instant!, "MM/DD/YYYY", "Europe/Istanbul")).toEqual({ date: "11/14/2026", time: "12:30" });
    expect(localDateTimeToISO("29.03.2026", "02:30", "DD.MM.YYYY", "Europe/Berlin")).toBeUndefined();
  });
});
