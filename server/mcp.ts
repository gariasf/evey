// The assistant's app: MCP in plain JSON on POST /mcp, behind the key and the limits. It keeps no
// session.
import { isDeepStrictEqual } from "node:util";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { areNamesToChange, changeWhatIsOnHand, nameableIngredients } from "./assistant-changes.ts";
import {
  isCookLimit,
  isRecipeToPlan,
  planByNameOrId,
  whatCanBeCooked,
} from "./assistant-recipes.ts";
import type { Clock } from "./clock.ts";
import { dayOf } from "./days.ts";
import { multipliers, type Store } from "./store.ts";

export const requestLimits = {
  requestsPerMinuteWithKey: 60,
  requestsPerMinuteWithoutKey: 30,
  requestBytes: 16 * 1024,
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
  answer: (store: Store, now: Date, given: unknown) => object | undefined;
};

const nameList = (description: string) => ({
  type: "array",
  items: { type: "string" },
  description,
});

const tools: Tool[] = [
  {
    name: "what_is_on_hand",
    description:
      "Lists every ingredient the owner's recipes use, by name: the ones on hand in the kitchen, and the ones not on hand.",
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
      "Puts ingredients on hand and takes others out, at once. Match the owner's words to the names what_is_on_hand lists: a name that isn't one changes nothing, and the others still apply. Amounts are not kept. A staple taken out is flagged out, which puts it on the shopping list. The answer says what changed, what was already so, what is always on hand because it is never bought, and which names were not applied and why.",
    inputSchema: {
      type: "object",
      properties: {
        putOnHand: nameList(
          "Ingredients the owner has now, such as food just bought, bought again included.",
        ),
        takeOut: nameList("Ingredients the owner has run out of."),
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    takes: "two lists of names, putOnHand and takeOut",
    answer: (store, now, given) =>
      areNamesToChange(given) ? changeWhatIsOnHand(store, now, given) : undefined,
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

function answerRequest(
  context: Context<McpEnv>,
  { id, method, params }: Message,
  store: Store,
  now: Date,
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
      const answered = tool.answer(store, now, params?.arguments ?? {});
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

export function createMcp(store: Store, clock: Clock) {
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
          return answerRequest(context, message, store, clock());
        },
      )
      .all("/mcp", (context) => context.body(null, 405, { Allow: "POST" }))
  );
}
