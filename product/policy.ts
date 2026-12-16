// Finding and reading the governing returns policy (R5), and pulling the numbers the
// rules need out of its text: the approval limit (R7) and the return window (R16).
import type { Context } from "../types.ts";
import { str } from "./util.ts";

export type PolicyDoc = { page_id: string; title: string; text: string };

// The pages a policy_list answer can carry, however the world shapes them.
function pagesOf(list: any): any[] {
  if (Array.isArray(list)) return list;
  for (const key of ["pages", "policies", "documents", "items", "results"]) {
    if (Array.isArray(list?.[key])) return list[key];
  }
  return [];
}

// R5: before every outcome the app reads the governing policy. Find the returns/refunds
// page and read it; an empty or unreadable policy means the case goes to a person (D2).
export async function findPolicy(ctx: Context): Promise<PolicyDoc | undefined> {
  const list = await ctx.tool("policy_list");
  for (const page of pagesOf(list)) {
    const id = str(page?.page_id ?? page?.id ?? page?.slug);
    const title = str(page?.title ?? page?.name);
    if (!id || !/return|refund/i.test(`${id} ${title}`)) continue;
    const doc = await ctx.tool("policy_read", { page_id: id });
    const text = typeof doc === "string" ? doc : str(doc?.text ?? doc?.content ?? doc?.body ?? doc?.markdown);
    if (text.trim()) return { page_id: id, title: title || id, text };
  }
  return undefined;
}

// The approval limit in cents, when the policy names one (R7). Money patterns are read as
// dollars ("$100", "100.00") and converted to cents; nothing is invented when the policy
// names no limit.
export function approvalLimitCents(text: string): number | undefined {
  const patterns = [
    /approv[^.$\n]{0,140}\$\s?(\d[\d,]*(?:\.\d{1,2})?)/i,
    /\$\s?(\d[\d,]*(?:\.\d{1,2})?)[^.\n]{0,140}approv/i,
    /(?:above|over|exceeds?|more than|greater than)\s+\$\s?(\d[\d,]*(?:\.\d{1,2})?)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const n = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100);
  }
  return undefined;
}

// The return window in calendar days, when the policy names one (used with ctx.daysBetween,
// never counted by hand; R16).
export function returnWindowDays(text: string): number | undefined {
  const patterns = [
    /return[^.\n]{0,140}?(\d{1,3})\s*(?:calendar\s+|business\s+)?(?:day|days)/i,
    /(\d{1,3})\s*(?:calendar\s+|business\s+)?(?:day|days)[^.\n]{0,80}return/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return undefined;
}

// The exact clause a decision rests on (R5, R6): the paragraph of the policy that speaks
// to the outcome, with its heading when it has one, quoted for the ticket note.
export function clauseExcerpt(text: string, keyword: string): { section: string; wording: string } {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const re = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  let best = paras.find((p) => re.test(p));
  if (!best) best = paras.find((p) => /return|refund/i.test(p));
  if (!best) best = text;
  let section = "";
  const body: string[] = [];
  for (const line of best.split("\n")) {
    const trimmed = line.trim();
    if (/^#{1,6}\s/.test(trimmed) || (/^[A-Z][A-Z0-9 .()/&-]{2,60}$/.test(trimmed) && trimmed === trimmed.toUpperCase())) {
      section = trimmed.replace(/^#+\s*/, "");
    } else if (trimmed) {
      body.push(trimmed);
    }
  }
  return { section: section || "Returns and Refunds", wording: body.join(" ").slice(0, 400) };
}
