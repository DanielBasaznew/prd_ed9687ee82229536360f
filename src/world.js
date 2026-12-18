// World gateway client (provided by the harness; product interface vdh.product/1).
// Read lazily so the environment may be set after this module is first imported.
const env = (name) => process.env[name] ?? "";

export class WorldError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function request(path, body) {
  const response = await fetch(env("WORLD_GATEWAY_URL") + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + env("WORLD_GATEWAY_TOKEN") },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({ ok: false, error: { code: "bad_gateway_answer", message: "not JSON" } }));
  return json;
}

/** Lists the tools the product may call. */
export async function listTools() {
  const json = await request("/tools");
  return json.tools ?? [];
}

/**
 * Calls a world tool. facts are required for state-changing tools (the gateway derives the idempotency key).
 * Returns the tool's structured result; throws WorldError on a tool error.
 */
export async function callTool(tool, args = {}, facts = undefined) {
  const json = await request("/call", { tool, args, ...(facts ? { facts } : {}) });
  if (!json.ok) throw new WorldError(json.error?.code ?? "error", json.error?.message ?? "world call failed");
  return json.result;
}
