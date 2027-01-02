// The assistant's app: MCP in plain JSON on POST /mcp, behind the key and the limits. It keeps no
// session.
import { isDeepStrictEqual } from "node:util";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  areLocalNamesToSet,
  areNamesToChange,
  areNamesToLink,
  changeWhatIsOnHand,
  isNameToSeparate,
  linkTwoNames,
  nameableIngredients,
  separateTwoNames,
  setLocalNames,
} from "./assistant-changes.ts";
import {
  areRecipesToImport,
  importRecipes,
  isCookLimit,
  isRecipeToPlan,
  mostRecipesPerImport,
  planByNameOrId,
  whatCanBeCooked,
} from "./assistant-recipes.ts";
import type { Clock } from "./clock.ts";
import { dayOf } from "./days.ts";
import { mostLocalNameCharacters } from "./local-names.ts";
import { kindMeanings, rulesForAssistant } from "./recipe-prompt.ts";
import type { Renderer } from "./renderer.ts";
import { multipliers, type Store } from "./store.ts";

export const requestLimits = {
  requestsPerMinuteWithKey: 60,
  requestsPerMinuteWithoutKey: 30,
  requestBytes: 64 * 1024,
  drawingSeconds: 45,
};

// The latest first: it answers an initialize that asks for a version not listed here.
const protocolVersions = ["2025-11-25", "2025-06-18"];

const jsonRpcErrors = { methodNotFound: -32601, invalidParams: -32602 };

type Tool = {
  name: string;
  description: string;
  inputSchema: object;
  annotations: object;
  takes: string;
  // Undefined when the arguments given are not what the tool takes.
  answer: (
    store: Store,
    now: Date,
    given: unknown,
    renderer: Renderer,
  ) => object | undefined | Promise<object | undefined>;
};

const nameList = (description: string) => ({
  type: "array",
  items: { type: "string" },
  description,
});

const localNameFields = {
  catalanName: {
    type: "string",
    minLength: 1,
    maxLength: mostLocalNameCharacters,
    description:
      "What shops and market stalls call it in Catalan, in lower case. Leave it out if you aren't sure.",
  },
  spanishName: {
    type: "string",
    minLength: 1,
    maxLength: mostLocalNameCharacters,
    description: "The same in Spanish.",
  },
};
const localNamesTaken = `catalanName and spanishName, each of 1 to ${mostLocalNameCharacters} characters and not blank`;

