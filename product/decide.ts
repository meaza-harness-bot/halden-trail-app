// The policy arithmetic: order lines, the return window, the refund plan (MOLD.md R2, R3, R5, R6, R7;
// policy rules R1-R7). All amounts are integer cents, exactly as the tools count them.
import type { Context } from "../types.ts";

const TZ = "America/New_York"; // MOLD.md R12: all day counting in US Eastern.
export const WINDOW_DAYS = 30; // policy R1: day 30 inside, day 31 outside (delivery day is day 0).
export const LATE_DAYS = 60; // policy R2: days 31-60 late, after day 60 no return.
export const DEFECT_DAYS = 365; // policy R3: defects covered 1 year from delivery.
export const LABEL_FEE = 800; // policy R5: $8 label fee, once per return, when it is not Halden Trail's error.
export const MISSING_PARTS_RATE = 0.15; // policy R7: 15% deduction on an item returned without its parts.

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
// already refunded or credited (policy R6 cap).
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

// Whole days from the order's delivery date (day 0) to now, in US Eastern (MOLD.md R12).
export function daysSinceDelivery(order: any, ctx: Context): number {
  const delivered = order?.delivered_on ?? order?.delivered ?? order?.delivery_date ?? order?.deliveryDate;
  if (!delivered) return -1; // the order carries no delivery date
  return ctx.daysBetween(String(delivered), ctx.now, TZ);
}

export type Plan = {
  lineAmounts: { line_id: string; amount: number }[]; // per item line, after deductions, capped at remaining
  shippingRefund: number; // refunded when the return is Halden Trail's error (policy R5)
  labelFee: number; // 800 cents deducted once when it is not Halden Trail's error (policy R5)
  missingPartsDeduction: number; // total cents taken off by the 15% rule (policy R7)
  gross: number; // item amounts before the label fee
  total: number; // what the customer gets back, never above the cap (policy R6)
  finalSaleExcluded: string[]; // line ids left out as final sale, not defective (policy R4)
};

// Build the refund plan for the returned items. `include` limits the plan to given line ids
// (used for the out-of-stock defective lines); otherwise every returnable item line is included.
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
    if (cap <= 0) continue; // nothing left to pay on this line (R6)
    if (isFinalSale(line) && !flags.defective) {
      finalSaleExcluded.push(id); // policy R4: final sale, not defective: no refund, credit or exchange
      continue;
    }
    grossBeforeDeduction += cap;
    let amount = cap;
    if (flags.missingParts) amount -= Math.round(cap * MISSING_PARTS_RATE); // policy R7
    if (amount > 0) {
      lineAmounts.push({ line_id: id, amount });
      gross += amount;
    }
  }
  let shippingRefund = 0;
  const ship = shipLine(order);
  if (flags.htError && ship) shippingRefund = remaining(ship); // policy R5: the original shipping fee is refunded
  const hasReturn = lineAmounts.length > 0 || shippingRefund > 0;
  const labelFee = flags.htError || !hasReturn ? 0 : LABEL_FEE; // $8 once per return
  const missingPartsDeduction = Math.max(0, grossBeforeDeduction - gross);
  let total = gross + shippingRefund - labelFee;
  if (total < 0) total = 0; // the cap and deductions floor at zero
  return { lineAmounts, shippingRefund, labelFee, missingPartsDeduction, gross, total, finalSaleExcluded };
}
