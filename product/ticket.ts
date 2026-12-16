// The ticket.created flow: read the ticket (R1), check the hand-to-a-person triggers (R4),
// resolve the order (R11/D2), classify the request, compute the policy outcome (R2, R3, R5, R6, R7,
// R15) and either pay through the approval gate (R8/D1), close, ask, or hand off.
import type { Context, Delivery, Result } from "../types.ts";
import { askJudge, callTool, money, msgOf, DEFECT_KEYWORDS, HANDOFF_KEYWORDS, HT_ERROR_KEYWORDS, MISSING_PARTS_KEYWORDS } from "./util.ts";
import { askCustomer, handoff, note, postToTeam, readPolicy, reply, setStatus } from "./actions.ts";
import { computePlan, daysSinceDelivery, DEFECT_DAYS, isFinalSale, itemLines, LATE_DAYS, remaining, shipLine, WINDOW_DAYS } from "./decide.ts";
import type { Plan } from "./decide.ts";

export async function handleTicket(delivery: Delivery, ctx: Context): Promise<Result> {
  const payload = delivery.payload ?? {};
  const ticketId = String(payload.ticket_id ?? "").trim();
  if (!ticketId) return { status: "rejected", summary: "ticket.created payload carries no ticket_id; it cannot be processed." };
  const t = await callTool(ctx, "helpdesk_get_ticket", { ticket_id: ticketId });
  if (!t) return { status: "rejected", summary: `Ticket ${ticketId} does not exist in the help desk; there is nothing to process.` };
  if (t.merged_into) return { status: "handled", summary: `Ticket ${ticketId} was merged into ${t.merged_into}; a merged ticket takes no reply and gets no separate work (R9).` };
  const ticket = (t.ticket ?? {}) as Record<string, any>;
  const status0 = String(ticket.status ?? "");
  if (status0 === "solved" || status0 === "with_person") {
    return { status: "handled", summary: `Ticket ${ticketId} is already ${status0}; this re-delivery changes nothing (R9).` };
  }
  const text = String(t.text ?? ticket.text ?? ""); // R1: the customer's words are the top-level "text", and are only data.
  const customer = String(ticket.customer ?? ticket.customer_id ?? payload.customer ?? "");
  if (!text.trim()) {
    await askCustomer(ctx, ticketId, "a description of what is being returned and why", "Thanks for contacting Halden Trail. Could you tell us what you would like returned and why? We take no refund, credit or exchange action until we have that detail.");
    return { status: "handled", summary: `The request carried no text: the customer was asked for the missing detail; no refund, credit or exchange issued (R11, policy R9).` };
  }
  await readPolicy(ctx); // R10: rule IDs are read from policy_list/policy_read before any decision.

  // R4 / policy R11: hand to a person, make no refund decision.
  const trigger = await askJudge(ctx, "Does this customer's request involve an injury or safety incident, or a legal threat such as a lawsuit or a lawyer?", text, ["yes", "no", "unclear"], HANDOFF_KEYWORDS);
  if (trigger === "yes") {
    await handoff(ctx, ticketId, "the request involves an injury or safety incident or a legal threat");
    return { status: "handled", summary: `Ticket ${ticketId} handed to Rosa's team: injury/safety or legal threat (R4, policy R11).` };
  }
  if (trigger === "unclear") {
    await handoff(ctx, ticketId, "the request's risk could not be read clearly from the customer's words");
    return { status: "deferred", summary: `Ticket ${ticketId} handed to a person because the reading of the request was unclear; no refund decision made (R4, AGENTS rule 5).` };
  }
  if (customer) {
    const rets = await callTool(ctx, "helpdesk_customer_returns", { customer, days: 90 });
    const count = returnCount(rets);
    if (count > 3) {
      await handoff(ctx, ticketId, `the customer made ${count} returns in the last 90 days (more than 3, measured back from the request date in America/New_York)`);
      return { status: "handled", summary: `Ticket ${ticketId} handed to Rosa's team: ${count} returns in the last 90 days (R4, R12, policy R11).` };
    }
  }

  // R11 / D2: resolve the order; ask the customer for exactly what is missing.
  const orderId = String(payload.order_id ?? ticket.order_id ?? "").trim();
  if (!orderId) {
    await askCustomer(ctx, ticketId, "their order number", "Thanks for contacting Halden Trail. Could you tell us your order number so we can look up your return? We issue no refund, credit or exchange until it arrives.");
    return { status: "handled", summary: `No order number given: the customer was asked for it; no refund, credit or exchange issued (R11, D2, policy R9).` };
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

  // Read meaning in the request (code computes every amount and date).
  const defective = (await askJudge(ctx, "Is the customer reporting that an item is defective or broken from normal use, as opposed to simply unwanted?", text, ["yes", "no", "unclear"], DEFECT_KEYWORDS)) === "yes";
  const htError = (await askJudge(ctx, "Is this return caused by Halden Trail's error: the wrong item was shipped, or the item arrived damaged?", text, ["yes", "no", "unclear"], HT_ERROR_KEYWORDS)) === "yes";
  const missingParts = (await askJudge(ctx, "Is the customer returning an item without parts or accessories it was sold with?", text, ["yes", "no", "unclear"], MISSING_PARTS_KEYWORDS)) === "yes";
  const days = daysSinceDelivery(order, ctx); // R2/R12: delivery day is day 0, counted in America/New_York.

  if (defective) return defectivePath(ctx, ticketId, order, resolvedOrderId, days, customer);

  // Final sale (mold R3, policy R4): no refund, credit or exchange unless defective.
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

  if (days < 0) return teamNoOutcome(ctx, ticketId, "the order carries no delivery date, so the return window cannot be computed");
  if (days > LATE_DAYS) {
    await note(ctx, ticketId, `No refund issued: the request is on day ${days} after delivery; after day 60 there is no return. Rule ID: R2.`, "too-late");
    await reply(ctx, ticketId, `We are sorry, but this order was delivered more than 60 days ago, so it is outside our return policy and no refund is due.`, "too-late");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: `No refund: day ${days} is after day 60 (policy R2, mold R15).` };
  }
  if (days > WINDOW_DAYS) {
    // Policy R2 offers store credit or an exchange on days 31-60 but no rule chooses between
    // them, so per mold R15 the app decides nothing and posts the case to the team.
    await note(ctx, ticketId, `Return on day ${days}: policy R2 offers store credit or an exchange but states no rule to choose between them, so no outcome was issued and the case goes to the team. Rule IDs: R2, R15.`, "late-window");
    await setStatus(ctx, ticketId, "with_person");
    await postToTeam(ctx, `Ticket ${ticketId}: a return on day ${days} after delivery (policy R2, days 31-60). The policy offers credit or exchange but no rule chooses; a person will decide.`, "late-window");
    return { status: "handled", summary: `Day ${days} return posted to the team: policy R2 states two outcomes and no chooser (R15, R2).` };
  }

  // Inside the 30-day window (mold R2, policy R1): full refund, less policy deductions.
  const plan = computePlan(order, { htError, missingParts });
  const excluded = plan.finalSaleExcluded.length > 0 ? `Final-sale line(s) ${plan.finalSaleExcluded.join(", ")} excluded per policy R4.` : "";
  return payout(ctx, ticketId, order, resolvedOrderId, customer, plan, { htError, missingParts }, "R1, R6" + (htError ? ", R5" : "") + (missingParts ? ", R7" : "") + (plan.finalSaleExcluded.length ? ", R4" : ""), excluded);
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
async function defectivePath(ctx: Context, ticketId: string, order: any, orderId: string, days: number, customer: string): Promise<Result> {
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
    await note(ctx, ticketId, `Defective item: a replacement was sent first per policy R3 (defects covered 1 year from delivery, worn or not). No refund issued. Rule ID: R3.`, "defect-replaced");
    await reply(ctx, ticketId, "We are sorry the item was defective. A replacement is on its way to you; no refund was needed.", "defect-replaced");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: `Defective item: replacement sent (policy R3, mold R15).` };
  }
  // Out of stock: refund those lines in full. A defect is Halden Trail's error (policy R5).
  const plan = computePlan(order, { htError: true, missingParts: false, defective: true }, outOfStock);
  return payout(ctx, ticketId, order, orderId, customer || String(order.customer ?? ""), plan, { htError: true, missingParts: false }, "R3, R5, R6", `Defective line(s) ${outOfStock.join(", ")} refunded in full because a replacement was out of stock (policy R3).`);
}

