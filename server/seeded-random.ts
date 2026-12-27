// Random numbers that come the same for the same seed.
export type Random = () => number;

const largestState = 2 ** 31 - 1;

export function randomFrom(seed: number): Random {
  let state = (seed * 7919 + 1) % largestState;
  return () => {
    state = (state * 48271) % largestState;
    return state / largestState;
  };
}

export const wholeBetween = (random: Random, least: number, most: number) =>
  least + Math.floor(random() * (most - least + 1));
