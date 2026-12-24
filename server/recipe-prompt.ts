// The prompt the owner gives an assistant outside evey to turn a source into a recipe document.
// It says the rules in words; recipe-import.ts checks them.
import { readFileSync } from "node:fs";
import { equipmentKinds, schemaVersion } from "./recipe.ts";
import type { Store } from "./store.ts";

const recipeSource = readFileSync(new URL("recipe.ts", import.meta.url), "utf8");
const typesStart = recipeSource.indexOf("export type IngredientLine");
const documentTypes = recipeSource
  .slice(typesStart, recipeSource.indexOf("export type Ingredient =", typesStart))
  .trim();

const { id: _id, ...example } = JSON.parse(
  readFileSync(
    new URL("../fixtures/store/recipes/fixture-ginger-pork-bowl.json", import.meta.url),
    "utf8",
  ),
  (name, value) => (name === "subRecipeId" ? undefined : value),
);

export function recipePrompt(store: Pick<Store, "ingredients">): string {
  const ingredients = store.ingredients().map(({ key, name }) => `${key}: ${name}`);
  return `Turn the recipe I give you into one JSON document. Answer with the JSON document and nothing else. If I haven't given you a recipe, or you can't open its link, say so and stop: never fill in a recipe from memory.

THE SOURCE'S PART ("source")
- Transcribe, don't improve. Keep the source's words, amounts, units and order. Translate into English if needed.
- reference: the author or site, and the link I gave you. Give series and day only when the source is a numbered series.
- name.romaji is the dish's own name in Latin letters. When it has none, repeat the English name.
- One ingredient line for each ingredient and use. When an ingredient is used in two steps, give it two lines and split the amount as the source does.
- quantity is a number: 0.5, not "1/2". Leave quantity and unit out when the source gives no amount, and put its words in note ("to taste").
- unit is g, ml, tbsp, tsp, cup, or the source's own word (clove, knob, slice). Use pc for things that are counted. Turn ounces, pounds and Fahrenheit into metric.
- Leave fixed out, unless the source says an amount stays the same when the recipe is doubled. A splash or a knob is not fixed.
- Never use subRecipeId.

THE STEPS
- The steps form a tree that ends in the finished dish. A step's inputs are the ids of the ingredient lines it uses and of the earlier steps whose result it uses.
- Use every ingredient line exactly once. Use every step's result exactly once, except the last step's.
- One main action in each step, and under 200 characters of text. Split a long step where the source's sentences allow, without rewording or reordering.
- A step that uses no food, such as heating the oven, has no inputs. It names its equipment and feeds the step that needs it.
- equipment lists what the step occupies, only from: ${Object.keys(equipmentKinds).join(", ")}. Anything else, such as a grater, goes in additions.utensils.
- Give a timer when the source gives a time. attention is always needed: "hands-on" when the cook stays at it, as in frying, and "walk-away" when they can leave, as in simmering, baking or soaking.
- doneCue holds the source's own words for when a step is done. Take them out of text. Never make one up.
- displayOrder lists every step id once, in the order to show them. A step comes after the steps it uses.
- notes holds the source's own tips.

YOUR PART ("additions")
- These are estimates and remarks that the source doesn't state. Leave out what you can't judge.
- handsOnMinutes is always needed: the minutes the cook is busy, without the walk-away timers.
- batchRating says how well the dish keeps and reheats. keepTime.days is whole days in the fridge.
- roundCapacity, on a frying step, is how many times the recipe fits in one pan at once, at about 500 g of food in a frying pan and 300 g in a fryer.
- When I ask you to change the recipe, say what changed and why in adaptation.

INGREDIENTS
For ingredientKey, use one of the keys below when it is the same food. When none is, write a new key in the same style.
${ingredients.join("\n")}

THE FORM
schemaVersion is ${schemaVersion}. Leave out the recipe's own id. The document has the type RecipeDocument:

${documentTypes}

AN EXAMPLE
${JSON.stringify(example, null, 2)}

THE RECIPE
`;
}
