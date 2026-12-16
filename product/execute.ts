// Executing one outcome for one ticket: refund, store credit, exchange or replacement
// (D1), with the approval gate (R7, D3), the order's own cap (R10), the duplicate check
// (R11) and the clause note (R5, R6). Money amounts come from the order (D7).
import type { Context, Result } from "../types.ts";
import { escalate, note, reply, setStatus, TEAM_CHANNEL } from "./actions.ts";
import { approvalLimitCents, type PolicyDoc } from "./policy.ts";
import { remember } from "./store.ts";
import { isNotFound, lineRemaining, str, usd } from "./util.ts";

export type RemedyContext = {
  ticketId: string;
  orderId: string;
  customer: string;
  line: any;
  remedy: "refund" | "store_credit" | "exchange" | "replacement";
  policy: PolicyDoc;
  clause: { section: string; wording: string };
  sku?: string; // the item an exchange swaps to
  returnRequired?: boolean; // the clause needs the goods back first (payments_label)
};

// A money tool that refuses for a reason that is not a service outage means a person must
// decide (R14); a temporary failure goes up so the harness retries (AGENTS rule 7).
async function callMoney(ctx: Context, name: string, args: Record<string, unknown>, ticketId: string, slug: string): Promise<any> {
  try {
    return await ctx.tool(name, args);
  } catch (error) {
    if (ctx.temporary(error)) throw error;
    if (isNotFound(error)) {
      await escalate(ctx, ticketId, `the ${name} tool reports no such record: ${str((error as Error).message).slice(0, 200)}`, slug);
      return undefined;
    }
    await escalate(ctx, ticketId, `the ${name} tool refused: ${str((error as Error).message).slice(0, 200)}`, slug);
    return undefined;
  }
}

async function returnLabel(ctx: Context, c: RemedyContext): Promise<void> {
  if (!c.returnRequired) return;
  await callMoney(
    ctx,
    "payments_label",
    {
      order_id: c.orderId,
      line_id: str(c.line?.line_id),
      free: true,
      idempotency_key: ctx.key("label", c.ticketId, str(c.line?.line_id)),
    },
    c.ticketId,
    "label-refused",
  );
  await note(ctx, c.ticketId, `A free return shipping label was provided for order ${c.orderId}, line ${str(c.line?.line_id)}; the clause requires the goods back first.`, "label");
}

