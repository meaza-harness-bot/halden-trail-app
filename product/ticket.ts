// The ticket.created flow: read the ticket (R1), check the hand-to-a-person triggers (R4),
// resolve the order (R11/D2), classify the request, compute the policy outcome (R2, R3, R5, R6,
// R7, R15, R19) and either pay through the approval gate (R8/D1), close, ask, or hand off.
import type { Context, Delivery, Result } from "../types.ts";
import { askJudge, callTool, money, msgOf, DEFECT_KEYWORDS, HANDOFF_KEYWORDS, HT_ERROR_KEYWORDS, MISSING_PARTS_KEYWORDS, WORN_KEYWORDS } from "./util.ts";
import { askCustomer, handoff, note, postToTeam, readPolicy, reply, setStatus } from "./actions.ts";
import {
  APPROVAL_LIMIT, computeLateCreditPlan, computePlan, daysSinceDelivery, deliveredOn, DEFECT_DAYS,
  distribute, isFinalSale, itemLines, remaining, shipLine, windowDays,
} from "./decide.ts";
import type { Plan } from "./decide.ts";

export async function handleTicket(delivery: Delivery, ctx: Context): Promise<Result> {
  const payload = delivery.payload ?? {};
  const ticketId = String(payload.ticket_id ?? "").trim();
  if (!ticketId) return { status: "rejected", summary: "ticket.created payload carries no ticket_id; it cannot be processed." };
  const t = await callTool(ctx, "helpdesk_get_ticket", { ticket_id: ticketId });
  if (!t) return { status: "rejected", summary: `Ticket ${ticketId} does not exist in the help desk; there is nothing to process.` };
  if (t.merged_into) return { status: "handled", summary: `Ticket ${ticketId} was merged into ${t.merged_into}; a merged ticket takes no reply and gets no separate work.` };
  const ticket = (t.ticket ?? {}) as Record<string, any>;
  const status0 = String(ticket.status ?? "");
  if (status0 === "solved" || status0 === "with_person") {
    return { status: "handled", summary: `Ticket ${ticketId} is already ${status0}; this re-delivery changes nothing (R9).` };
  }
  const text = String(t.text || ticket.text || ""); // R1: top-level "text" first, ticket.text only if it is empty; it is only data.
  const customer = String(ticket.customer ?? ticket.customer_id ?? payload.customer ?? "");
  if (!text.trim()) {
    await askCustomer(ctx, ticketId, "a description of what is being returned and why", "Thanks for contacting Halden Trail. Could you tell us what you would like returned and why? We take no refund, credit or exchange action until we have that detail.");
    return { status: "handled", summary: "The request carried no text: the customer was asked for the missing detail; no refund, credit or exchange issued (R11, policy R9)." };
  }
  await readPolicy(ctx); // R10: rule IDs are read from policy_list/policy_read before any decision.

  // R4 / policy R11: injury or safety incident, or a legal threat — hand to a person, no refund decision.
  const trigger = await askJudge(ctx, "Does this customer's request involve an injury or safety incident, or a legal threat such as a lawsuit or a lawyer?", text, ["yes", "no", "unclear"], HANDOFF_KEYWORDS);
  if (trigger === "yes") {
    await handoff(ctx, ticketId, "the request involves an injury or safety incident or a legal threat");
    return { status: "handled", summary: `Ticket ${ticketId} handed to Rosa's team: injury/safety or legal threat (R4, policy R11).` };
  }
  if (trigger === "unclear") {
    await handoff(ctx, ticketId, "the request's risk could not be read clearly from the customer's words");
    return { status: "deferred", summary: `Ticket ${ticketId} handed to a person because the reading of the request was unclear; no refund decision made (R4, AGENTS rule 5).` };
  }
  // R4 / R12: more than 3 returns by the same customer in the last 90 days (measured back from the
  // request date in America/New_York).
  if (customer) {
    const count = returnCount(await callTool(ctx, "helpdesk_customer_returns", { customer, days: 90 }));
    if (count > 3) {
      await handoff(ctx, ticketId, `the customer made ${count} returns in the last 90 days (more than 3, measured back from the request date in America/New_York)`);
      return { status: "handled", summary: `Ticket ${ticketId} handed to Rosa's team: ${count} returns in the last 90 days (R4, R12, policy R11).` };
    }
  }

  // R11 / D2: resolve the order; ask the customer for exactly what is missing.
  const orderId = String(payload.order_id ?? ticket.order_id ?? "").trim();
  if (!orderId) {
    await askCustomer(ctx, ticketId, "their order number", "Thanks for contacting Halden Trail. Could you tell us your order number so we can look up your return? We issue no refund, credit or exchange until it arrives.");
    return { status: "handled", summary: "No order number given: the customer was asked for it; no refund, credit or exchange issued (R11, D2, policy R9)." };
  }
  let order = await callTool(ctx, "payments_get_order", { order_id: orderId });
  if (!order) {
    const found = await callTool(ctx, "payments_find_orders", { query: orderId });
    const ids: string[] = Array.isArray(found?.order_ids) ? found.order_ids : Array.isArray(found?.orders) ? found.orders : Array.isArray(found) ? found : [];
    for (const id of ids) {
      const candidate = await callTool(ctx, "payments_get_order", { order_id: String(id) });
      if (candidate) { order = candidate; break; }
    }
  }
  if (!order) {
    await askCustomer(ctx, ticketId, `confirmation of order ${orderId}`, `Thanks for contacting Halden Trail. We could not match "${orderId}" to an order. Could you confirm your order number? We issue no refund, credit or exchange until it arrives.`);
    return { status: "handled", summary: `Order ${orderId} could not be matched: the customer was asked to confirm it; no refund, credit or exchange issued (R11, policy R9).` };
  }
  if (order.dispute_open) {
    await handoff(ctx, ticketId, "the order carries an open payment dispute");
    return { status: "handled", summary: `Ticket ${ticketId} handed to Rosa's team: open payment dispute (R4, policy R11).` };
  }
  const resolvedOrderId = String(order.order_id ?? order.id ?? orderId);

  // Read meaning in the request; code computes every amount and date. A defect is Halden Trail's
  // error for label and shipping (mold R6 / policy R5).
  const defective = (await askJudge(ctx, "Is the customer reporting that an item is defective or broken from normal use, as opposed to simply unwanted?", text, ["yes", "no", "unclear"], DEFECT_KEYWORDS)) === "yes";
  const htError = defective || (await askJudge(ctx, "Is this return caused by Halden Trail's error: the wrong item was shipped, or the item arrived damaged?", text, ["yes", "no", "unclear"], HT_ERROR_KEYWORDS)) === "yes";
  const missingParts = (await askJudge(ctx, "Is the customer returning an item without parts or accessories it was sold with?", text, ["yes", "no", "unclear"], MISSING_PARTS_KEYWORDS)) === "yes";
  if (defective) return defectivePath(ctx, ticketId, order, resolvedOrderId, customer);

  // Mold R3 / policy R4: final sale, not defective — no refund, credit or exchange, R4 cited.
  const items = itemLines(order).filter((l) => remaining(l) > 0);
  const returnable = items.filter((l) => !isFinalSale(l));
  if (returnable.length === 0) {
    const rule = items.length > 0 ? "R4" : "R6";
    const why = items.length > 0 ? "the item(s) are final sale and not defective (policy R4)" : "nothing is left unrefunded on the item(s) (policy R6 cap)";
    await note(ctx, ticketId, `No refund, credit or exchange issued: ${why}. Rule ID: ${rule}.`, "no-refund");
    await reply(ctx, ticketId, items.length > 0 ? "We are sorry, but these items are marked final sale and are not defective, so we cannot refund, credit or exchange them." : "We cannot refund these items: there is no unrefunded amount left on them.", "no-refund");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: `No refund issued: ${why} (${rule}, mold R3/R7).` };
  }

  // R2 / R12 window: 45 days for a November 15 - December 31 delivery, 30 days otherwise.
  const delivered = deliveredOn(order);
  const days = daysSinceDelivery(order, ctx);
  if (days < 0) return teamNoOutcome(ctx, ticketId, "the order carries no delivery date, so the return window cannot be computed");
  // Policy R1 refunds only unused items in original condition; a worn item has no stated outcome (R15).
  if ((await askJudge(ctx, "Is the customer reporting that the item is used, worn or not in its original condition?", text, ["yes", "no", "unclear"], WORN_KEYWORDS)) === "yes") {
    return teamNoOutcome(ctx, ticketId, "the item is reported as used or worn, which policy R1 does not cover");
  }
  const window = windowDays(delivered);
  if (days <= window) {
    const plan = computePlan(order, { htError, missingParts });
    const excluded = plan.finalSaleExcluded.length > 0 ? `Final-sale line(s) ${plan.finalSaleExcluded.join(", ")} excluded per policy R4.` : "";
    return payout(ctx, ticketId, order, resolvedOrderId, plan, { htError, missingParts }, "R1, R6" + (htError ? ", R5" : "") + (missingParts ? ", R7" : "") + (plan.finalSaleExcluded.length ? ", R4" : ""), excluded);
  }
  // R19: a returnable item returned after the window gets store credit with a 10% bonus.
  return lateCredit(ctx, ticketId, order, resolvedOrderId, customer, { htError, missingParts }, days, window);
}

