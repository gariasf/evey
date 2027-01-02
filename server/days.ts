// Calendar days as the pantry and the store keep them, YYYY-MM-DD, and how days and times read on a
// page, all in the server's time zone.
export function dayOf(at: Date): string {
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

// "Sat 10:12".
export function weekdayAndTime(at: Date): string {
  return at
    .toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })
    .replace(",", "");
}