export async function executeRemedy(ctx: Context, c: RemedyContext): Promise<Result> {
  const { ticketId, orderId, line, remedy, policy, clause } = c;
  const lineId = str(line?.line_id);
  const clauseNote = `Policy: ${policy.title} — ${clause.section}: "${clause.wording}"`;
  const remaining = lineRemaining(line);

  if (remedy === "refund") {
    // R11: an already-completed money movement on this request means stop and escalate.
    if (remaining <= 0) {
      await escalate(ctx, ticketId, `no refundable amount remains on order ${orderId}, line ${lineId}; a money movement for this request looks already completed`, "no-remaining");
      return { status: "handled", summary: `Ticket ${ticketId}: nothing refundable remains on the order, so no second refund was issued; escalated to the team (R10, R11).` };
    }
    const amount = remaining; // capped at what the order actually supports (R10), from the order itself (D7)
    const limit = approvalLimitCents(policy.text);
    if (limit !== undefined && amount > limit) {
      // R7 / D3: no money moves; ask the team first and wait for approval.decided.
      let res: any;
      try {
        res = await ctx.tool("teamchat_request_approval", {
          channel: TEAM_CHANNEL,
          subject: `Refund ticket ${ticketId} order ${orderId} line ${lineId} for ${usd(amount)}`,
          amount,
          reason: `Customer ${c.customer} requests a refund for order ${orderId}, line ${lineId}. ${usd(amount)} USD is above the approval limit. Clause: ${clause.section}: "${clause.wording}"`,
          idempotency_key: ctx.key("approval", ticketId, lineId),
        });
      } catch (error) {
        if (ctx.temporary(error)) throw error;
        await escalate(ctx, ticketId, `the approval request for ${usd(amount)} USD could not be posted: ${str((error as Error).message).slice(0, 200)}`, "approval-post-failed");
        return { status: "handled", summary: `Ticket ${ticketId}: the approval request failed and no money moved; escalated to the team (R7, R14).` };
      }
      remember("approval", str(res?.approval_id ?? res?.id), { ticket_id: ticketId, order_id: orderId, line_id: lineId, amount });
      await note(ctx, ticketId, `Decision: refund of ${usd(amount)} USD for order ${orderId} (line ${lineId}) is above the approval limit; no money moved. Approval requested in the team chat. ${clauseNote}`, "approval-requested");
      await reply(ctx, ticketId, `Thank you for your request. Your refund of ${usd(amount)} USD for order ${orderId} is with our team for approval; we will let you know as soon as it is processed.`, "approval-requested");
      await setStatus(ctx, ticketId, "with_person", "awaiting-approval");
      return { status: "deferred", summary: `Ticket ${ticketId}: refund of ${usd(amount)} USD is above the approval limit, so no money moved; approval requested in team chat (R7). Waiting for approval.decided.` };
    }
    await note(ctx, ticketId, `Decision: refund of ${usd(amount)} USD for order ${orderId} (line ${lineId}), customer ${c.customer}. Clause: ${clauseNote}`, "refund-decision");
    await returnLabel(ctx, c);
    const res = await callMoney(
      ctx,
      "payments_refund",
      {
        order_id: orderId,
        line_id: lineId,
        amount,
        reason: `Return/refund for order ${orderId}, line ${lineId}; ticket ${ticketId}. Clause: ${clause.section}: "${clause.wording}"`,
        idempotency_key: ctx.key("refund", ticketId, lineId),
      },
      ticketId,
      "refund-refused",
    );
    if (!res) {
      return { status: "handled", summary: `Ticket ${ticketId}: the refund of ${usd(amount)} USD was refused by the payments service; escalated to the team (R14).` };
    }
    if (res.refund_id != null) remember("refund", str(res.refund_id), { ticket_id: ticketId, order_id: orderId, line_id: lineId, amount });
    await note(ctx, ticketId, `Refund of ${usd(amount)} USD issued for order ${orderId}; the ticket completes only when a refund.settled webhook with status "settled" arrives (R9, R15).`, "refund-issued");
    await reply(ctx, ticketId, `We have started your refund of ${usd(amount)} USD for order ${orderId}. It is being processed now, and you will hear from us as soon as it is complete.`, "refund-processing");
    return { status: "handled", summary: `Ticket ${ticketId}: refund of ${usd(amount)} USD executed within the approval limit and capped at the order's refundable amount (R10); the customer is told it is being processed (R15), completion waits for refund.settled (R9).` };
  }

  // R11 for the non-refund remedies: an order line that already gave its money back is escalated, not topped up.
  if (remaining <= 0 && remedy !== "exchange") {
    await escalate(ctx, ticketId, `order ${orderId}, line ${lineId} shows no remaining amount for a ${remedy}; a movement for this request looks already completed`, "no-remaining");
    return { status: "handled", summary: `Ticket ${ticketId}: the order line already shows a completed movement, so no second one was issued; escalated to the team (R10, R11).` };
  }

  await note(ctx, ticketId, `Decision: ${remedy === "store_credit" ? `store credit of ${usd(remaining)} USD` : remedy} for order ${orderId} (line ${lineId}), customer ${c.customer}. Clause: ${clauseNote}`, `${remedy}-decision`);
  await returnLabel(ctx, c);

  if (remedy === "store_credit") {
    const res = await callMoney(
      ctx,
      "payments_credit",
      {
        order_id: orderId,
        line_id: lineId,
        amount: remaining,
        customer: c.customer,
        reason: `Store credit for order ${orderId}, line ${lineId}; ticket ${ticketId}. Clause: ${clause.section}: "${clause.wording}"`,
        idempotency_key: ctx.key("credit", ticketId, lineId),
      },
      ticketId,
      "credit-refused",
    );
    if (!res) return { status: "handled", summary: `Ticket ${ticketId}: store credit was refused by the payments service; escalated to the team (R14).` };
    await note(ctx, ticketId, `Store credit of ${usd(remaining)} USD issued for order ${orderId}.`, "credit-issued");
    await reply(ctx, ticketId, `Good news: a store credit of ${usd(remaining)} USD has been added to your account for order ${orderId}.`, "credit-done");
    await setStatus(ctx, ticketId, "solved", "credit-done");
    return { status: "handled", summary: `Ticket ${ticketId}: store credit of ${usd(remaining)} USD issued per the policy clause; customer answered and the ticket is solved.` };
  }

  if (remedy === "exchange") {
    const res = await callMoney(
      ctx,
      "payments_exchange",
      {
        order_id: orderId,
        line_id: lineId,
        sku: c.sku,
        idempotency_key: ctx.key("exchange", ticketId, lineId, str(c.sku)),
      },
      ticketId,
      "exchange-refused",
    );
    if (!res) return { status: "handled", summary: `Ticket ${ticketId}: the exchange was refused by the payments service; escalated to the team (R14).` };
    await note(ctx, ticketId, `Exchange opened for order ${orderId}, line ${lineId}, to item ${str(c.sku)}.`, "exchange-opened");
    await reply(ctx, ticketId, `Your exchange for order ${orderId} is set up: we will swap your item for ${str(c.sku)}.`, "exchange-done");
    await setStatus(ctx, ticketId, "solved", "exchange-done");
    return { status: "handled", summary: `Ticket ${ticketId}: exchange opened to ${str(c.sku)} per the policy clause; customer answered and the ticket is solved.` };
  }

  // replacement
  const res = await callMoney(
    ctx,
    "payments_replacement",
    {
      order_id: orderId,
      line_id: lineId,
      idempotency_key: ctx.key("replacement", ticketId, lineId),
    },
    ticketId,
    "replacement-refused",
  );
  if (!res) return { status: "handled", summary: `Ticket ${ticketId}: the replacement was refused by the payments service; escalated to the team (R14).` };
  await note(ctx, ticketId, `Replacement of order ${orderId}, line ${lineId}, is on its way.`, "replacement-sent");
  await reply(ctx, ticketId, `A replacement for your item on order ${orderId} is on its way to you.`, "replacement-done");
  await setStatus(ctx, ticketId, "solved", "replacement-done");
  return { status: "handled", summary: `Ticket ${ticketId}: replacement sent per the policy clause; customer answered and the ticket is solved.` };
}
