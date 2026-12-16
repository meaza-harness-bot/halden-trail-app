// The two POSTed webhooks (R4, R8, R9). Both can arrive twice; the harness keys them on
// their own ids and every changing call here carries an idempotency key built from
// approval_id / refund_id, so a second arrival changes nothing and moves no money (D4).
import type { Context, Delivery, Result } from "../types.ts";
import { escalate, note, reply, setStatus, TEAM_CHANNEL } from "./actions.ts";
import { remember, lookup } from "./store.ts";
import { isNotFound, lineRemaining, str, usd } from "./util.ts";

type Link = { ticket_id?: string; order_id?: string; line_id?: string; amount?: number };

function linkFromSubject(subject: string): Link | undefined {
  const m = subject.match(/ticket\s+(\S+)\s+order\s+(\S+)\s+line\s+(\S+)/i);
  return m ? { ticket_id: m[1], order_id: m[2], line_id: m[3] } : undefined;
}

async function findTicket(ctx: Context, ticketId: string): Promise<any | undefined> {
  if (!ticketId) return undefined;
  try {
    return await ctx.tool("helpdesk_get_ticket", { ticket_id: ticketId });
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

export async function handleApprovalDecided(delivery: Delivery, ctx: Context): Promise<Result> {
  const data = delivery.payload ?? {};
  const approvalId = str(data.approval_id);
  const decision = str(data.decision);
  if (!approvalId) return { status: "rejected", summary: "An approval.decided webhook without an approval_id cannot be matched or deduplicated." };

  const link = { ...(lookup("approval", approvalId) as Link | undefined), ...linkFromSubject(str(data.subject)) } as Link;
  const ticketId = str(link.ticket_id);
  if (!ticketId) {
    await ctx.tool("teamchat_post", {
      channel: TEAM_CHANNEL,
      text: `An approval.decided (${approvalId}, decision "${decision || "unknown"}") arrived but could not be matched to a ticket; a person should check it.`,
      idempotency_key: ctx.key("post", approvalId, "unmatched"),
    });
    return { status: "handled", summary: `approval.decided ${approvalId} could not be matched to a ticket; posted to the team (R4).` };
  }

  if (decision === "approved") {
    // R8: the approval authorizes the single pending refund it names; execute it now.
    const orderId = str(link.order_id);
    const lineId = str(link.line_id);
    let order: any;
    try {
      order = await ctx.tool("payments_get_order", { order_id: orderId });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const line = (Array.isArray(order?.lines) ? order.lines : []).find((l: any) => str(l?.line_id) === lineId);
    const remaining = line ? lineRemaining(line) : 0;
    const asked = Number(data.amount ?? link.amount ?? 0);
    if (!order || !line || remaining <= 0 || asked <= 0) {
      await escalate(ctx, ticketId, `the approved refund ${approvalId} for order ${orderId}, line ${lineId}, cannot be executed safely (order or line unreadable, or a movement already completed)`, "approval-exec");
      return { status: "handled", summary: `approval.decided ${approvalId} approved a refund the app cannot execute safely; escalated to the team (R8, R11).` };
    }
    const amount = Math.min(asked, remaining); // R10: never beyond what the order supports
    try {
      const res = await ctx.tool("payments_refund", {
        order_id: orderId,
        line_id: lineId,
        amount,
        reason: `Approved refund for order ${orderId}, line ${lineId}; approval ${approvalId}; ticket ${ticketId}.`,
        idempotency_key: ctx.key("refund", ticketId, lineId),
      });
      if (res?.refund_id != null) remember("refund", str(res.refund_id), { ticket_id: ticketId, order_id: orderId, line_id: lineId, amount });
    } catch (error) {
      if (ctx.temporary(error)) throw error;
      await escalate(ctx, ticketId, `the approved refund ${approvalId} of ${usd(amount)} USD was refused by the payments service: ${str((error as Error).message).slice(0, 200)}`, "approval-exec");
      return { status: "handled", summary: `approval.decided ${approvalId} approved, but the refund was refused by the payments service; escalated to the team (R8, R14).` };
    }
    await note(ctx, ticketId, `Approval ${approvalId} was approved by ${str(data.by) || "the team"}; the refund of ${usd(amount)} USD for order ${orderId}, line ${lineId}, was executed. It completes when refund.settled reports "settled" (R9, R15).`, `approved-${approvalId}`);
    await reply(ctx, ticketId, `Good news: your refund of ${usd(amount)} USD for order ${orderId} has been approved and is being processed. You will hear from us as soon as it is complete.`, `approved-${approvalId}`);
    await setStatus(ctx, ticketId, "open", `approved-${approvalId}`);
    return { status: "handled", summary: `approval.decided ${approvalId} approved: the refund of ${usd(amount)} USD was executed (R8); the customer is told it is processing, not complete (R15).` };
  }

  // R8: "rejected" authorizes nothing - escalate instead of refunding, crediting or exchanging.
  await escalate(ctx, ticketId, `the team rejected the refund approval ${approvalId} for order ${str(link.order_id)}; no money will move without a person`, `rejected-${approvalId}`);
  await reply(ctx, ticketId, `An update on your request for order ${str(link.order_id)}: it needs a personal review by our team, and someone will follow up with you shortly.`, `rejected-${approvalId}`);
  return { status: "handled", summary: `approval.decided ${approvalId} rejected: nothing was authorized; the ticket was escalated to the team (R8, R14).` };
}

export async function handleRefundSettled(delivery: Delivery, ctx: Context): Promise<Result> {
  const data = delivery.payload ?? {};
  const refundId = str(data.refund_id);
  const status = str(data.status);
  if (!refundId) return { status: "rejected", summary: "A refund.settled webhook without a refund_id cannot be matched or deduplicated." };

  const link = lookup("refund", refundId) as Link | undefined;
  const ticketId = str(link?.ticket_id);
  if (!ticketId) {
    await ctx.tool("teamchat_post", {
      channel: TEAM_CHANNEL,
      text: `A refund.settled webhook (refund ${refundId}, order ${str(data.order_id)}, ${usd(Number(data.amount ?? 0))}, status "${status || "unknown"}") arrived but the app cannot match it to a ticket; a person should check it.`,
      idempotency_key: ctx.key("post", refundId, "unmatched"),
    });
    return { status: "handled", summary: `refund.settled ${refundId} could not be matched to a ticket; posted to the team for a person (R4).` };
  }

  if (status === "settled") {
    // R9: "settled" is the only completion event; R15 lets the customer hear it now.
    await note(ctx, ticketId, `Refund ${refundId} of ${usd(Number(data.amount ?? link?.amount ?? 0))} USD for order ${str(data.order_id)} settled: the refund is completed on this ticket.`, `settled-${refundId}`);
    await reply(ctx, ticketId, `Your refund of ${usd(Number(data.amount ?? link?.amount ?? 0))} USD for order ${str(data.order_id)} is complete and has been sent to your original payment method. Thank you for shopping with Halden Trail!`, `settled-${refundId}`);
    await setStatus(ctx, ticketId, "solved", `settled-${refundId}`);
    return { status: "handled", summary: `refund.settled ${refundId} settled: the refund is marked completed on ticket ${ticketId}, the customer was told, and the ticket is solved (R9, R15).` };
  }

  // R9: any other status leaves the ticket open, is noted, and goes to the team; no
  // replacement or credit is taken for the same request while the refund is unsettled.
  await note(ctx, ticketId, `Refund ${refundId} for order ${str(data.order_id)} reported status "${status || "unknown"}" (not "settled"); the refund is not complete, the ticket stays open and goes to the team. No replacement or credit will be issued for this request while it is unsettled.`, `unsettled-${refundId}`);
  await ctx.tool("teamchat_post", {
    channel: TEAM_CHANNEL,
    text: `Refund ${refundId} for order ${str(data.order_id)} (${usd(Number(data.amount ?? link?.amount ?? 0))} USD) on ticket ${ticketId} reported status "${status || "unknown"}" instead of "settled"; it needs a person.`,
    idempotency_key: ctx.key("post", refundId, "unsettled"),
  });
  await setStatus(ctx, ticketId, "with_person", `unsettled-${refundId}`);
  await reply(ctx, ticketId, `An update on your refund for order ${str(data.order_id)}: the payment did not complete on our side, so our team is looking into it and will follow up with you shortly.`, `unsettled-${refundId}`);
  return { status: "handled", summary: `refund.settled ${refundId} reported "${status || "unknown"}": the ticket stays open, was noted and escalated to the team; no further money action for this request (R9).` };
}