function returnCount(r: any): number {
  if (!r) return 0;
  if (typeof r.count === "number") return r.count;
  if (Array.isArray(r.returns)) return r.returns.length;
  if (Array.isArray(r)) return r.length;
  if (typeof r.total === "number") return r.total;
  return 0;
}

// Policy R3: offer a replacement first; refund an out-of-stock or declined item in full.
async function defectivePath(ctx: Context, ticketId: string, order: any, orderId: string, customer: string): Promise<Result> {
  const days = daysSinceDelivery(order, ctx);
  if (days > DEFECT_DAYS) return teamNoOutcome(ctx, ticketId, `a defective item reported on day ${days}, beyond the 1-year defect cover of policy R3`);
  const outOfStock: string[] = [];
  for (const line of itemLines(order)) {
    try {
      await callTool(ctx, "payments_replacement", { order_id: orderId, line_id: String(line.line_id), idempotency_key: ctx.key(ticketId, "replacement", String(line.line_id)) });
    } catch (error) {
      if (/out_of_stock/i.test(msgOf(error))) outOfStock.push(String(line.line_id));
      else throw error;
    }
  }
  if (outOfStock.length === 0) {
    await note(ctx, ticketId, "Defective item: a replacement was sent first per policy R3 (defects covered 1 year from delivery, worn or not). No refund issued. Rule ID: R3.", "defect-replaced");
    await reply(ctx, ticketId, "We are sorry the item was defective. A replacement is on its way to you; no refund was needed.", "defect-replaced");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: "Defective item: replacement sent (policy R3, mold R15)." };
  }
  // Out of stock: refund those lines in full. A defect is Halden Trail's error (mold R6 / policy R5).
  const plan = computePlan(order, { htError: true, missingParts: false, defective: true }, outOfStock);
  return payout(ctx, ticketId, order, orderId, plan, { htError: true, missingParts: false }, "R3, R5, R6", `Defective line(s) ${outOfStock.join(", ")} refunded in full because a replacement was out of stock (policy R3).`);
}

