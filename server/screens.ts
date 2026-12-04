import { html } from "hono/html";
import type { Ingredient, IngredientLine, RecipeDocument } from "./recipe.ts";

const smallestIngredientFontPx = 18;

export const emptySessionStart = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 800px; height: 480px; overflow: hidden; background: #fff; color: #000; font-family: "DejaVu Sans"; }
body { padding: 48px 40px; }
h1 { font-size: 39px; line-height: 1.15; }
p { font-size: 24px; line-height: 1.3; margin-top: 24px; }
p + p { margin-top: 12px; }
</style>
</head>
<body>
<h1>No plan yet</h1>
<p>Pick a recipe on the server:</p>
<p><b>npm run plan</b> lists the recipes</p>
<p><b>npm run plan -- &lt;recipe id&gt;</b> plans one</p>
</body>
</html>
`;

function quantityLabel(line: IngredientLine, ingredient: Ingredient | undefined) {
  if (line.quantity === undefined) return "";
  const unit = ingredient?.units?.[line.unit ?? ""]?.label ?? line.unit;
  return unit && unit !== "pc" ? `${line.quantity} ${unit}` : `${line.quantity}`;
}

export async function sessionStart(
  recipe: RecipeDocument,
  ingredientByKey: (key: string) => Ingredient | undefined,
): Promise<string> {
  const { name, reference, ingredients } = recipe.source;
  const { adaptation, utensils = [] } = recipe.additions;
  const listItems = ingredients.map((line) => {
    const ingredient = ingredientByKey(line.ingredientKey);
    return html`<li><b>${quantityLabel(line, ingredient)}</b> ${ingredient?.name ?? line.ingredientKey}</li>`;
  });
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 800px; height: 480px; overflow: hidden; background: #fff; color: #000; font-family: "DejaVu Sans"; }
body { display: flex; flex-direction: column; }
.dish { padding: 20px 24px 14px; border-bottom: 2px solid #000; }
h1 { font-size: 39px; line-height: 1.15; }
.english { font-size: 24px; line-height: 1.3; }
.credit, .adapted { font-size: 18px; line-height: 1.3; margin-top: 8px; }
.adapted b { background: #000; color: #fff; padding: 0 6px; margin-right: 4px; }
.ingredients { flex: 1; min-height: 0; overflow: hidden; padding: 14px 24px; font-size: 22px; line-height: 1.3; }
ul { list-style: none; columns: 3; column-gap: 24px; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.foot { min-height: 48px; display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 10px 24px; border-top: 2px solid #000; font-size: 20px; line-height: 1.3; }
.foot b { white-space: nowrap; }
</style>
</head>
<body>
<div class="dish">
<h1>${name.romaji}</h1>
<div class="english">${name.english}</div>
<div class="credit">${reference.author} · ${reference.series}, day ${reference.day}</div>
${adaptation && html`<div class="adapted"><b>Adapted</b>${adaptation}</div>`}
</div>
<div class="ingredients"><ul>${listItems}</ul></div>
<div class="foot"><span>${utensils.length > 0 && `Get out: ${utensils.join(" · ")}`}</span><b>Next: start</b></div>
<script>
{ // the renderer reuses one page, so a top-level const would already be declared on the next frame
  const list = document.querySelector(".ingredients");
  for (let sizePx = parseFloat(getComputedStyle(list).fontSize); list.scrollHeight > list.clientHeight && sizePx > ${smallestIngredientFontPx}; sizePx--) {
    list.style.fontSize = (sizePx - 1) + "px";
  }
}
</script>
</body>
</html>
`,
  );
}
