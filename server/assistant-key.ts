import { openLiveOrFixtureStore } from "./store.ts";

const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
console.log(store.makeAssistantKey());
store.close();