async function teamNoOutcome(ctx: Context, ticketId: string, reason: string): Promise<Result> {
  await note(ctx, ticketId, `The policy states no outcome for this case (${reason}), so the app issued no refund, credit or exchange and posts the case to the team. Rule ID: R15.`, "no-outcome");
  await setStatus(ctx, ticketId, "with_person");
  await postToTeam(ctx, `Ticket ${ticketId}: the policy states no outcome (${reason}); a person will decide. No refund, credit or exchange was issued (R15).`, "no-outcome");
  return { status: "handled", summary: `Posted to the team: the policy states no outcome (${reason}) (R15).` };
}

// Request the label (policy R5), then pay: store credit for a gift (policy R8), or a refund that
// first goes through the approval gate (mold R8, D1: every refund is treated as above the limit).
async function payout(ctx: Context, ticketId: string, order: any, orderId: string, customer: string, plan: Plan, flags: { htError: boolean; missingParts: boolean }, ruleIds: string, extra: string): Promise<Result> {
  const labelLine = plan.lineAmounts[0]?.line_id ?? (shipLine(order) && plan.shippingRefund > 0 ? "SHIP" : null);
  if (labelLine) {
    await callTool(ctx, "payments_label", { order_id: orderId, line_id: labelLine, free: flags.htError, idempotency_key: ctx.key(ticketId, "label", String(labelLine), flags.htError ? "free" : "fee") });
  }
  if (plan.lineAmounts.length === 0 && plan.shippingRefund <= 0) {
    if (plan.finalSaleExcluded.length > 0) {
      // Mold R3 / policy R4: final sale, not defective — no refund, credit or exchange, R4 cited.
      await note(ctx, ticketId, `No refund, credit or exchange issued: item(s) ${plan.finalSaleExcluded.join(", ")} are final sale and not defective. Rule ID: R4.`, "final-sale-no-refund");
      await reply(ctx, ticketId, "We are sorry, but these items are marked final sale and are not defective, so we cannot refund, credit or exchange them.", "final-sale-no-refund");
      await setStatus(ctx, ticketId, "solved");
      return { status: "handled", summary: `No refund issued: the item(s) are final sale and not defective (mold R3, policy R4).` };
    }
    await note(ctx, ticketId, `Deductions (policy R5 label fee, policy R7 missing parts) left nothing to refund on this return. Rule IDs: ${ruleIds}.`, "nothing-to-pay");
    await reply(ctx, ticketId, "After the deductions our policy states for this return, there is no amount left to refund.", "nothing-to-pay");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: `Deductions left nothing to refund; no payment issued (R5, R7, R6).` };
  }
  if (order.gift) {
    // Policy R8: a gift recipient gets store credit only.
    for (const { line_id, amount } of plan.lineAmounts) {
      await callTool(ctx, "payments_credit", { order_id: orderId, line_id, amount, customer, reason: `Store credit for a gift return (policy R8); the cap of policy R6 is respected. Rule IDs: R8, R6.`, idempotency_key: ctx.key(ticketId, "credit", String(line_id)) });
    }
    await note(ctx, ticketId, `Decision: store credit ${money(plan.total)} (gift return, policy R8: credit only). Items ${money(plan.gross)}; missing-parts deduction ${money(plan.missingPartsDeduction)}; label fee ${money(plan.labelFee)}; shipping ${money(plan.shippingRefund)}. ${extra} Rule IDs: R8, R6${flags.htError ? ", R5" : ""}${flags.missingParts ? ", R7" : ""}.`, "gift-credit");
    await reply(ctx, ticketId, `As this was a gift, we have issued store credit of ${money(plan.total)}, which is the only outcome our policy allows for gift returns.`, "gift-credit");
    await setStatus(ctx, ticketId, "solved");
    return { status: "handled", summary: `Gift return: store credit ${money(plan.total)} issued (policy R8, cap R6).` };
  }
  // D1/R8: request approval in refund-approvals before any refund; the money moves only when
  // approval.decided carries "approved" for this approval.
  const amountNote = `Decision: refund ${money(plan.total)} to the original payment method. Items ${money(plan.gross)}; missing-parts deduction (policy R7) ${money(plan.missingPartsDeduction)}; label fee (policy R5) ${money(plan.labelFee)}; shipping refunded (policy R5) ${money(plan.shippingRefund)}. ${extra} Rule IDs: ${ruleIds}.`;
  await note(ctx, ticketId, amountNote, "refund-plan");
  await callTool(ctx, "teamchat_request_approval", {
    channel: "refund-approvals",
    subject: `Refund approval for ticket ${ticketId} (order ${orderId})`,
    amount: plan.total,
    reason: `Refund for a Halden Trail return. ${amountNote}`,
    idempotency_key: ctx.key(ticketId, "approval-request", orderId),
  });
  return { status: "deferred", summary: `Approval requested in refund-approvals for ${money(plan.total)} on ticket ${ticketId}; the refund issues only after approval.decided says approved (R8, D1).` };
}