const tools: Tool[] = [
  {
    name: "what_is_on_hand",
    description:
      "Lists every ingredient evey holds, by name, whether or not a recipe uses it: the ones on hand in the kitchen, and the ones not on hand. One with other names is listed once, under the name that stays.",
    inputSchema: { type: "object", additionalProperties: false },
    annotations: { readOnlyHint: true },
    takes: "no arguments",
    answer(store, now, given) {
      if (!isDeepStrictEqual(given, {})) return undefined;
      const ingredients = nameableIngredients(store, now);
      const today = dayOf(now);
      const namesWhere = (onHand: boolean) =>
        ingredients
          .filter(({ key }) => store.onHand(key, today) === onHand)
          .map(({ name }) => name);
      return { onHand: namesWhere(true), notOnHand: namesWhere(false) };
    },
  },
  {
    name: "change_what_is_on_hand",
    description:
      "Puts ingredients on hand and takes others out, at once. Match the owner's words to the names what_is_on_hand lists: a name that is neither one nor another name of one changes nothing, and the others still apply. A food the owner has that isn't listed under any name is added by newIngredients, whether or not a recipe uses it. Amounts are not kept. A staple taken out is flagged out, which puts it on the shopping list. The answer says what changed, what each new ingredient joined as, what was already so, what is always on hand because it is never bought, and which names were not applied and why.",
    inputSchema: {
      type: "object",
      properties: {
        putOnHand: nameList(
          "Ingredients the owner has now, such as food just bought, bought again included.",
        ),
        takeOut: nameList("Ingredients the owner has run out of."),
        newIngredients: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "The food's name in English, in lower case." },
              kind: {
                type: "string",
                enum: ["staple", "fresh"],
                description: `Always needed. staple is for ${kindMeanings.staple}. fresh is for ${kindMeanings.fresh}.`,
              },
              shop: {
                type: "string",
                description:
                  "The name of one of the owner's shops, where they would buy it. Needed when they have any: the answer names them if this is left out.",
              },
              ...localNameFields,
            },
            required: ["name"],
            additionalProperties: false,
          },
          description:
            "Foods the owner has now that evey doesn't hold under any name. Each joins on hand, so it needn't be in putOnHand too. One evey holds is only put on hand: its kind, shop and local names stay.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    takes: `two lists of names, putOnHand and takeOut, and a list, newIngredients, each with a name, a kind (staple or fresh), a shop, and optionally ${localNamesTaken}`,
    answer: (store, now, given) =>
      areNamesToChange(given) ? changeWhatIsOnHand(store, now, given) : undefined,
  },
  {
    name: "link_two_names",
    description:
      "Makes two ingredients evey holds one, at once, because they are the same food under two names. One name stays, with its kind and shop, and is the only one shown. The other is only matched: a recipe that uses it counts as using the one that stays, and so does a name you give. The food is then on hand if either was. Link only names that surely mean the same food, and keep the more usual one. The answer gives the name that stays with its other names, or says why nothing was linked. separate_two_names takes a link back.",
    inputSchema: {
      type: "object",
      properties: {
        nameThatStays: {
          type: "string",
          description: "The ingredient whose name is kept, as what_is_on_hand lists it.",
        },
        otherName: {
          type: "string",
          description:
            "The ingredient that becomes another name of it, as what_is_on_hand lists it.",
        },
      },
      required: ["nameThatStays", "otherName"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    takes: "two names of ingredients, nameThatStays and otherName",
    answer: (store, now, given, renderer) =>
      areNamesToLink(given) ? linkTwoNames(store, now, given, renderer) : undefined,
  },
  {
    name: "separate_two_names",
    description:
      "Takes back a link link_two_names made, at once, for two foods that turn out not to be the same. They are two ingredients again, each with the kind, shop and local names it had, and each recipe misses the one it names. Both are then on hand, or out, as the one was: put right the one that isn't with change_what_is_on_hand. The answer gives both names, or says why nothing changed.",
    inputSchema: {
      type: "object",
      properties: {
        otherName: {
          type: "string",
          description:
            "The name that isn't shown. how_to_write_a_recipe gives each ingredient's other names.",
        },
      },
      required: ["otherName"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    takes: "another name of an ingredient, otherName",
    answer: (store, now, given) =>
      isNameToSeparate(given) ? separateTwoNames(store, now, given) : undefined,
  },
  {
    name: "set_local_names",
    description:
      "Sets the Catalan and Spanish names of ingredients evey holds, at once. The owner sees them with the English name, on the shopping list, in recipes and while cooking, as the words shops and market stalls use. They are only shown: evey matches nothing by them. Name each ingredient as what_is_on_hand lists it. A local name given replaces the one evey has, which the owner may have put right, and one left out stays. An entry evey can't use changes nothing, and the others still apply. The answer says which ingredients were set, which were not and why, and which ones still lack a Catalan or a Spanish name. An empty list only asks for that.",
    inputSchema: {
      type: "object",
      properties: {
        ingredients: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: {
                type: "string",
                description: "The ingredient, as what_is_on_hand lists it.",
              },
              ...localNameFields,
            },
            required: ["name"],
            additionalProperties: false,
          },
          description: "The ingredients to name, each with one local name or both.",
        },
      },
      required: ["ingredients"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    takes: "a list, ingredients, each with a name and a catalanName, a spanishName or both",
    answer: (store, now, given) =>
      areLocalNamesToSet(given) ? setLocalNames(store, now, given) : undefined,
  },
  {
    name: "what_can_be_cooked",
    description:
      "Lists the owner's recipes by what is on hand now, the best choice first in each group: the ones that can be cooked now, the ones that miss one ingredient, and the rest. Each has its time to eating in minutes, the ingredients it misses, any optional ones it would go without, which don't count as missed, and the equipment and utensils it needs that the owner doesn't have.",
    inputSchema: {
      type: "object",
      properties: {
        withinMinutes: {
          type: "integer",
          minimum: 1,
          description: "Leaves out the recipes that take longer than this until they can be eaten.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    takes: "an optional whole number of minutes, withinMinutes, from 1",
    answer: (store, now, given) =>
      isCookLimit(given) ? whatCanBeCooked(store, now, given) : undefined,
  },
  {
    name: "plan_a_recipe",
    description:
      "Adds one of the owner's recipes to the plan, at once, which puts it on the kitchen's screen. A dish already planned is left as it is, multiplier included. The answer says what was planned, or why nothing was. This can't take a dish off the plan: only the owner can.",
    inputSchema: {
      type: "object",
      properties: {
        recipe: {
          type: "string",
          description: "The recipe's name, as what_can_be_cooked gives it, or its id.",
        },
        multiplier: {
          type: "integer",
          minimum: Math.min(...multipliers),
          maximum: Math.max(...multipliers),
          description: "How many times the recipe's amounts to cook. 1 if left out.",
        },
      },
      required: ["recipe"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    takes: "a recipe's name or id as recipe, and an optional whole multiplier from 1 to 6",
    answer: (store, now, given) =>
      isRecipeToPlan(given) ? planByNameOrId(store, now, given) : undefined,
  },
  {
    name: "how_to_write_a_recipe",
    description:
      "Gives the rules for writing a recipe as a document import_recipes takes, with the ingredients evey knows and the foods the owner doesn't eat. Read them before writing one.",
    inputSchema: { type: "object", additionalProperties: false },
    annotations: { readOnlyHint: true },
    takes: "no arguments",
    answer: (store, _now, given) =>
      isDeepStrictEqual(given, {}) ? { rules: rulesForAssistant(store) } : undefined,
  },
  {
    name: "import_recipes",
    description:
      "Adds new recipes to the owner's, at once. Import only the ones the owner asks for, each written by the rules how_to_write_a_recipe gives. The answer has one outcome for each document, in the order sent: imported, with its id and what each new ingredient joined as; alreadyHeld, for a document evey holds; or notImported, with what to fix before sending it again. This can't correct or delete a recipe: only the owner can. A changed document with the id of a recipe evey holds is not imported, and without the id it joins as another recipe, even under the same name.",
    inputSchema: {
      type: "object",
      properties: {
        recipes: {
          type: "array",
          items: { type: "object" },
          minItems: 1,
          maxItems: mostRecipesPerImport,
          description: "The recipe documents, as objects.",
        },
        newIngredients: {
          type: "array",
          items: {
            type: "object",
            properties: {
              key: { type: "string", description: "The ingredientKey the documents use." },
              kind: { type: "string", enum: ["staple", "fresh"] },
              shop: {
                type: "string",
                description:
                  "The name of one of the owner's shops. Needed when the rules name any.",
              },
              ...localNameFields,
            },
            required: ["key", "kind"],
            additionalProperties: false,
          },
          description:
            "Every ingredient in the documents that evey doesn't know. One it knows stays as it is.",
        },
      },
      required: ["recipes"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    takes: `a list of 1 to ${mostRecipesPerImport} recipe documents, recipes, and an optional list, newIngredients, each with a key, a kind (staple or fresh), a shop, and optionally ${localNamesTaken}`,
    answer: (store, now, given, renderer) =>
      areRecipesToImport(given) ? importRecipes(store, now, given, renderer) : undefined,
  },
];

type McpEnv = { Variables: { tool?: string; refused?: boolean } };

type Message = {
  id?: string | number;
  method?: string;
  params?: { protocolVersion?: unknown; name?: unknown; arguments?: unknown };
};

// The body's one JSON-RPC message, or undefined for a body that is anything else.
function messageFrom(body: string): Message | undefined {
  let message: Message;
  try {
    message = JSON.parse(body);
  } catch {
    return undefined;
  }
  const { jsonrpc, id, method, result, error } = Object(message);
  const hasValidId = ["undefined", "string", "number"].includes(typeof id);
  const isResponse = result !== undefined || error !== undefined;
  const isMessage = jsonrpc === "2.0" && hasValidId && (typeof method === "string" || isResponse);
  return isMessage ? message : undefined;
}

// Counts a request, and says whether it fits in the clock's current minute.
function minuteAllowance(requestsPerMinute: number, clock: Clock) {
  let countedMinute = 0;
  let requests = 0;
  return () => {
    const minute = Math.floor(clock().getTime() / 60_000);
    if (minute !== countedMinute) requests = 0;
    countedMinute = minute;
    requests++;
    return requests <= requestsPerMinute;
  };
}

// Draws nothing more once a request has had its time.
function rendererForRequest(renderer: Renderer, clock: Clock): Renderer {
  const deadlineMs = clock().getTime() + requestLimits.drawingSeconds * 1000;
  return {
    ...renderer,
    async render(screen) {
      if (clock().getTime() > deadlineMs) throw new Error("the request has had its time to draw");
      return renderer.render(screen);
    },
  };
}

async function answerRequest(
  context: Context<McpEnv>,
  { id, method, params }: Message,
  store: Store,
  now: Date,
  renderer: Renderer,
) {
  const answer = (result: object) => context.json({ jsonrpc: "2.0", id, result });
  const refuse = (code: number, message: string) => {
    context.set("refused", true);
    return context.json({ jsonrpc: "2.0", id, error: { code, message } });
  };
  switch (method) {
    case "initialize": {
      const protocolVersion =
        protocolVersions.find((version) => version === params?.protocolVersion) ??
        protocolVersions[0];
      return answer({
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "evey", version: "1" },
      });
    }
    case "ping":
      return answer({});
    case "tools/list":
      return answer({
        tools: tools.map(({ takes: _takes, answer: _answer, ...listed }) => listed),
      });
    case "tools/call": {
      const tool = tools.find(({ name }) => name === params?.name);
      context.set("tool", tool?.name ?? "unknown");
      if (tool === undefined) return refuse(jsonRpcErrors.invalidParams, "Unknown tool");
      const answered = await tool.answer(store, now, params?.arguments ?? {}, renderer);
      if (answered === undefined) {
        context.set("refused", true);
        const text = `${tool.name} takes ${tool.takes}`;
        return answer({ content: [{ type: "text", text }], isError: true });
      }
      const text = JSON.stringify(answered);
      return answer({ content: [{ type: "text", text }] });
    }
    default:
      return refuse(jsonRpcErrors.methodNotFound, "Method not found");
  }
}

export function createMcp(store: Store, clock: Clock, renderer: Renderer) {
  const allowedWithKey = minuteAllowance(requestLimits.requestsPerMinuteWithKey, clock);
  const allowedWithoutKey = minuteAllowance(requestLimits.requestsPerMinuteWithoutKey, clock);
  return (
    new Hono<McpEnv>()
      // Hono's own handler would print the error, which may hold what the caller sent.
      .onError((_error, context) => context.body(null, 500))
      .use("/mcp", async (context, next) => {
        await next();
        const { status } = context.res;
        const outcome = status >= 400 || context.get("refused") ? "refused" : "answered";
        const tool = context.get("tool") ?? "none";
        console.log(`mcp ${clock().toISOString()} tool=${tool} ${outcome} status=${status}`);
      })
      .use("/mcp", async (context, next) => {
        const [, key] = context.req.header("Authorization")?.match(/^Bearer +(\S+)$/i) ?? [];
        const hasKey = key !== undefined && store.acceptsAssistantKey(key);
        const allowed = hasKey ? allowedWithKey() : allowedWithoutKey();
        if (!allowed) return context.body(null, 429);
        // MCP refuses an Origin that is not valid, and none is.
        if (context.req.header("Origin") !== undefined) return context.body(null, 403);
        if (!hasKey) return context.body(null, 401, { "WWW-Authenticate": "Bearer" });
        const version = context.req.header("MCP-Protocol-Version");
        if (version !== undefined && !protocolVersions.includes(version)) {
          // With no body, a client that also speaks an earlier MCP revision falls back to initialize.
          return context.body(null, 400);
        }
        await next();
      })
      .post(
        "/mcp",
        bodyLimit({
          maxSize: requestLimits.requestBytes,
          onError: (context) => context.body(null, 413),
        }),
        async (context) => {
          const message = messageFrom(await context.req.text());
          if (message === undefined) return context.body(null, 400);
          const isRequest = message.id !== undefined && message.method !== undefined;
          if (!isRequest) return context.body(null, 202);
          return answerRequest(
            context,
            message,
            store,
            clock(),
            rendererForRequest(renderer, clock),
          );
        },
      )
      .all("/mcp", (context) => context.body(null, 405, { Allow: "POST" }))
  );
}
