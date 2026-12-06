import { systemClock } from "./clock.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const [recipeId] = process.argv.slice(2);
const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
if (recipeId === undefined) {
  const recipes = store
    .recipes()
    .sort((first, second) => first.source.name.english.localeCompare(second.source.name.english));
  for (const { id, source } of recipes) {
    console.log(`${id}  ${source.name.romaji} (${source.name.english})`);
  }
} else if (store.setPlan(recipeId)) {
  store.logInput("plan set", systemClock());
  console.log(`Planned ${recipeId} at ×1`);
} else {
  console.error(`No recipe ${recipeId}; npm run plan lists them`);
  process.exitCode = 1;
}
store.close();
