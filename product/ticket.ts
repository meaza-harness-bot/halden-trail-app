// The ticket.created flow (R1-R3, R5-R16): read the request and the order, read the policy,
// decide the single remedy, ask for what is missing, or execute - never twice (D4).
import type { Context, Delivery, Result } from "../types.ts";
import { askCustomer, escalate, note, ticketCustomer } from "./actions.ts";
import { executeRemedy } from "./execute.ts";
import { approvalLimitCents, clauseExcerpt, findPolicy, returnWindowDays } from "./policy.ts";
import { isNotFound, safeJudge, str, TZ } from "./util.ts";

async function loadOrder(ctx: Context, orderId: string): Promise<any | undefined> {
  if (!orderId) return undefined;
  try {
    return await ctx.tool("payments_get_order", { order_id: orderId });
  } catch (error) {
    if (isNotFound(error)) return undefined; // no such order: an empty answer, not a failure
    throw error;
  }
}

function orderIdsOf(found: any): string[] {
  const list = Array.isArray(found) ? found : Array.isArray(found?.order_ids) ? found.order_ids : Array.isArray(found?.orders) ? found.orders : [];
  return list.map((x: any) => str(x?.order_id ?? x?.id ?? x)).filter(Boolean);
}

function matchesCustomer(order: any, customer: string): boolean {
  if (!customer) return true;
  const c = customer.toLowerCase();
  return [order?.customer, order?.customer_id, order?.email].some((v) => str(v).toLowerCase() === c);
}

