// THE PRODUCT'S OWN LOGIC for Halden Trail returns/refunds (MOLD.md rules R1-R20).
import type { Context, Delivery, Result } from "./types.ts";
import { handleTicketCreated } from "./product/ticket.ts";
import { handleApprovalDecided, handleRefundSettled } from "./product/webhooks.ts";

export async function handle(delivery: Delivery, ctx: Context): Promise<Result> {
  ctx.log(`delivery ${delivery.kind} (${delivery.request_id})`);
  switch (delivery.kind) {
    case "ticket.created":
      return handleTicketCreated(delivery, ctx);
    case "approval.decided":
      return handleApprovalDecided(delivery, ctx);
    case "refund.settled":
      return handleRefundSettled(delivery, ctx);
    case "schedule.daily_summary":
      return { status: "handled", summary: "Daily summary job is due; no work is defined for it, so nothing was changed (R17)." };
    case "schedule.weekly_report":
      return { status: "handled", summary: "Weekly report job is due; no work is defined for it, so nothing was changed (R18)." };
    case "schedule.packing_report":
      return { status: "handled", summary: `Packing report job for week ${String(delivery.payload.week ?? "?")} is due; acknowledged but not acted on, nothing changed (R19).` };
    default:
      return { status: "rejected", summary: `Delivery kind "${delivery.kind}" is not a known kind and cannot be processed.` };
  }
}
