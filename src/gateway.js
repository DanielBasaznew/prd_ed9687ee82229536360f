import { callTool, WorldError } from "./world.js";

/** Raised when a service keeps failing or an outcome stays unknown: the delivery answers HTTP 503. */
export class Outage extends Error {}

const TRANSIENT = /timeout|timed_out|unavailable|unknown|gateway|network|internal|server|rate|busy|retry|fetch|econn|5\d\d/i;
export const isTransient = (e) => !(e instanceof WorldError) || TRANSIENT.test(e.code ?? "");

export const retryConfig = { attempts: 3, delayMs: Number(process.env.WORLD_RETRY_DELAY_MS ?? 100) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Calls a world tool with retries (same facts each time). Business errors (WorldError with a
 * non-transient code) are thrown as-is; persistent transient failures become Outage.
 */
export async function worldCall(tool, args, facts) {
  let last;
  for (let i = 1; i <= retryConfig.attempts; i++) {
    try {
      return await callTool(tool, args, facts);
    } catch (e) {
      if (!isTransient(e)) throw e;
      last = e;
      if (i < retryConfig.attempts) await sleep(retryConfig.delayMs * i);
    }
  }
  throw new Outage(`${tool} unavailable after retries (${last?.code ?? "error"})`);
}

/**
 * Ledgered state-changing call: the key derives from the business facts, so a re-delivery under a new
 * request_id returns the stored result and does not repeat the action.
 */
export async function act(store, tool, args, facts, meta = {}) {
  const key = facts.map(String).join("|");
  const prior = store.getLedger(key);
  if (prior !== undefined) return prior;
  const result = await worldCall(tool, args, facts);
  store.putLedger(key, tool, result, meta.week, meta.kind);
  return result;
}