export async function handleTicketCreated(delivery: Delivery, ctx: Context): Promise<Result> {
  const ticketId = str(delivery.payload.ticket_id);
  if (!ticketId) return { status: "rejected", summary: "A ticket.created delivery without a ticket_id cannot be processed." };

  // R1: read the request itself; no outcome comes from the payload alone.
  let answer: any;
  try {
    answer = await ctx.tool("helpdesk_get_ticket", { ticket_id: ticketId });
  } catch (error) {
    if (isNotFound(error)) return { status: "rejected", summary: `Ticket ${ticketId} does not exist in the help desk, so the delivery cannot be processed.` };
    throw error; // temporary outages go up; the harness retries
  }
  const ticket = answer?.ticket ?? {};
  const text = str(answer?.text) || str(ticket?.text); // the customer's message is the top-level "text"
  const customer = ticketCustomer(ticket) || ticketCustomer(answer);

  if (answer?.merged_into) {
    return { status: "handled", summary: `Ticket ${ticketId} was merged into ${str(answer.merged_into)}; no action taken on the merged ticket.` };
  }

  // R3: a ticket already in a terminal or waiting state is a duplicate; only a ticket the
  // app is waiting on (the customer may have answered) resumes, and every action below is
  // idempotent, so resending changes nothing when there is no new information.
  const status = str(ticket?.status);
  if (status === "solved" || status === "with_person") {
    return { status: "handled", summary: `Ticket ${ticketId} is already ${status}; treated as a duplicate re-delivery with no second policy action (R3).` };
  }

  // R1 / R14: the order must exist and match the ticket.
  let orderId = str(delivery.payload.order_id ?? ticket?.order_id ?? ticket?.order);
  let order = await loadOrder(ctx, orderId);
  if (!order && customer) {
    try {
      const found = await ctx.tool("payments_find_orders", { query: customer });
      for (const id of orderIdsOf(found)) {
        const candidate = await loadOrder(ctx, id);
        if (candidate && matchesCustomer(candidate, customer)) {
          order = candidate;
          orderId = id;
          break;
        }
      }
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  if (!order) {
    await escalate(ctx, ticketId, `no order could be found for this request (order reference "${orderId || "none"}"); the order cannot be verified`, "order-missing");
    return { status: "handled", summary: `Ticket ${ticketId}: the order cannot be found, so the ticket was escalated to the team (R14).` };
  }
  if (!matchesCustomer(order, customer)) {
    await escalate(ctx, ticketId, `order ${orderId} does not match the ticket's customer`, "order-mismatch");
    return { status: "handled", summary: `Ticket ${ticketId}: the order does not match the ticket, so it was escalated to the team (R14).` };
  }
  const orderCustomer = str(order?.customer ?? order?.customer_id ?? customer);

  // R5: read the governing policy before deciding; silence goes to a person (D2).
  let policy: Awaited<ReturnType<typeof findPolicy>>;
  try {
    policy = await findPolicy(ctx);
  } catch (error) {
    if (ctx.temporary(error)) throw error; // the harness retries the whole delivery
    await escalate(ctx, ticketId, `the policy service could not be read: ${str((error as Error).message).slice(0, 200)}`, "policy-error");
    return { status: "handled", summary: `Ticket ${ticketId}: the policy could not be read, so the ticket was escalated to the team (R5, D2).` };
  }
  if (!policy) {
    await escalate(ctx, ticketId, "no returns/refunds policy could be read, so the case has no citable clause", "policy-missing");
    return { status: "handled", summary: `Ticket ${ticketId}: the policy could not be read, so the ticket was escalated (R5, D2).` };
  }

  // R16: elapsed time uses virtual_now and the client's time zone, counted in code.
  const windowDays = returnWindowDays(policy.text);
  const deliveredOn = str(order?.delivered_on);
  if (windowDays !== undefined && deliveredOn) {
    const elapsed = ctx.daysBetween(deliveredOn, ctx.now, TZ);
    if (elapsed > windowDays) {
      await escalate(ctx, ticketId, `the request arrived ${elapsed} days after delivery, outside the policy's ${windowDays}-day return window`, "out-of-window");
      return { status: "handled", summary: `Ticket ${ticketId}: the request is outside the ${windowDays}-day return window, so it is out of the policy's scope and escalated (R14, R16).` };
    }
  }

  // Which order line the request concerns (R13 asks when it is not clear).
  const lines: any[] = (Array.isArray(order?.lines) ? order.lines : []).filter((l: any) => str(l?.line_id) !== "SHIP");
  const lower = text.toLowerCase();
  const named = lines.filter((l: any) => (str(l?.name) && lower.includes(str(l.name).toLowerCase())) || (str(l?.sku) && lower.includes(str(l.sku).toLowerCase())));
  let line = named.length === 1 ? named[0] : undefined;
  if (!line && lines.length > 0) {
    const options = [...lines.map((l: any) => str(l?.name) || str(l?.line_id)), "unclear"];
    const picked = await safeJudge(ctx, "Which order line does the customer's return request concern?", text, options);
    line = lines.find((l: any) => (str(l?.name) || str(l?.line_id)) === picked);
  }
  if (!line) {
    const names = lines.map((l: any) => str(l?.name) || str(l?.line_id)).join(", ");
    await askCustomer(ctx, ticketId, `Thank you for your request about order ${orderId}. Could you tell us which item you would like to return? The items on the order are: ${names}.`, "ask-item");
    await note(ctx, ticketId, `Asked the customer which item on order ${orderId} the request concerns. Policy consulted: ${policy.title}.`, "ask-item");
    return { status: "handled", summary: `Ticket ${ticketId}: the item is unclear, so the customer was asked and the ticket waits for the answer (R13).` };
  }

  // R13: reason and quantity must be present before a decision.
  const missing = await safeJudge(ctx, "Before a returns decision can be made, which piece of information is still missing from the customer's request - the quantity of items, the reason for the return, or nothing?", text, ["nothing", "quantity", "reason", "unclear"]);
  if (missing === "quantity" || missing === "reason") {
    const ask = missing === "quantity" ? `how many items you are returning` : `the reason for the return`;
    await askCustomer(ctx, ticketId, `Thank you for your request about order ${orderId}. Before we can decide, could you tell us ${ask}?`, `ask-${missing}`);
    await note(ctx, ticketId, `The request lacks the ${missing}; the customer was asked. Policy consulted: ${policy.title}.`, `ask-${missing}`);
    return { status: "handled", summary: `Ticket ${ticketId}: the ${missing} is missing, so the customer was asked and no money action was taken (R13).` };
  }

  // The remedy the policy clause names (R12); anything the policy does not clearly cover goes to a person (D2).
  const outcome = await safeJudge(
    ctx,
    "Reading the Halden Trail returns policy together with the customer's request: which single remedy applies - refund, store credit, exchange, replacement, ask the customer to choose between the policy's remedies, ask the customer for proof of defect or damage, or is the case not covered by the policy?",
    `POLICY:\n${policy.text}\n\nCUSTOMER REQUEST:\n${text}`,
    ["refund", "store_credit", "exchange", "replacement", "ask_customer_to_choose", "ask_for_proof", "not_covered", "unclear"],
  );
  const clause = clauseExcerpt(policy.text, outcome === "refund" ? "refund" : outcome === "store_credit" ? "credit" : outcome === "exchange" ? "exchange" : "return");

  if (outcome === "ask_customer_to_choose") {
    await askCustomer(ctx, ticketId, `Thank you for your request about order ${orderId}. Our returns policy allows more than one remedy for this case. Please reply and tell us which you prefer: a refund to your original payment method or store credit.`, "ask-choose");
    await note(ctx, ticketId, `The policy offers more than one remedy and names none as mandatory; the customer was asked to choose before any action (R12). Policy consulted: ${policy.title} — ${clause.section}: "${clause.wording}"`, "ask-choose");
    return { status: "handled", summary: `Ticket ${ticketId}: the policy clause offers remedies without naming one, so the customer was asked to choose (R12).` };
  }
  if (outcome === "ask_for_proof") {
    await askCustomer(ctx, ticketId, `Thank you for your request about order ${orderId}. To proceed, could you please send proof of the defect or damage (for example a photo)?`, "ask-proof");
    await note(ctx, ticketId, `Proof of defect or damage is required by the policy and missing; the customer was asked. Policy: ${policy.title} — ${clause.section}: "${clause.wording}"`, "ask-proof");
    return { status: "handled", summary: `Ticket ${ticketId}: proof of defect or damage is missing, so the customer was asked (R13).` };
  }
  if (outcome === "not_covered" || outcome === "unclear") {
    // R14 / D2: policy silence or an odd case is a person's decision. Rule 5: an unclear
    // judge answer goes to the hand-to-a-person path and the delivery stays waiting.
    await escalate(ctx, ticketId, outcome === "not_covered" ? "the request is outside what the returns policy covers" : "the policy and the request do not clearly point to one remedy", "policy-silent");
    return outcome === "unclear"
      ? { status: "deferred", summary: `Ticket ${ticketId}: the case is unclear under the policy, so it was escalated to the team and left with them (R14, D2).` }
      : { status: "handled", summary: `Ticket ${ticketId}: the request is out of the policy's scope, so it was escalated to the team (R14, D2).` };
  }

  let sku: string | undefined;
  if (outcome === "exchange") {
    const options = [...lines.filter((l: any) => str(l?.line_id) !== str(line?.line_id)).map((l: any) => str(l?.sku)), "unclear"];
    const picked = await safeJudge(ctx, "Which item does the customer want instead in the exchange?", text, options);
    sku = options.includes(picked) && picked !== "unclear" ? picked : undefined;
    if (!sku) {
      await askCustomer(ctx, ticketId, `Thank you for your request about order ${orderId}. Which item would you like instead of the one you are returning?`, "ask-sku");
      await note(ctx, ticketId, `The exchange target item is unclear; the customer was asked which item they want (R13). Policy: ${policy.title} — ${clause.section}: "${clause.wording}"`, "ask-sku");
      return { status: "handled", summary: `Ticket ${ticketId}: the exchange target is unclear, so the customer was asked (R13).` };
    }
  }

  // Whether the clause needs the goods back first decides the return label (payments_label).
  const returnRequired =
    await safeJudge(ctx, "Does the governing policy clause require the customer to send the item back before the remedy is issued?", `POLICY:\n${policy.text}\n\nREQUEST:\n${text}`, ["yes", "no", "unclear"]) === "yes";

  const approvalLimit = approvalLimitCents(policy.text);
  ctx.log(`ticket ${ticketId}: remedy ${outcome}, line ${str(line?.line_id)}, limit ${approvalLimit ?? "none named"}`);
  return executeRemedy(ctx, {
    ticketId,
    orderId: str(orderId),
    customer: orderCustomer || customer,
    line,
    remedy: outcome as "refund" | "store_credit" | "exchange" | "replacement",
    policy,
    clause,
    sku,
    returnRequired,
  });
}
