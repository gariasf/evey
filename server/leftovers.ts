export type Leftover = {
  id: number;
  recipeId: string;
  dish: string;
  cookedOn: string;
  eatBy: string;
  ended?: { on: string; reason: "aged out" };
};

function noonOn(day: string, addedDays = 0) {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  return new Date(year, month - 1, dayOfMonth + addedDays, 12);
}

export function dayOf(at: Date): string {
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

export function addDays(day: string, days: number): string {
  return dayOf(noonOn(day, days));
}

export function weekday(day: string): string {
  return noonOn(day).toLocaleDateString("en-GB", { weekday: "short" });
}

export function homeLine({ cookedOn, eatBy }: Leftover, today: string): string {
  const line = `cooked ${weekday(cookedOn)} · eat by ${weekday(eatBy)}`;
  return eatBy === today ? `${line} · eat today` : line;
}
