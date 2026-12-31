// What the assistant says is on hand or out: finds the ingredients its names mean, adds the foods evey
// doesn't hold, changes them in the store, and answers what became of each name.
import { holdsOnly, isKind, isText } from "./assistant-recipes.ts";
import { kitchenIngredients } from "./backoffice/kitchen.ts";
import {
  choiceNeeded,
  chosenOwnerHalf,
  ingredientFrom,
  ingredientsNamed,
  joinedAs,
  type KindAndShop,
} from "./new-ingredients.ts";
import type { Ingredient } from "./recipe.ts";
import type { Shop, Store } from "./store.ts";

type NewFood = KindAndShop & { name: string };
type NamesToChange = { putOnHand?: string[]; takeOut?: string[]; newIngredients?: NewFood[] };

const isListOf = (isItem: (value: unknown) => boolean) => (value: unknown) =>
  Array.isArray(value) && value.every(isItem);

// One with no kind or shop is taken, so that the rest of the call still applies.
const isNewFood = (value: unknown) =>
  holdsOnly(value, { name: isText, kind: isKind, shop: isText }, ["name"]);

export function areNamesToChange(given: unknown): given is NamesToChange {
  return holdsOnly(given, {
    putOnHand: isListOf(isText),
    takeOut: isListOf(isText),
    newIngredients: isListOf(isNewFood),
  });
}

// The ingredients the assistant can name, once a lapsed session has taken out the food it used.
export function nameableIngredients(store: Store, now: Date) {
  store.session(now);
  return kitchenIngredients(store);
}

const namesOf = (ingredients: Ingredient[]) => ingredients.map(({ name }) => name);
const keysOf = (ingredients: Ingredient[]) => ingredients.map(({ key }) => key);

// The ingredients these foods would join as, without those evey holds or can't add.
function newcomersAmong(newFoods: NewFood[], held: Ingredient[], shops: Shop[]): Ingredient[] {
  const newcomers: Ingredient[] = [];
  for (const newFood of newFoods) {
    if (ingredientsNamed([...held, ...newcomers], newFood.name).length > 0) continue;
    const owner = chosenOwnerHalf(newFood, shops);
    const newcomer = owner && ingredientFrom(newFood.name, owner);
    if (newcomer) newcomers.push(newcomer);
  }
  return newcomers;
}

export function changeWhatIsOnHand(
  store: Store,
  now: Date,
  { putOnHand = [], takeOut: namesToTakeOut = [], newIngredients: newFoods = [] }: NamesToChange,
) {
  const namesToPutOnHand = [...putOnHand, ...newFoods.map(({ name }) => name)];
  const shops = store.shops();
  const held = nameableIngredients(store, now);
  const newcomers = newcomersAmong(newFoods, held, shops);
  const known = [...held, ...newcomers];
  const fitting = new Map(
    [...namesToPutOnHand, ...namesToTakeOut].map((givenName) => [
      givenName,
      ingredientsNamed(known, givenName),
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
  const joining = applied.filter((ingredient) => newcomers.includes(ingredient));
  const bought = applied.filter(({ owner }) => owner?.shop);

  const toPutOnHand = bought.filter((ingredient) => meantOnHand.has(ingredient));
  const toTakeOut = bought.filter((ingredient) => meantOut.has(ingredient));
  const changedKeys = store.inTransaction(() => {
    for (const newcomer of joining) store.addIngredient(newcomer, "assistant added", now);
    return [
      ...keysOf(joining),
      ...store.applyAssistantChanges(keysOf(toPutOnHand), keysOf(toTakeOut), now),
    ];
  });
  const isChanged = ({ key }: Ingredient) => changedKeys.includes(key);
  const takenOut = toTakeOut.filter(isChanged);
  const isUnknown = (givenName: string) => fitting.get(givenName)?.length === 0;
  return {
    putOnHand: namesOf(toPutOnHand.filter(isChanged)),
    takenOut: namesOf(takenOut.filter(({ owner }) => !owner?.staple)),
    flaggedOut: namesOf(takenOut.filter(({ owner }) => owner?.staple)),
    alreadySo: namesOf(bought.filter((ingredient) => !isChanged(ingredient))),
    alwaysOnHand: namesOf(applied.filter(({ owner }) => !owner?.shop)),
    ...(joining.length > 0 && {
      newIngredients: joining.map((ingredient) => joinedAs(ingredient, shops)),
    }),
    notApplied: {
      unknown: [...fitting.keys()].filter(isUnknown),
      ...(namesToPutOnHand.some(isUnknown) && {
        toAdd: `for a food evey doesn't have, name it in English and ${choiceNeeded(shops)}`,
      }),
      fitsSeveral: [...fitting]
        .filter(([, { length }]) => length > 1)
        .map(([name, ingredients]) => ({ name, ingredients: namesOf(ingredients) })),
      inBothLists: namesOf([...inBothLists]),
    },
  };
}
