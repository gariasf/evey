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

const namesOf = (ingredients: Ingredient[]) => ingredients.map(({ name }) => name);
const keysOf = (ingredients: Ingredient[]) => ingredients.map(({ key }) => key);

function fits({ key, name, owner }: Ingredient, givenName: string) {
  return [key, name, owner?.shelfName ?? name].map(plainText).includes(plainText(givenName));
}

export function changeWhatIsOnHand(
  store: Store,
  now: Date,
  { putOnHand = [], takeOut = [] }: NamesToChange,
) {
  // A lapsed session takes out the food it used only once the store is asked for it.
  store.session(now);
  const known = usedIngredients(store);
  const fitting = new Map(
    [...putOnHand, ...takeOut].map((givenName) => [
      givenName,
      known.filter((ingredient) => fits(ingredient, givenName)),
    ]),
  );
  // The ingredients that one of the names fits, and no other ingredient does.
  const meantBy = (givenNames: string[]) => {
    const meant = givenNames.map((givenName) => fitting.get(givenName) ?? []);
    return new Set(meant.filter(({ length }) => length === 1).flat());
  };
  const meantOnHand = meantBy(putOnHand);
  const meantOut = meantBy(takeOut);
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
