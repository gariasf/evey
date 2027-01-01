// What the assistant says of ingredients, in names: on hand or out, one food under two names, or their
// local names. It adds the foods evey doesn't hold, and answers what became of each name.
import { holdsOnly, isKind, isText } from "./assistant-recipes.ts";
import { kitchenIngredients } from "./backoffice/kitchen.ts";
import {
  isLocalName,
  isLocalNameByField,
  localNamesIn,
  mostLocalNameCharacters,
} from "./local-names.ts";
import {
  choiceNeeded,
  chosenOwnerHalf,
  ingredientFrom,
  ingredientsNamed,
  joinedAs,
  type KindAndShop,
} from "./new-ingredients.ts";
import type { Ingredient, LocalNames, ShownIngredient } from "./recipe.ts";
import type { Renderer } from "./renderer.ts";
import { unfitSteps } from "./step-sizes.ts";
import type { Shop, Store } from "./store.ts";

type NewFood = KindAndShop & LocalNames & { name: string };
type NamesToLink = { nameThatStays: string; otherName: string };
type NameToSeparate = { otherName: string };
type LocalNamesToSet = { ingredients: (LocalNames & { name: string })[] };
type NamesToChange = { putOnHand?: string[]; takeOut?: string[]; newIngredients?: NewFood[] };

const isListOf = (isItem: (value: unknown) => boolean) => (value: unknown) =>
  Array.isArray(value) && value.every(isItem);

// Needing a kind here would refuse the whole call, held food included.
const isNewFood = (value: unknown) =>
  holdsOnly(value, { name: isText, kind: isKind, shop: isText, ...isLocalNameByField }, ["name"]);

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

function newcomersAmong(newFoods: NewFood[], held: Ingredient[], shops: Shop[]): Ingredient[] {
  const newcomers: Ingredient[] = [];
  for (const newFood of newFoods) {
    if (ingredientsNamed([...held, ...newcomers], newFood.name).length > 0) continue;
    const owner = chosenOwnerHalf(newFood, shops);
    const newcomer = owner && ingredientFrom(newFood.name, owner);
    if (newcomer) newcomers.push({ ...newcomer, ...localNamesIn(newFood) });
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

export function areNamesToLink(given: unknown): given is NamesToLink {
  const isValidByField = { nameThatStays: isText, otherName: isText };
  return holdsOnly(given, isValidByField, Object.keys(isValidByField));
}

export function isNameToSeparate(given: unknown): given is NameToSeparate {
  return holdsOnly(given, { otherName: isText }, ["otherName"]);
}

function oneNamed(ingredients: Ingredient[], givenName: string, whyNone: string) {
  const fitting = ingredientsNamed(ingredients, givenName);
  if (fitting.length === 0) return whyNone;
  if (fitting.length === 1) return fitting[0];
  const withKey = fitting.find(({ key }) => key === givenName);
  const keys = keysOf(fitting).join(" or ");
  return withKey ?? `${givenName} fits several: name one by its key, ${keys}`;
}

function oneShown(held: ShownIngredient[], givenName: string) {
  const shown = held.map(({ otherNames: _otherNames, ...ingredient }): Ingredient => ingredient);
  const [linkedTo] = ingredientsNamed(held, givenName);
  const whyNone = linkedTo
    ? `${givenName} is already another name of ${linkedTo.name}`
    : `evey has no ingredient called ${givenName}`;
  return oneNamed(shown, givenName, whyNone);
}

// A recipe held under the other name was measured for the terminal under that one.
async function recipeUnfitOnceLinked(
  store: Store,
  staying: Ingredient,
  other: Ingredient,
  renderer: Renderer,
) {
  const ingredientOnceLinked = (key: string) => {
    const shown = store.ingredient(key);
    return shown?.key === other.key ? { ...shown, name: staying.name } : shown;
  };
  for (const recipe of store.recipes()) {
    const usesOther = recipe.source.ingredients.some(
      ({ ingredientKey }) => store.shownKey(ingredientKey) === other.key,
    );
    if (!usesOther) continue;
    const stepIds = await unfitSteps(recipe, ingredientOnceLinked, renderer);
    if (stepIds.length > 0) return recipe;
  }
}

export async function linkTwoNames(
  store: Store,
  now: Date,
  { nameThatStays, otherName }: NamesToLink,
  renderer: Renderer,
) {
  const held = nameableIngredients(store, now);
  const staying = oneShown(held, nameThatStays);
  if (typeof staying === "string") return { notLinked: staying };
  const other = oneShown(held, otherName);
  if (typeof other === "string") return { notLinked: other };
  if (staying.key === other.key) {
    return { notLinked: `both names are of one ingredient, ${staying.name}` };
  }
  const unfit = await recipeUnfitOnceLinked(store, staying, other, renderer).catch(() => "unknown");
  if (typeof unfit === "string") {
    return { notLinked: "evey couldn't finish checking that its recipes still fit the terminal" };
  }
  if (unfit !== undefined) {
    const recipeName = unfit.source.name.english;
    return {
      notLinked: `as ${staying.name} it would make a step of ${recipeName} too long for the terminal: keep the other name instead`,
    };
  }
  if (!store.linkNames({ stayingKey: staying.key, otherKey: other.key }, now)) {
    return { notLinked: "one of them was linked while evey checked: send this again" };
  }
  const otherNames = store.ingredient(staying.key)?.otherNames ?? [];
  return { linked: { name: staying.name, otherNames: namesOf(otherNames) } };
}

export function separateTwoNames(store: Store, now: Date, { otherName }: NameToSeparate) {
  const otherNames = nameableIngredients(store, now).flatMap((held) => held.otherNames ?? []);
  const whyNone = `${otherName} is not another name of any ingredient`;
  const other = oneNamed(otherNames, otherName, whyNone);
  if (typeof other === "string") return { notSeparated: other };
  const staying = store.ingredient(other.key) ?? other;
  store.separateNames(other.key, "assistant separated", now);
  return { separated: namesOf([staying, other]) };
}

// A local name evey can't keep is told for its own ingredient, so here any text will do.
const isIngredientToName = (value: unknown) =>
  ["catalanName", "spanishName"].some((field) =>
    holdsOnly(value, { name: isText, catalanName: isText, spanishName: isText }, ["name", field]),
  );

export function areLocalNamesToSet(given: unknown): given is LocalNamesToSet {
  return holdsOnly(given, { ingredients: isListOf(isIngredientToName) }, ["ingredients"]);
}

export function setLocalNames(store: Store, now: Date, { ingredients }: LocalNamesToSet) {
  const held = nameableIngredients(store, now);
  const named = new Set<Ingredient>();
  const notSet: string[] = [];
  store.inTransaction(() => {
    for (const { name, ...localNames } of ingredients) {
      const ingredient = Object.values(localNames).every(isLocalName)
        ? oneNamed(held, name, `evey has no ingredient called ${name}`)
        : `${name} was given a local name that is blank or over ${mostLocalNameCharacters} characters`;
      if (typeof ingredient === "string") {
        notSet.push(ingredient);
        continue;
      }
      store.setLocalNames(ingredient.key, localNamesIn(localNames), now);
      named.add(ingredient);
    }
  });
  const heldAfter = nameableIngredients(store, now);
  return {
    set: namesOf([...named]),
    notSet,
    withoutCatalanName: namesOf(heldAfter.filter(({ catalanName }) => !catalanName)),
    withoutSpanishName: namesOf(heldAfter.filter(({ spanishName }) => !spanishName)),
  };
}
