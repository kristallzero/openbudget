import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DateInput } from "./DateInput";

afterEach(cleanup);

it("localizes calendar headings and weekdays independently of the browser locale", async () => {
  render(<DateInput label="Дата" value="15.11.2026" format="DD.MM.YYYY" language="ru" onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Открыть календарь" }));
  expect(await screen.findByRole("grid", { name: /ноябрь.*2026/i })).toBeTruthy();
  expect(screen.getByRole("button", { name: /понедельник, 2 ноября/i })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Следующий месяц" }));
  expect(await screen.findByRole("grid", { name: /декабрь.*2026/i })).toBeTruthy();
});

it("keeps the selected date format when the calendar language changes", async () => {
  const change = vi.fn();
  render(<DateInput label="Date" value="15.11.2026" format="DD.MM.YYYY" language="en" onChange={change} />);
  fireEvent.click(screen.getByRole("button", { name: "Open calendar" }));
  expect(await screen.findByRole("grid", { name: /November 2026/ })).toBeTruthy();
  fireEvent.click(screen.getByText("21", { selector: ".react-aria-CalendarCell" }));
  expect(change).toHaveBeenCalledWith("21.11.2026");
});
