import { parseAbsolute, parseDate, parseDateTime, toZoned } from "@internationalized/date";
import { Button, Calendar, CalendarCell, CalendarGrid, Dialog, DialogTrigger, Heading, I18nProvider, Popover } from "react-aria-components";
import { Field } from "./ui";
import type { Account } from "../api/client";

type DateFormat = Account["preferences"]["date_format"];
export function displayDate(iso: string, format: DateFormat): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const [year, month, day] = iso.split("-");
  return format === "DD.MM.YYYY" ? `${day}.${month}.${year}` : format === "MM/DD/YYYY" ? `${month}/${day}/${year}` : iso;
}
export function parseDisplayedDate(value: string, format: DateFormat): string | undefined {
  const pattern = format === "DD.MM.YYYY" ? /^(\d{2})\.(\d{2})\.(\d{4})$/ : format === "MM/DD/YYYY" ? /^(\d{2})\/(\d{2})\/(\d{4})$/ : /^(\d{4})-(\d{2})-(\d{2})$/;
  const match = pattern.exec(value);
  if (!match) return undefined;
  const [year, month, day] = format === "DD.MM.YYYY" ? [match[3], match[2], match[1]] : format === "MM/DD/YYYY" ? [match[3], match[1], match[2]] : [match[1], match[2], match[3]];
  const iso = `${year}-${month}-${day}`;
  try { return parseDate(iso).toString() === iso ? iso : undefined; } catch { return undefined; }
}
type DateControlProps = { value: string; onChange: (value: string) => void; format: DateFormat; label: string; language: "en" | "ru" };

export function DateInput({ value, onChange, format, label, language, error }: DateControlProps & { error?: string }) {
  const calendarLabel = language === "ru" ? "Открыть календарь" : "Open calendar";
  return <div className="ob-date-input">
    <Field label={label} value={value} onChange={(event) => onChange(event.target.value)} error={error} placeholder={format} />
    <DialogTrigger>
      <Button className="ob-button" aria-label={calendarLabel}>▦</Button>
      <Popover className="ob-calendar-popover">
        <Dialog aria-label={label}><DateCalendar label={label} format={format} language={language} value={value} onChange={onChange} /></Dialog>
      </Popover>
    </DialogTrigger>
  </div>;
}

export function DateCalendar({ value, onChange, format, label, language, firstDayOfWeek }: DateControlProps & { firstDayOfWeek?: "mon" }) {
  const iso = parseDisplayedDate(value, format);
  return <I18nProvider locale={language === "ru" ? "ru-RU" : "en-US"}>
    <Calendar aria-label={label} firstDayOfWeek={firstDayOfWeek} value={iso ? parseDate(iso) : null} onChange={(date) => { if (date) onChange(displayDate(date.toString(), format)); }}>
      <header>
        <Button className="ob-button" slot="previous" aria-label={language === "ru" ? "Предыдущий месяц" : "Previous month"}>‹</Button>
        <Heading />
        <Button className="ob-button" slot="next" aria-label={language === "ru" ? "Следующий месяц" : "Next month"}>›</Button>
      </header>
      <CalendarGrid weekdayStyle={firstDayOfWeek ? "short" : undefined}>{(date) => <CalendarCell date={date} />}</CalendarGrid>
    </Calendar>
  </I18nProvider>;
}
export function localDateTimeToISO(date: string, time: string, format: DateFormat, timezone: string): string | undefined {
  const iso = parseDisplayedDate(date, format);
  if (!iso || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return undefined;
  try { return toZoned(parseDateTime(`${iso}T${time}:00`), timezone, "reject").toAbsoluteString(); } catch { return undefined; }
}

export function isoToLocalDateTime(value: string | null, format: DateFormat, timezone: string): { date: string; time: string } {
  if (!value) return { date: "", time: "" };
  try {
    const date = parseAbsolute(value, timezone);
    const iso = `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
    return { date: displayDate(iso, format), time: `${String(date.hour).padStart(2, "0")}:${String(date.minute).padStart(2, "0")}` };
  } catch { return { date: "", time: "" }; }
}
