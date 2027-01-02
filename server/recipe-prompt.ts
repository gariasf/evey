// What an assistant outside evey is told so that it turns a source into a recipe document, as a prompt
// the owner copies or as rules it asks for. It says them in words; recipe-import.ts checks them.
import { readFileSync } from "node:fs";
import { equipmentKinds, type ShownIngredient, schemaVersion } from "./recipe.ts";
import { heatLevels } from "./recipe-shape.ts";
import type { Store } from "./store.ts";

const recipeSource = readFileSync(new URL("recipe.ts", import.meta.url), "utf8");
const typesStart = recipeSource.indexOf("export type IngredientLine =");
const typesEnd = recipeSource.indexOf("export type Ingredient =");
if (typesStart < 0 || typesEnd < typesStart) {
  throw new Error("recipe.ts no longer holds the document's types where the prompt quotes them");
}
const documentTypes = recipeSource.slice(typesStart, typesEnd).trim();

const { id: _id, ...example } = JSON.parse(
  readFileSync(
    new URL("../fixtures/store/recipes/fixture-ginger-pork-bowl.json", import.meta.url),
    "utf8",
  ),
  (name, value) => (name === "subRecipeId" ? undefined : value),
);

const heatedKinds = Object.keys(equipmentKinds).filter((kind) => equipmentKinds[kind].needsHeat);

// What the assistant is told each kind of ingredient is for.
export const kindMeanings = {
  staple: "what keeps for weeks: oil, spices, sauces, dry, tinned and frozen food, onions, garlic",
  fresh: "what spoils sooner: meat, fish, herbs, most vegetables",
};

type FoodStore = Pick<Store, "excludedFoods" | "ingredients">;

// Leaves out other names, since no page but an ingredient's own shows them.
export const recipePrompt = (
  store: FoodStore,
) => `Turn the recipe I give you into one JSON document. Answer with the JSON document and nothing else. If I haven't given you a recipe, or you can't open its link, say so and stop: never fill in a recipe from memory.

${documentRules(store, ({ key, name }) => `${key}: ${name}`)}

THE RECIPE
`;

export function rulesForAssistant(store: FoodStore & Pick<Store, "shops">): string {
  const shopNames = store.shops().map(({ name }) => name);
  const shopRule =
    shopNames.length > 0
      ? `
- shop, always needed, is one of ${shopNames.join(", ")}: where I would buy it.`
      : "";
  return `Turn each recipe the owner gives you into one JSON document, and send the documents with import_recipes. If you have been given no recipe, or can't open its link, say so and stop: never fill in a recipe from memory. In the rules below, "I" is the owner.

NEW INGREDIENTS
For each ingredient you write a new key for, give an entry in newIngredients when you call import_recipes. An ingredient evey knows stays as it is, and a new one isn't on hand until I say so.
- key is the new key.
- kind is staple for ${kindMeanings.staple}. Once on hand, it stays so until I say it has run out. kind is fresh for ${kindMeanings.fresh}. Once on hand, it stays so until I cook with it or say it has run out.${shopRule}
- catalanName and spanishName are what it is sold as in Catalan and in Spanish, in lower case. They are only shown to me. Leave out one you aren't sure of.

${documentRules(store, ingredientWithOtherNames)}`;
}

function ingredientWithOtherNames({ key, name, otherNames = [] }: ShownIngredient) {
  const others = otherNames.map((other) => `, also called ${other.name}`).join("");
  return `${key}: ${name}${others}`;
}

