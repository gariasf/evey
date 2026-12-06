import { parseArgs } from "node:util";
import { systemClock } from "./clock.ts";
import { inputKinds, openLiveOrFixtureStore, type Store } from "./store.ts";

const weekMs = 7 * 24 * 60 * 60 * 1000;

export function usageReport(store: Store, now: Date, weeks: number): string {
  const firstWeekStartMs = now.getTime() - weeks * weekMs;
  const weekCounts = Array.from(
    { length: weeks },
    () => new Map(inputKinds.map((kind) => [kind, 0])),
  );
  for (const { kind, at } of store.inputsSince(new Date(firstWeekStartMs))) {
    const weekIndex = Math.min(Math.floor((at.getTime() - firstWeekStartMs) / weekMs), weeks - 1);
    const countsByKind = weekCounts[weekIndex];
    countsByKind.set(kind, (countsByKind.get(kind) ?? 0) + 1);
  }
  const header = ["week from ", ...inputKinds].join("  ");
  const rows = weekCounts.map((countsByKind, index) => {
    const weekStart = new Date(firstWeekStartMs + index * weekMs).toISOString().slice(0, 10);
    const cells = inputKinds.map((kind) => String(countsByKind.get(kind)).padStart(kind.length));
    return [weekStart, ...cells].join("  ");
  });
  return [header, ...rows].join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { weeks: { type: "string", default: "4" } } });
  const weeks = Number(values.weeks);
  if (!Number.isInteger(weeks) || weeks < 1) {
    console.error(`--weeks takes a whole number of weeks, not ${values.weeks}`);
    process.exitCode = 1;
  } else {
    const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
    console.log(usageReport(store, systemClock(), weeks));
    store.close();
  }
}
