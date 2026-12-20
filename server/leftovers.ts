export type Leftover = {
  id: number;
  recipeId?: string;
  dish: string;
  cookedOn: string;
  eatBy: string;
  frozenOn?: string;
  ended?: { on: string; reason: "aged out" | LeftoverPress };
};

export const leftoverPresses = ["finished", "froze all", "froze some", "thawed"] as const;
export type LeftoverPress = (typeof leftoverPresses)[number];

export const putAwayPresses: LeftoverPress[] = ["froze all", "froze some"];

export function pressesOffered({ frozenOn }: Leftover): LeftoverPress[] {
  return frozenOn === undefined ? ["finished", "froze all", "froze some"] : ["thawed", "finished"];
}

function noonOn(day: string, addedDays = 0, addedMonths = 0) {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  return new Date(year, month - 1 + addedMonths, dayOfMonth + addedDays, 12);
}

export function dayOf(at: Date): string {
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

export function nextHomeChange(at: Date): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1);
}

export function addDays(day: string, days: number): string {
  return dayOf(noonOn(day, days));
}

export function addMonths(day: string, months: number): string {
  return dayOf(noonOn(day, 0, months));
}

export function weekday(day: string): string {
  return noonOn(day).toLocaleDateString("en-GB", { weekday: "short" });
}

export function phoneDate(day: string): string {
  return noonOn(day).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

export function homeLine({ cookedOn, eatBy, frozenOn }: Leftover, today: string): string {
  if (frozenOn !== undefined) return `frozen ${weekday(frozenOn)}`;
  const line = `cooked ${weekday(cookedOn)} · eat by ${weekday(eatBy)}`;
  return eatBy === today ? `${line} · eat today` : line;
}
