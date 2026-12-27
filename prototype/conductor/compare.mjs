// PROTOTYPE harness: cooks the batch sessions of evey's `npm run batch-sessions` with this branch's
// conductor and prints evey's report on them (totals only), for gariasf/evey#300.
// The draw, the real step times and the figures are evey's own code; only the order of steps is ours.
//
//   node prototype/conductor/compare.mjs <evey checkout, npm ci done> <evey store.sqlite> [seed]
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [checkout, storePath, seed = '1'] = process.argv.slice(2);
if (!checkout || !storePath || !existsSync(storePath)) {
  console.error('usage: node compare.mjs <evey checkout> <evey store.sqlite> [seed]');
  process.exit(1);
}
const C = createRequire(import.meta.url)('./conductor.js');
const evey = file => import(pathToFileURL(resolve(checkout, 'server', file)).href);
const { batchSessionsReport } = await evey('batch-sessions.ts');
const { openStore } = await evey('store.ts');

const KIND = { 'frying-pan': 'pan', 'small-pot': 'smallpot', fryer: 'deepfry', 'rice-cooker': 'ricecooker', 'air-fryer': 'airfryer' };
const APPLIANCES = { pan: 1, pot: 1, smallpot: 1, deepfry: 1, ricecooker: 1, oven: 1, microwave: 1, airfryer: 1 };

// evey's recipe document as this conductor reads it. Sessions are at x1, so no step has rounds.
function convert({ id, source, additions }) {
  const byId = new Map(source.steps.map(s => [s.id, s]));
  return { id, handsOnMin: additions.handsOnMinutes, steps: source.displayOrder.map(sid => byId.get(sid)).map(s => ({
    id: s.id, text: s.text,
    inputs: s.inputs.filter(i => byId.has(i)),
    equipment: [...new Set(s.equipment ?? [])].map(k => KIND[k] ?? k),
    timer: s.timer && { min: s.timer.minutes, max: s.timer.upToMinutes ?? s.timer.minutes, attention: s.timer.attention === 'hands-on' ? 'hands' : 'walk' },
  })) };
}

function cook({ dishes, steps }, counts) {
  const session = dishes.map(({ recipe, multiplier }) => ({ recipe: convert(recipe), mult: multiplier, eatNow: false }));
  // A wait begins at the Next, as in evey, and no step was done the day before.
  const P = C.prepare(session, { startMin: 0, dayBefore: Infinity });
  const drawn = new Map(steps.map(s => [dishes.findIndex(d => d.recipe.id === s.recipeId) + ':' + s.step.id, s]));
  const { st } = C.run(P, C.init(P), { ...APPLIANCES, hob: counts.burners }, { durOf: t => drawn.get(t.key).minutes });
  if (st.stuck) throw new Error('the prototype got stuck');
  return new Map([...drawn].map(([key, s]) => [s, { startsAtMinutes: st.start[key], endsAtMinutes: st.end[key] }]));
}

const store = openStore(storePath);
console.log(batchSessionsReport(store, Number(seed), cook));
store.close();
