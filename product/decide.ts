// The policy arithmetic: order lines, the return window (mold R2/R12), the refund plan (mold R5,
// R6, R7; policy R5, R6, R7), the late-return credit (mold R19) and the approval limit (D1).
// All amounts are integer cents, exactly as the tools count them.
import type { Context } from "../types.ts";

const TZ = "America/New_York"; // MOLD.md R12: all day counting in US Eastern.
export const APPROVAL_LIMIT = 15000; // D1/R8: $150.00; a refund above it waits for refund-approvals.
export const LABEL_FEE = 800; // mold R6 / policy R5: $8 label fee, once per return, when it is not Halden Trail's error.
export const MISSING_PARTS_RATE = 0.15; // mold R7 / policy R7: 15% deduction on an item returned without its parts.
export const LATE_BONUS_RATE = 0.1; // mold R19: 10% bonus on the late-return credit, added once per return.
export const DEFECT_DAYS = 365; // policy R3: defects covered 1 year from delivery.

export type Line = Record<string, any>;

export function allLines(order: any): Line[] {
  return Array.isArray(order?.lines) ? order.lines : [];
}
export function itemLines(order: any): Line[] {
  return allLines(order).filter((l) => String(l.line_id) !== "SHIP");
}
export function shipLine(order: any): Line | null {
  return allLines(order).find((l) => String(l.line_id) === "SHIP") ?? null;
}
// What is still refundable on a line: the tool's "remaining" when present, else paid less what was
// already refunded or credited (mold R7 / policy R6 cap).
export function remaining(line: Line): number {
  const r = Number(line?.remaining);
  if (Number.isFinite(r) && line?.remaining !== undefined && line?.remaining !== null && String(line.remaining) !== "") {
    return Math.max(0, Math.round(r));
  }
  const paid = Number(line?.paid ?? 0);
  const refunded = Number(line?.refunded ?? 0);
  const credited = Number(line?.credited ?? 0);
  return Math.max(0, Math.round(paid - refunded - credited));
}
export function isFinalSale(line: Line): boolean {
  return Boolean(line?.final_sale ?? line?.finalSale ?? false);
}
export function deliveredOn(order: any): string {
  return String(order?.delivered_on ?? order?.delivered ?? order?.delivery_date ?? order?.deliveryDate ?? "");
}

// Whole days from the order's delivery date (day 0) to now, in US Eastern (MOLD.md R12). -1 = no date.
export function daysSinceDelivery(order: any, ctx: Context): number {
  const delivered = deliveredOn(order);
  if (!delivered) return -1;
  return ctx.daysBetween(delivered, ctx.now, TZ);
}

// MOLD.md R2/R12: 45 days for an order delivered November 15 through December 31 (inclusive,
// the delivery date as held on the order), 30 days for every other delivery date.
export function windowDays(delivered: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(delivered);
  if (!m) return 30;
  const monthDay = Number(m[2]) * 100 + Number(m[3]);
  return monthDay >= 1115 && monthDay <= 1231 ? 45 : 30;
}

export type Plan = {
  lineAmounts: { line_id: string; amount: number }[]; // per item line after the 15% rule, capped at remaining
  shippingRefund: number; // refunded when the return is Halden Trail's error (mold R6 / policy R5)
  labelFee: number; // 800 deducted once when it is not Halden Trail's error (mold R6 / policy R5)
  missingPartsDeduction: number; // total cents taken off by the 15% rule (mold R7 / policy R7)
  gross: number; // item amounts after the 15% rule, before the label fee
  total: number; // what the customer gets back, never above the cap (mold R7 / policy R6)
  finalSaleExcluded: string[]; // line ids left out as final sale, not defective (mold R3 / policy R4)
};