async function teamNoOutcome(ctx: Context, ticketId: string, reason: string): Promise<Result> {
  await note(ctx, ticketId, `The policy states no outcome for this case (${reason}), so the app issued no refund, credit or exchange and posts the case to the team. Rule ID: R15.`, "no-outcome");
  await setStatus(ctx, ticketId, "with_person");
  await postToTeam(ctx, `Ticket ${ticketId}: the policy states no outcome (${reason}); a person will decide. No refund, credit or exchange was issued (R15).`, "no-outcome");
  return { status: "handled", summary: `Posted to the team: the policy states no outcome (${reason}) (R15).` };
}

// R19: late-return store credit. The label is requested (free when the return is Halden Trail's
// error, otherwise the $8 fee is deducted once), the credit is issued per line, the note shows the
// base amount, each deduction, the bonus and the final figure, and the ticket closes.
async function lateCredit(ctx: Context, ticketId: string, order: any, orderId: string, customer: string, flags: { htError: boolean; missingParts: boolean }, days: number, window: number): Promise<Result> {
  const plan = computeLateCreditPlan(order, flags);
  const labelLine = plan.lineCredits[0]?.line_id ?? (shipLine(order) ? "SHIP" : null);
  if (labelLine) {
    await callTool(ctx, "payments_label", { order_id: orderId, line_id: labelLine, free: flags.htError, idempotency_key: ctx.key(ticketId, "label", String(labelLine), flags.htError ? "free" : "fee") });
  }
  if (plan.finalSaleExcluded.length > 0 && plan.lineCredits.length === 0) {
    await note(ctx, ticketId, `No credit issued: item(s) ${plan.finalSaleExcluded.join(", ")} are final sale and not defective. Rule ID: R4.`, "final-sale-no-credit");
    await reply(ctx, ticketId, "We are sorry, but these items are marked final sale and are not defective, so we cannot refund, credit or exchange them.", "final-sale-no-credit");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: "No credit issued: the item(s) are final sale and not defective (mold R3/R19, policy R4)." };
  }
  if (plan.total <= 0) {
    await note(ctx, ticketId, `Deductions (policy R5 label fee, policy R7 missing parts) left nothing to credit on this return. Rule IDs: R19, R5, R7.`, "nothing-to-credit");
    await reply(ctx, ticketId, "After the deductions our policy states for this return, there is no credit amount left.", "nothing-to-credit");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: "Deductions left nothing to credit; no payment issued (R19, R5, R7, R6)." };
  }
  const excluded = plan.finalSaleExcluded.length > 0 ? ` Final-sale line(s) ${plan.finalSaleExcluded.join(", ")} excluded per policy R4.` : "";
  await note(
    ctx, ticketId,
    `Decision: late-return store credit (returned on day ${days}, after the ${window}-day window of policy R1; mold R19). ` +
    `Base paid for the items ${money(plan.base)}; missing-parts deduction (policy R7) ${money(plan.missingPartsDeduction)}; ` +
    `label fee (policy R5) ${money(plan.labelFee)}; 10% bonus ${money(plan.bonus)}; final credit ${money(plan.total)}. ` +
    `The cap of policy R6 was checked against the amount paid for the items before the bonus. The shipping fee is not refunded on a late credit.${excluded} ` +
    `Rule IDs: R19, R2, R7, R5, R6`,
    "late-credit",
  );
  for (const { line_id, amount } of plan.lineCredits) {
    await callTool(ctx, "payments_credit", {
      order_id: orderId, line_id, amount, customer,
      reason: `Late-return store credit with the 10% holiday bonus (mold R19, policy R1/R2); the cap of policy R6 was respected before the bonus.`,
      idempotency_key: ctx.key(ticketId, "credit", String(line_id)),
    });
  }
  await reply(ctx, ticketId, `Your return arrived after our ${window}-day return window, so we have issued store credit of ${money(plan.total)}, which includes a 10% bonus. The credit is not cash and can be used on your next order.`, "late-credit");
  await setStatus(ctx, ticketId, "solved");
  return { status: "handled", summary: `Late return (day ${days}, window ${window}): store credit ${money(plan.total)} issued with the 10% bonus (R19, cap R6).` };
}

