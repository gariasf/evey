// The assistant's app: MCP in plain JSON on POST /mcp, behind the key and the limits. It keeps no
// session.
import { isDeepStrictEqual } from "node:util";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { usedIngredients } from "./backoffice/kitchen.ts";
import type { Clock } from "./clock.ts";
import { dayOf } from "./days.ts";
import type { Store } from "./store.ts";

export const requestLimits = {
  requestsPerMinuteWithKey: 60,
  requestsPerMinuteWithoutKey: 30,
  requestBytes: 16 * 1024,
};

// The latest first: it answers an initialize that asks for a version not listed here.
const protocolVersions = ["2025-11-25", "2025-06-18"];

const jsonRpcErrors = { methodNotFound: -32601, invalidParams: -32602 };

const tools = [
  {
    name: "what_is_on_hand",
    description:
      "Lists every ingredient the owner's recipes use, by name: the ones on hand in the kitchen, and the ones not on hand.",
    inputSchema: { type: "object", additionalProperties: false },
    annotations: { readOnlyHint: true },
    answer(store: Store, now: Date) {
      // A lapsed session takes out the food it used only once the store is asked for it.
      store.session(now);
      const today = dayOf(now);
      const namesWhere = (onHand: boolean) =>
        usedIngredients(store)
          .filter(({ key }) => store.onHand(key, today) === onHand)
          .map(({ name }) => name);
      return { onHand: namesWhere(true), notOnHand: namesWhere(false) };
    },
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
      return answer({ tools: tools.map(({ answer: _answer, ...listed }) => listed) });
    case "tools/call": {
      const tool = tools.find(({ name }) => name === params?.name);
      context.set("tool", tool?.name ?? "unknown");
      if (tool === undefined) return refuse(jsonRpcErrors.invalidParams, "Unknown tool");
      if (!isDeepStrictEqual(params?.arguments ?? {}, {})) {
        context.set("refused", true);
        const text = `${tool.name} takes no arguments`;
        return answer({ content: [{ type: "text", text }], isError: true });
      }
      const text = JSON.stringify(tool.answer(store, now));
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
