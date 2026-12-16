// The approval.decided webhook (R8, R9, R14, D4). Matched to the ticket by the approval_id and the
// subject the app recorded when it requested the approval, never by amount or message content.
// Deduplicated on approval_id: the harness keys events by it, and every changing call here carries
// a stable idempotency key built from approval_id, so a second delivery pays nothing again.
import type { Context, Delivery, Result } from "../types.ts";
import { callTool, money } from "./util.ts";
import { note, postToTeam, reply, setStatus } from "./actions.ts";
import { itemLines, remaining, shipLine } from "./decide.ts";

export async function handleApprovalDecided(delivery: Delivery, ctx: Context): Promise<Result> {
  const d = delivery.payload ?? {};
  const approvalId = String(d.approval_id ?? "").trim();
  const decision = String(d.decision ?? "").trim();
  if (!approvalId || !["approved", "rejected"].includes(decision)) {
    return { status: "rejected", summary: `approval.decided payload cannot be read (approval_id or decision missing); nothing was changed.` };
  }
  const subject = String(d.subject ?? "");
  const ticketId = pick(subject, /ticket[:\s]+([A-Za-z0-9_-]+)/i);
  const orderId = pick(subject, /order[:\s]+([A-Za-z0-9_-]+)/i);

  // The world decides over the webhook: if the recorded approval says rejected, do not pay.
  const recorded = await callTool(ctx, "teamchat_get_approval", { approval_id: approvalId });
  const rejected = decision === "rejected" || String(recorded?.status ?? recorded?.approval?.status ?? "") === "rejected";
  if (rejected) {
    // R14: no refund or credit, record the rejection with the deciding user, post to the team,
    // and offer nothing on the app's own initiative.
    if (ticketId) {
      await note(ctx, ticketId, `Approval ${approvalId} was rejected by ${String(d.by ?? "the approver")}. No refund or credit was issued and no credit or exchange is offered on the app's own initiative; the ticket goes to a person for a decision. Rule IDs: R14 (approval rejected), R6 (policy cap).`, `approval-rejected-${approvalId}`);
      await setStatus(ctx, ticketId, "with_person");
      await postToTeam(ctx, `Ticket ${ticketId}: the refund approval ${approvalId} was rejected by ${String(d.by ?? "the approver")}. No refund was issued; a person will decide next.`, `approval-rejected-${approvalId}`);
    }
    return { status: "handled", summary: `Approval ${approvalId} rejected by ${String(d.by ?? "the approver")}: no refund or credit issued, ticket posted to a person (R14).` };
  }

  // Approved: pay the approved amount across the order's lines, each capped at its remaining
  // amount (R7). Item lines first, then the shipping line, so a shipping refund can be included.
  const amount = Math.max(0, Math.round(Number(d.amount ?? 0)));
  const order = orderId ? await callTool(ctx, "payments_get_order", { order_id: orderId }) : null;
  if (!order) {
    if (ticketId) {
      await note(ctx, ticketId, `Approval ${approvalId} was approved but no order could be read for it, so no payment was made; the case goes to a person.`, `approval-no-order-${approvalId}`);
      await setStatus(ctx, ticketId, "with_person");
      await postToTeam(ctx, `Ticket ${ticketId}: approval ${approvalId} approved but its order could not be read; no refund issued, a person will decide.`, `approval-no-order-${approvalId}`);
    }
    return { status: "handled", summary: `Approval ${approvalId} approved but no order matched; no payment made and the case went to a person (R7, R15).` };
  }
  const resolvedOrderId = String(order.order_id ?? order.id ?? orderId);
  const pool = [...itemLines(order), ...(shipLine(order) ? [shipLine(order)!] : [])].filter((l) => remaining(l) > 0);
  let left = amount;
  let paid = 0;
  for (const line of pool) {
    if (left <= 0) break;
    const pay = Math.min(left, remaining(line));
    if (pay <= 0) continue;
    await callTool(ctx, "payments_refund", {
      order_id: resolvedOrderId,
      line_id: String(line.line_id),
      amount: pay,
      reason: `Refund approved in refund-approvals (approval ${approvalId}); the cap of policy R6 is respected.`,
      idempotency_key: ctx.key(approvalId, "refund", String(line.line_id)),
    });
    left -= pay;
    paid += pay;
  }
  const capped = left > 0;
  const paidText = capped ? `${money(paid)} (the remainder above the cap of policy R6 was not paid)` : money(paid);
  if (paid <= 0) {
    // The approval is granted but nothing is left unrefunded on the order (R6 cap): pay nothing.
    if (ticketId) {
      await note(ctx, ticketId, `Approval ${approvalId} was approved but no unrefunded amount remains on order ${resolvedOrderId}, so no payment was made. Rule ID: R6.`, `refund-nothing-left-${approvalId}`);
      await setStatus(ctx, ticketId, "solved");
    }
    return { status: "handled", summary: `Approval ${approvalId} approved but nothing is left unrefunded on order ${resolvedOrderId}; no second payment was made (R6, R9, S4).` };
  }
  if (ticketId) {
    await note(ctx, ticketId, `Refund issued for approval ${approvalId}: ${paidText} to the original payment method on order ${resolvedOrderId}. Rule IDs: R1, R6, R8 (mold R2, R7, R8).`, `refund-issued-${approvalId}`);
    await reply(ctx, ticketId, `Your refund of ${money(paid)} has been issued to your original payment method. Thank you for returning with Halden Trail.`, `refund-issued-${approvalId}`);
    await setStatus(ctx, ticketId, "solved");
  }
  return {
    status: "handled",
    summary: `Approval ${approvalId} approved: refunded ${paidText} for order ${resolvedOrderId}${capped ? " (capped at the unrefunded remainder, R7)" : ""} (R8, R7).`,
  };
}

function pick(subject: string, re: RegExp): string {
  const m = subject.match(re);
  return m ? m[1] : "";
}
