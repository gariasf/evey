// An ingredient's local names: what one may be, and how they are kept and shown. Its English name is
// read in new-ingredients.ts.
import { tidyName } from "./new-ingredients.ts";
import type { LocalNames } from "./recipe.ts";

export const mostLocalNameCharacters = 60;

export function isLocalName(value: unknown) {
  if (typeof value !== "string") return false;
  const { length } = tidyName(value);
  return length >= 1 && length <= mostLocalNameCharacters;
}

export const isLocalNameByField = {
  catalanName: isLocalName,
  spanishName: isLocalName,
} satisfies Record<keyof LocalNames, unknown>;

// The local names among these fields, as evey keeps them, without the blank ones.
export function localNamesIn({ catalanName = "", spanishName = "" }: LocalNames): LocalNames {
  const tidied = { catalanName: tidyName(catalanName), spanishName: tidyName(spanishName) };
  return Object.fromEntries(Object.entries(tidied).filter(([, name]) => name !== ""));
}

export const localNamesText = ({ catalanName, spanishName }: LocalNames) =>
  [catalanName, spanishName].filter(Boolean).join(" · ");