function documentRules(store: FoodStore, listed: (ingredient: ShownIngredient) => string): string {
  const ingredients = store.ingredients().map(listed);
  const excludedFoods = store.excludedFoods();
  const dietRules =
    excludedFoods.length > 0
      ? `
FOODS I DON'T EAT
${excludedFoods.join(", ")}.
If the recipe uses one, or something made from one, leave it out or swap it. The ingredient lines, their notes and the steps must no longer name it; the adaptation does. This is the one change to the source's part you make without being asked.
`
      : "";
  return `THE SOURCE'S PART ("source")
- Transcribe, don't improve. Keep the source's words, amounts and order. Translate into English if needed.
- reference holds the author or site, and the link I gave you. If I gave no link, ask me for it and stop. Leave link out only when I say there is none, and never make one up. Give series and day only when the source is a numbered series.
- name.romaji is the dish's own name in Latin letters. When it has none, repeat the English name.
- One ingredient line for each ingredient and use. When an ingredient is used in two steps, give it two lines and split the amount as the source does.
- quantity is a number: 0.5, not "1/2". Leave quantity and unit out when the source gives no amount, and put its words in note ("to taste"). For a range, give the lower number and put the range in note.
- unit is g, ml, tbsp, tsp, cup, or the source's own word (2 garlic cloves: clove). Use pc for things counted without such a word (4 eggs).
- Turn ounces, pounds and fluid ounces into g and ml, and keep the source's own amount in note ("1 oz"). Turn Fahrenheit into Celsius and keep the source's figure in brackets.
- Leave fixed out, unless the source says an amount stays the same when the recipe is doubled. A splash or a knob is not fixed.
- optional is true when the source says so, or when the dish is whole without the ingredient, such as a garnish added at the end. Leave it out otherwise. The source's own words for it stay in note.
- Never use subRecipeId.

THE STEPS
- Every id is unique across ingredient lines and steps together: a line "ginger" and a step "ginger" can't both exist.
- The steps form a tree that ends in the finished dish. A step's inputs are the ids of the ingredient lines it uses and of the earlier steps whose result it uses.
- Use every ingredient line exactly once. Use every step's result exactly once, except the last step's.
- Aim for one main action and under 200 characters of text in each step. Split a long step where the source's sentences allow, without rewording or reordering. Never merge two of the source's steps.
- A step that uses no food, such as heating the oven, has no inputs. It names its equipment and feeds the step that needs it. Preparation that uses neither food nor listed equipment, such as lining a tin, goes in notes.
- equipment lists what the step occupies, only from: ${Object.keys(equipmentKinds).join(", ")}. Anything else the dish can't be made without, such as a grater, goes in additions.utensils.
- heat is always needed on a step whose equipment is one of ${heatedKinds.join(", ")}: ${heatLevels.slice(0, -1).join(", ")} or ${heatLevels.at(-1)}, a temperature as "180 °C", or a microwave's power as "600 W". Copy the source's own level when it gives one, in this form, and leave its words in text too; for a range, give the lower one. Otherwise give your estimate, from what the step does and the heat the pan is already at. off is for food left in a pan off the heat.
- Give a timer when the source gives a time. attention is always needed: "hands-on" when the cook stays at it, as in frying, and "walk-away" when they can leave, as in simmering, baking or soaking.
- roundCapacity is for a step that fries in a frying-pan or fryer: how many times the whole recipe's food for that step fits at once, at about 500 g in a frying-pan and 300 g in a fryer. Give a whole number, rounded down, and 1 when even one doesn't fit.
- doneCue holds the source's own words for when a step is done. Take them out of text. Never make one up.
- displayOrder lists every step id once, in the order to show them. A step comes after the steps it uses.
- notes holds the source's own tips.

YOUR PART ("additions")
- These are your estimates and remarks, kept apart from the source's words. Leave out what you can't judge.
- servings is the source's number when it gives one, otherwise your estimate.
- handsOnMinutes is always needed: the minutes the cook is busy, without the walk-away timers.
- batchRating says how well the dish keeps and reheats. keepTime.days is whole days in the fridge, at least 1. Leave it out for less.
- utensils has one item per entry, never two as alternatives ("whisk or fork"), and only what the dish can't be made without.
- When you leave out or swap a food, say in adaptation what changed and which food that avoids.
${dietRules}
INGREDIENTS
For ingredientKey, use one of the keys below when it is the same food. When none is, write a new key in the same style: lower-case words joined by dashes.
${ingredients.join("\n")}

THE FORM
schemaVersion is ${schemaVersion}. Leave out the recipe's own id, unless the recipe I give you is already such a document with an id: then keep it. The document has the type RecipeDocument:

${documentTypes}

AN EXAMPLE
${JSON.stringify(example, null, 2)}`;
}
