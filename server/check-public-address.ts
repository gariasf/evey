// Checks from outside that the public address serves the assistant's tools and nothing else.
import { requestLimits } from "./mcp.ts";

// Kept apart from the list in mcp.ts, so that a new tool fails the check until it is named here.
const servedTools = [
  "what_is_on_hand",
  "change_what_is_on_hand",
  "link_two_names",
  "separate_two_names",
  "set_local_names",
  "what_can_be_cooked",
  "plan_a_recipe",
  "how_to_write_a_recipe",
  "import_recipes",
];

// Each is read with GET, which changes nothing should the address turn out to serve them.
const homePaths = [
  "/",
  "/worker.js",
  "/icon.png",
  "/week",
  "/shopping",
  "/kitchen",
  "/kitchen/add",
  "/kitchen/ingredients/any",
  "/recipes",
  "/recipes/add",
  "/recipes/delete",
  "/recipes/any",
  "/recipes/any/additions",
  "/terminal",
  "/terminal/glyph-strip/any",
  "/terminal/firmware/any",
];

// What the assistant's client calls itself. Cloudflare may refuse it by name on any path but /mcp.
const assistantUserAgent = "Python-urllib/3.12";

const requestTimeoutMs = 20_000;

type Check = { name: string; expected: string; ask: () => Promise<string> };

function checksOf(address: string, assistantKey: string, replacedKey: string): Check[] {
  const send = (path: string, { key, ...init }: RequestInit & { key?: string }) =>
    fetch(new URL(path, address), {
      ...init,
      headers: {
        ...(path === "/mcp" && { "User-Agent": assistantUserAgent }),
        ...(key && { Authorization: `Bearer ${key}` }),
      },
      redirect: "manual",
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  const toolList = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const askForTools = (key?: string, body = toolList) =>
    send("/mcp", { method: "POST", key, body });
  const statusOf = async (response: Promise<Response>) => String((await response).status);

  return [
    { name: "no key", expected: "401", ask: () => statusOf(askForTools()) },
    { name: "a wrong key", expected: "401", ask: () => statusOf(askForTools("wrong")) },
    { name: "a replaced key", expected: "401", ask: () => statusOf(askForTools(replacedKey)) },
    {
      name: "the tool list",
      expected: servedTools.join(" "),
      ask: async () => {
        const response = await askForTools(assistantKey);
        if (response.status !== 200) return String(response.status);
        const { result } = await response.json();
        return result.tools.map((tool: { name: string }) => tool.name).join(" ");
      },
    },
    {
      name: "an oversized request",
      expected: "413",
      ask: () =>
        statusOf(askForTools(assistantKey, toolList.padEnd(requestLimits.requestBytes + 1))),
    },
    {
      name: "the backoffice's and the terminal's paths",
      expected: "404",
      ask: async () => {
        const answers = await Promise.all(
          homePaths.map(async (path) => ({
            path,
            status: await statusOf(send(path, { key: assistantKey })),
          })),
        );
        const served = answers.filter(({ status }) => status !== "404");
        return served.map(({ path, status }) => `${path} ${status}`).join(" ") || "404";
      },
    },
    {
      // Last, since it uses up the minute's allowance without a key.
      name: "too many requests",
      expected: "429",
      ask: async () => {
        // Enough to pass the allowance in one of two minutes when they fall across a minute's edge.
        const count = 2 * requestLimits.requestsPerMinuteWithoutKey + 1;
        const statuses = await Promise.all(
          Array.from({ length: count }, () => statusOf(askForTools())),
        );
        return statuses.includes("429") ? "429" : [...new Set(statuses)].join(" ");
      },
    },
  ];
}

// An error's message can hold the address or a key, so only its code or name is told.
function failureOf(error: unknown) {
  const { name, cause } = error as Error & { cause?: { code?: string } };
  return `no answer (${cause?.code ?? name})`;
}

// Anything but https would send the keys in the clear.
function isSafeAddress(address: string) {
  const { protocol, hostname } = URL.parse(address) ?? {};
  return protocol === "https:" || (protocol === "http:" && hostname === "127.0.0.1");
}

const {
  EVEY_PUBLIC_ADDRESS: address,
  EVEY_ASSISTANT_KEY: assistantKey,
  EVEY_REPLACED_KEY: replacedKey,
} = process.env;
if (!address || !isSafeAddress(address) || !assistantKey || !replacedKey) {
  console.error(
    "Set EVEY_PUBLIC_ADDRESS to the address with its https://, EVEY_ASSISTANT_KEY and EVEY_REPLACED_KEY",
  );
  process.exitCode = 1;
} else if (assistantKey.length !== replacedKey.length) {
  console.error("The two keys differ in length: one of them was not pasted whole");
  process.exitCode = 1;
} else {
  for (const { name, expected, ask } of checksOf(address, assistantKey, replacedKey)) {
    const answer = await ask().catch(failureOf);
    if (answer === expected) {
      console.log(`pass  ${name}: ${answer}`);
    } else {
      console.log(`FAIL  ${name}: ${answer}, not ${expected}`);
      process.exitCode = 1;
    }
  }
}
