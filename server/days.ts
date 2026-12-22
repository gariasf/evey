// Calendar days as the pantry and the store keep them, YYYY-MM-DD, and how days and times read on a
// page, all in the server's time zone.
export function dayOf(at: Date): string {
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

export function addDays(day: string, days: number): string {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  return dayOf(new Date(year, month - 1, dayOfMonth + days, 12));
}

// "Thu" up to 6 days ahead, "Sat 19 Dec" from there on.
export function comingDay(day: string, today: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", {
    weekday: "short",
    ...(day > addDays(today, 6) && { day: "numeric", month: "short" }),
  });
}

// "Sat 10:12".
export function weekdayAndTime(at: Date): string {
  return at
    .toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })
    .replace(",", "");
}
