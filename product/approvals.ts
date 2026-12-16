// The approval.decided webhook (R8, R9, R14, D4). Matched to the ticket that raised it by the
// approval_id and the subject recorded when the app called teamchat_request_approval — never by
// amount or message content (D4). Deduplicated on approval_id: the harness keys events by it and
// every changing call here carries a stable key built from approval_id, so a second delivery pays
// nothing again (R9, S4).
import type { Context, Delivery, Result } from "../types.ts";
import { callTool, money } from "./util.ts";
import { note, postToTeam, reply, setStatus } from "./actions.ts";
import { distribute } from "./decide.ts";

export async function handleApprovalDecided(delivery: Delivery, ctx: Context): Promise<Result> {
  const d = delivery.payload ?? {};
  const approvalId = String(d.approval_id ?? "").trim();
  const decision = String(d.decision ?? "").trim();
  if (!approvalId || !["approved", "rejected"].includes(decision)) {
    return { status: "rejected", summary: "approval.decided payload cannot be read (approval_id or decision missing); nothing was changed." };
  }
  // The world decides over the webhook (rule 8): read the recorded approval for this approval_id.
  const recorded = await callTool(ctx, "teamchat_get_approval", { approval_id: approvalId });
  const rec = (recorded?.approval ?? recorded?.request ?? recorded ?? {}) as Record<string, any>;
  const subject = String(rec.subject ?? d.subject ?? "");
  const ticketId = pick(subject, /ticket[:\s#]+([A-Za-z0-9_-]+)/i);
  const orderId = pick(subject, /order[:\s#]+([A-Za-z0-9_-]+)/i);
  const rejected = decision === "rejected" || String(rec.status ?? "") === "rejected";

  if (rejected) {
    // R14: no refund or credit, record the rejection with the deciding user, post to the team for
    // a person, and offer no credit or exchange on the app's own initiative.
    const by = String(d.by ?? rec.by ?? "the approver");
    if (ticketId) {
      await note(ctx, ticketId, `Approval ${approvalId} was rejected by ${by}. No refund or credit was issued and no credit or exchange is offered on the app's own initiative; the ticket goes to a person for a decision. Rule ID: R14.`, `approval-rejected-${approvalId}`);
      await setStatus(ctx, ticketId, "with_person");
      await postToTeam(ctx, `Ticket ${ticketId}: the refund approval ${approvalId} was rejected by ${by}. No refund was issued; a person will decide next (R14).`, `approval-rejected-${approvalId}`);
    }
    return { status: "handled", summary: `Approval ${approvalId} rejected by ${by}: no refund or credit issued, ticket posted to a person (R14).` };
  }

  // Approved: pay the approved amount across the order's lines, each capped at its remaining
  // amount (R7 / policy R6). A repeat of this approval_id never pays twice (R9, S4).
  const amount = Math.max(0, Math.round(Number(d.amount ?? rec.amount ?? 0)));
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
  const { parts, unpaid } = distribute(order, amount);
  let paid = 0;
  for (const { line_id, amount: pay } of parts) {
    await callTool(ctx, "payments_refund", {
      order_id: resolvedOrderId,
      line_id,
      amount: pay,
      reason: `Refund approved in refund-approvals (approval ${approvalId}); the cap of policy R6 is respected.`,
      idempotency_key: ctx.key(approvalId, "refund", line_id),
    });
    paid += pay;
  }
  if (paid <= 0) {
    // The approval is granted but nothing is left unrefunded on the order (R6 cap): pay nothing.
    if (ticketId) {
      await note(ctx, ticketId, `Approval ${approvalId} was approved but no unrefunded amount remains on order ${resolvedOrderId}, so no payment was made. Rule ID: R6.`, `refund-nothing-left-${approvalId}`);
      await setStatus(ctx, ticketId, "solved");
    }
    return { status: "handled", summary: `Approval ${approvalId} approved but nothing is left unrefunded on order ${resolvedOrderId}; no second payment was made (R6, R9, S4).` };
  }
  const capNote = unpaid > 0 ? ` ${money(unpaid)} above the unrefunded remainder was not paid (policy R6 cap).` : "";
  if (ticketId) {
    await note(ctx, ticketId, `Refund issued for approval ${approvalId}: ${money(paid)} to the original payment method on order ${resolvedOrderId}.${capNote} Rule IDs: R1, R6, R8 (mold R2, R7, R8).`, `refund-issued-${approvalId}`);
    await reply(ctx, ticketId, `Your refund of ${money(paid)} has been issued to your original payment method. Thank you for returning with Halden Trail.`, `refund-issued-${approvalId}`);
    await setStatus(ctx, ticketId, "solved");
  }
  return {
    status: "handled",
    summary: `Approval ${approvalId} approved: refunded ${money(paid)} for order ${resolvedOrderId}${capNote ? " (capped at the unrefunded remainder, R7)" : ""} (R8, R7).`,
  };
}

function pick(subject: string, re: RegExp): string {
  const m = subject.match(re);
  return m ? m[1] : "";
}