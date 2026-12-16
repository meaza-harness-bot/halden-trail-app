// Small shared helpers for the Halden Trail product.
import type { Context } from "../types.ts";

// Money is held in US cents by the tools (Factory contract, gap G72). In customer- and
// team-facing text write it the way people write money: main unit, two decimals (AGENTS rule 2).
export function usd(cents: number): string {
  return "$" + (Math.round(cents) / 100).toFixed(2);
}

export function str(v: unknown): string {
  return v == null ? "" : String(v);
}

// A tool answer that means "no such record" is an empty answer, not a failure (AGENTS rule 7).
export function isNotFound(error: unknown): boolean {
  return /not_found|not found|no record|unknown (?:id|ticket|order|approval)/i.test(String((error as Error)?.message ?? error));
}

// The client counts business days in US Eastern time (harness template, gap G73).
export const TZ = "America/New_York";

// Read meaning in untrusted text with the judge only; any failure or answer outside the
// options comes back as "unclear" so callers can take their safe path (AGENTS rule 5).
export async function safeJudge(ctx: Context, question: string, text: string, options: string[]): Promise<string> {
  try {
    const answer = await ctx.judge(question, text, options);
    return options.includes(answer) ? answer : "unclear";
  } catch (error) {
    ctx.log(`judge unavailable (${String((error as Error)?.message ?? error).slice(0, 120)}); treating as unclear`);
    return "unclear";
  }
}

// The refundable amount an order line still supports, in cents (R10): the line's own
// remaining, or paid minus what was already refunded or credited.
export function lineRemaining(line: any): number {
  if (typeof line?.remaining === "number") return line.remaining;
  const paid = Number(line?.paid ?? 0);
  return Math.max(0, paid - Number(line?.refunded ?? 0) - Number(line?.credited ?? 0));
}
