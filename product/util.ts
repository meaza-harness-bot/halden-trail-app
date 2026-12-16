// Small shared helpers: world-call unwrapping, money text, and the judge wrapper.
import type { Context } from "../types.ts";

export function msgOf(error: unknown): string {
  return String((error as Error)?.message ?? error);
}

// The world can answer either as an envelope ({ok, data:{response, ...}}) or with the inner
// response directly (structuredContent). Dig out the inner answer.
export function unwrap(resp: any): any {
  if (resp && typeof resp === "object" && !Array.isArray(resp)) {
    const r = resp as Record<string, any>;
    if (r.data && typeof r.data === "object" && "response" in r.data) return r.data.response;
    if ("response" in r) return r.response;
    if (r.ok === false && r.error) throw new Error(String(r.error));
  }
  return resp;
}

// Call a world tool. A "not_found" (unknown id, search with no match) is not a failure: it means
// there is no such record, so answer null and go on (AGENTS.md rule 7). Anything else is thrown;
// a temporary error must never be caught (it goes up and the harness retries the delivery).
export async function callTool(ctx: Context, name: string, args: Record<string, unknown> = {}): Promise<any> {
  let resp: any;
  try {
    resp = await ctx.tool(name, args);
  } catch (error) {
    if (/not_found/i.test(msgOf(error))) return null;
    throw error;
  }
  if (resp && typeof resp === "object") {
    const r = resp as Record<string, any>;
    const status = String(r.status ?? r.data?.status ?? "");
    if (status === "not_found" || (r.ok === false && /not_found/i.test(String(r.error ?? "")))) return null;
    if (r.ok === false || r.error) throw new Error(`${name}: ${String(r.error ?? r.message ?? "tool error")}`);
  }
  return unwrap(resp);
}

// Money for people to read: cents in, "$50.00" out (AGENTS.md rule 2). Never write raw cents.
export function money(cents: number): string {
  const rounded = Math.round(cents);
  const sign = rounded < 0 ? "-" : "";
  const abs = Math.abs(rounded);
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

// Keyword fallbacks for when no judgement service is configured (ctx.judge then throws).
// They only read for meaning; every amount and date is computed in code.
export const HANDOFF_KEYWORDS = /injur|hurt|harm|safety|accident|hospital|emergency|doctor|lawyer|legal|sue|suing|attorney|litigation|lawsuit|dispute/i;
export const DEFECT_KEYWORDS = /defect|defective|broken|doesn'?t work|does not work|not working|malfunction|faulty|stopped working|dead on arrival|crack(ed)?\b/i;
export const HT_ERROR_KEYWORDS = /wrong item|wrong product|wrong size|wrong colour|wrong color|not what (i|we) ordered|damaged on arrival|arrived damaged|arrived broken|damaged in (shipping|transit)|shipped (the )?wrong/i;
export const MISSING_PARTS_KEYWORDS = /missing part|without (its )?parts|no parts|missing pieces|missing piece|incomplete|missing (accessor|cable|battery|charger|attachment|component)/i;
export const WORN_KEYWORDS = /\bworn\b|\bused\b|\bwore\b|not in (its )?original condition|opened and used/i;

// Read meaning in the customer's text. The customer's words go only into `text`, never into
// `question` (AGENTS.md rule 5). Returns one of the options, or "unclear" when the judge is
// unavailable or answers outside the list.
export async function askJudge(
  ctx: Context,
  question: string,
  text: string,
  options: string[],
  fallback: RegExp,
): Promise<string> {
  try {
    const answer = await ctx.judge(question, text, options);
    return options.includes(answer) ? answer : "unclear";
  } catch {
    return fallback.test(text) ? "yes" : "no";
  }
}
