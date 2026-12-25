// What the assistant says is on hand or out: finds the ingredients its names mean, changes them in
// the store, and answers what became of each name.
import { usedIngredients } from "./backoffice/kitchen.ts";
import type { Ingredient } from "./recipe.ts";
import { plainText, type Store } from "./store.ts";

type NamesToChange = { putOnHand?: string[]; takeOut?: string[] };

export function areNamesToChange(given: unknown): given is NamesToChange {
  if (typeof given !== "object" || given === null || Array.isArray(given)) return false;
  return Object.entries(given).every(
    ([list, names]) =>
      ["putOnHand", "takeOut"].includes(list) &&
      Array.isArray(names) &&
      names.every((name) => typeof name === "string"),
  );
}

// The ingredients the assistant can name, once a lapsed session has taken out the food it used.
export function nameableIngredients(store: Store, now: Date) {
  store.session(now);
  return usedIngredients(store);
}

const namesOf = (ingredients: Ingredient[]) => ingredients.map(({ name }) => name);
const keysOf = (ingredients: Ingredient[]) => ingredients.map(({ key }) => key);

function fits({ key, name, owner }: Ingredient, givenName: string) {
  return [key, name, owner?.shelfName ?? name].map(plainText).includes(plainText(givenName));
}

export function changeWhatIsOnHand(
  store: Store,
  now: Date,
  { putOnHand: namesToPutOnHand = [], takeOut: namesToTakeOut = [] }: NamesToChange,
) {
  const known = nameableIngredients(store, now);
  const fitting = new Map(
    [...namesToPutOnHand, ...namesToTakeOut].map((givenName) => [
      givenName,
      known.filter((ingredient) => fits(ingredient, givenName)),
    ]),
  );
  const ingredientsFittedAlone = (givenNames: string[]) => {
    const meant = givenNames.map((givenName) => fitting.get(givenName) ?? []);
    return new Set(meant.filter(({ length }) => length === 1).flat());
  };
  const meantOnHand = ingredientsFittedAlone(namesToPutOnHand);
  const meantOut = ingredientsFittedAlone(namesToTakeOut);
  const inBothLists = meantOnHand.intersection(meantOut);
  const applied = [...meantOnHand.symmetricDifference(meantOut)];
  const bought = applied.filter(({ owner }) => owner?.shop);

  const toPutOnHand = bought.filter((ingredient) => meantOnHand.has(ingredient));
  const toTakeOut = bought.filter((ingredient) => meantOut.has(ingredient));
  const changedKeys = store.applyAssistantChanges(keysOf(toPutOnHand), keysOf(toTakeOut), now);
  const isChanged = ({ key }: Ingredient) => changedKeys.includes(key);
  const takenOut = toTakeOut.filter(isChanged);
  return {
    putOnHand: namesOf(toPutOnHand.filter(isChanged)),
    takenOut: namesOf(takenOut.filter(({ owner }) => !owner?.staple)),
    flaggedOut: namesOf(takenOut.filter(({ owner }) => owner?.staple)),
    alreadySo: namesOf(bought.filter((ingredient) => !isChanged(ingredient))),
    alwaysOnHand: namesOf(applied.filter(({ owner }) => !owner?.shop)),
    notApplied: {
      unknown: [...fitting].filter(([, { length }]) => length === 0).map(([name]) => name),
      fitsSeveral: [...fitting]
        .filter(([, { length }]) => length > 1)
        .map(([name, ingredients]) => ({ name, ingredients: namesOf(ingredients) })),
      inBothLists: namesOf([...inBothLists]),
    },
  };
}