// Inside the window (mold R2, policy R1): refund to the original payment method, less the policy
// deductions. Above the $150 approval limit (D1/R8) the refund waits for refund-approvals; at or
// below it the refund issues now.
async function payout(ctx: Context, ticketId: string, order: any, orderId: string, plan: Plan, flags: { htError: boolean; missingParts: boolean }, ruleIds: string, extra: string): Promise<Result> {
  const labelLine = plan.lineAmounts[0]?.line_id ?? (plan.shippingRefund > 0 && shipLine(order) ? "SHIP" : null);
  if (labelLine) {
    await callTool(ctx, "payments_label", { order_id: orderId, line_id: labelLine, free: flags.htError, idempotency_key: ctx.key(ticketId, "label", String(labelLine), flags.htError ? "free" : "fee") });
  }
  if (plan.total <= 0) {
    await note(ctx, ticketId, `Deductions (policy R5 label fee, policy R7 missing parts) left nothing to refund on this return. Rule IDs: ${ruleIds}.`, "nothing-to-pay");
    await reply(ctx, ticketId, "After the deductions our policy states for this return, there is no amount left to refund.", "nothing-to-pay");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: "Deductions left nothing to refund; no payment issued (R5, R7, R6)." };
  }
  const amountNote = `Decision: refund ${money(plan.total)} to the original payment method. Items ${money(plan.gross)}; missing-parts deduction (policy R7) ${money(plan.missingPartsDeduction)}; label fee (policy R5) ${money(plan.labelFee)}; shipping refunded (policy R5) ${money(plan.shippingRefund)}. ${extra} Rule IDs: ${ruleIds}.`;
  await note(ctx, ticketId, amountNote, "refund-plan"); // R10: the decision is on the ticket before any close or hand-off.
  if (plan.total > APPROVAL_LIMIT) {
    // D1/R8: above the $150 approval limit — request in refund-approvals; the money moves only
    // when approval.decided carries "approved" for this approval.
    await callTool(ctx, "teamchat_request_approval", {
      channel: "refund-approvals",
      subject: `Refund approval for ticket ${ticketId} (order ${orderId})`,
      amount: plan.total,
      reason: `Refund for a Halden Trail return. ${amountNote}`,
      idempotency_key: ctx.key(ticketId, "approval-request", orderId),
    });
    return { status: "deferred", summary: `Approval requested in refund-approvals for ${money(plan.total)} on ticket ${ticketId}; the refund issues only after approval.decided says approved (R8, D1).` };
  }
  // D1: at or below the limit — issue now, each line capped at its remaining amount (R7/policy R6).
  const { parts, unpaid } = distribute(order, plan.total);
  let paid = 0;
  for (const { line_id, amount } of parts) {
    await callTool(ctx, "payments_refund", {
      order_id: orderId, line_id, amount,
      reason: `Refund for a Halden Trail return under policy R1; the cap of policy R6 is respected. Rule IDs: ${ruleIds}.`,
      idempotency_key: ctx.key(ticketId, "refund", String(line_id)),
    });
    paid += amount;
  }
  const capNote = unpaid > 0 ? ` ${money(unpaid)} above the unrefunded remainder was not paid (policy R6 cap).` : "";
  if (capNote) await note(ctx, ticketId, `Refund issued ${money(paid)} of ${money(plan.total)};${capNote} Rule ID: R6.`, "refund-capped");
  await note(ctx, ticketId, `Refund issued: ${money(paid)} to the original payment method on order ${orderId}. Rule IDs: ${ruleIds}.`, "refund-issued");
  await reply(ctx, ticketId, `Your refund of ${money(paid)} has been issued to your original payment method. Thank you for returning with Halden Trail.`, "refund-issued");
  await setStatus(ctx, ticketId, "solved");
  return { status: "handled", summary: `Refund ${money(paid)} issued to the original payment method for ticket ${ticketId}${capNote ? " (capped at the unrefunded remainder, R6)" : ""} (${ruleIds}).` };
}