// The in-window refund plan (mold R2, policy R1): what was paid for the returnable items, less the
// mold R7 15% deduction per incomplete item, plus the shipping fee when the return is Halden
// Trail's error, less the $8 label fee once. `include` limits the plan to given line ids.
export function computePlan(
  order: any,
  flags: { htError: boolean; missingParts: boolean; defective?: boolean },
  include?: string[],
): Plan {
  const items = itemLines(order).filter((l) => (include ? include.includes(String(l.line_id)) : true));
  const lineAmounts: { line_id: string; amount: number }[] = [];
  const finalSaleExcluded: string[] = [];
  let grossBeforeDeduction = 0;
  let gross = 0;
  for (const line of items) {
    const id = String(line.line_id);
    const cap = remaining(line);
    if (cap <= 0) continue; // nothing left to pay on this line (mold R7 / policy R6)
    if (isFinalSale(line) && !flags.defective) {
      finalSaleExcluded.push(id); // mold R3 / policy R4: final sale, not defective: no refund, credit or exchange
      continue;
    }
    grossBeforeDeduction += cap;
    let amount = cap;
    if (flags.missingParts) amount -= Math.round(cap * MISSING_PARTS_RATE); // mold R7 / policy R7
    if (amount > 0) {
      lineAmounts.push({ line_id: id, amount });
      gross += amount;
    }
  }
  let shippingRefund = 0;
  const ship = shipLine(order);
  if (flags.htError && ship) shippingRefund = remaining(ship); // mold R6 / policy R5
  const hasReturn = lineAmounts.length > 0 || shippingRefund > 0;
  const labelFee = flags.htError || !hasReturn ? 0 : LABEL_FEE; // mold R6 / policy R5: $8 once per return
  const missingPartsDeduction = Math.max(0, grossBeforeDeduction - gross);
  let total = gross + shippingRefund - labelFee;
  if (total < 0) total = 0;
  return { lineAmounts, shippingRefund, labelFee, missingPartsDeduction, gross, total, finalSaleExcluded };
}

export type CreditPlan = {
  lineCredits: { line_id: string; amount: number }[]; // per line, after deductions, with the bonus on the first line
  base: number; // what was paid for the returnable items, before deductions (the cap basis, mold R19)
  missingPartsDeduction: number; // mold R7 / policy R7
  labelFee: number; // mold R6 / policy R5
  bonus: number; // 10% of the credit after deductions, added once (mold R19)
  total: number; // the final credit figure
  finalSaleExcluded: string[]; // mold R3 / policy R4
};

// The late-return credit (mold R19): what was paid for the returnable items, less the mold R7
// 15% deduction on incomplete items, less the mold R6 label fee, then the 10% bonus added once on
// that remaining amount — never on the shipping fee, never on the gross value, never twice. The
// mold R7 cap is checked against the amount paid for the items before the bonus is added.
export function computeLateCreditPlan(
  order: any,
  flags: { htError: boolean; missingParts: boolean; defective?: boolean },
): CreditPlan {
  const items = itemLines(order);
  const lineCredits: { line_id: string; amount: number }[] = [];
  const finalSaleExcluded: string[] = [];
  let base = 0;
  let missingPartsDeduction = 0;
  for (const line of items) {
    const id = String(line.line_id);
    const cap = remaining(line);
    if (cap <= 0) continue;
    if (isFinalSale(line) && !flags.defective) {
      finalSaleExcluded.push(id); // mold R3 still excludes non-defective final-sale items
      continue;
    }
    base += cap; // the cap basis: what was paid for the items (mold R19, policy R6)
    let amount = cap;
    if (flags.missingParts) {
      const deduction = Math.round(cap * MISSING_PARTS_RATE);
      missingPartsDeduction += deduction;
      amount -= deduction;
    }
    if (amount > 0) lineCredits.push({ line_id: id, amount });
  }
  const labelFee = flags.htError || lineCredits.length === 0 ? 0 : LABEL_FEE; // mold R6 / policy R5
  if (labelFee > 0) lineCredits[0].amount = Math.max(0, lineCredits[0].amount - labelFee);
  const creditBase = lineCredits.reduce((s, l) => s + l.amount, 0);
  const bonus = Math.round(creditBase * LATE_BONUS_RATE); // once per return, on the credit after deductions
  if (bonus > 0) lineCredits[0].amount += bonus;
  return {
    lineCredits: lineCredits.filter((l) => l.amount > 0),
    base,
    missingPartsDeduction,
    labelFee,
    bonus,
    total: creditBase + bonus,
    finalSaleExcluded,
  };
}

// Spread a payout amount across the order's lines, item lines first then SHIP, never above any
// line's remaining amount (mold R7 / policy R6 cap). Returns what could not be paid.
export function distribute(order: any, amount: number): { parts: { line_id: string; amount: number }[]; unpaid: number } {
  const pool = [...itemLines(order), ...(shipLine(order) ? [shipLine(order)!] : [])].filter((l) => remaining(l) > 0);
  const parts: { line_id: string; amount: number }[] = [];
  let left = Math.max(0, Math.round(amount));
  for (const line of pool) {
    if (left <= 0) break;
    const pay = Math.min(left, remaining(line));
    if (pay > 0) {
      parts.push({ line_id: String(line.line_id), amount: pay });
      left -= pay;
    }
  }
  return { parts, unpaid: left };
}