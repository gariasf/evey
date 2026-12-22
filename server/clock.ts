export type Clock = () => Date;

// The time a device says something happened, or its arrival when that is in the future or too old.
export function plausibleTime(claimedMs: number, arrivedAt: Date, oldestAgeMs: number): Date {
  const arrivedMs = arrivedAt.getTime();
  return claimedMs > arrivedMs - oldestAgeMs && claimedMs < arrivedMs
    ? new Date(claimedMs)
    : arrivedAt;
}

export const systemClock: Clock = () => new Date();
