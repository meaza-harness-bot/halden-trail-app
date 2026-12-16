// THE PRODUCT'S OWN LOGIC. Halden Trail's automated returns desk (see MOLD.md).
// Routes each delivery kind to its handler; the rules live in product/*.ts.
import type { Context, Delivery, Result } from "./types.ts";
import { handleTicket } from "./product/ticket.ts";
import { handleApprovalDecided } from "./product/approvals.ts";
import { handleRefundSettled } from "./product/webhooks.ts";
import { noOpJob } from "./product/jobs.ts";

export async function handle(delivery: Delivery, ctx: Context): Promise<Result> {
  ctx.log(`delivery ${delivery.kind} (${delivery.request_id})`);
  try {
    switch (delivery.kind) {
      case "ticket.created":
        return await handleTicket(delivery, ctx);
      case "approval.decided":
        return await handleApprovalDecided(delivery, ctx);
      case "refund.settled":
        return await handleRefundSettled(delivery, ctx);
      case "schedule.daily_summary":
        return await noOpJob(delivery, ctx, "daily_summary", "R16");
      case "schedule.weekly_report":
        return await noOpJob(delivery, ctx, "weekly_report", "R17");
      case "schedule.packing_report":
        return await noOpJob(delivery, ctx, "packing_report", "R18");
      default:
        return {
          status: "rejected",
          summary: `Delivery kind "${delivery.kind}" is neither in DELIVERIES.md nor a schedule job; it cannot be processed.`,
        };
    }
  } catch (error) {
    // Rule 7 of AGENTS.md: a temporary failure goes up so the harness defers and retries the
    // whole delivery; any other failure means the app cannot process this delivery safely.
    if (ctx.temporary(error)) throw error;
    return { status: "rejected", summary: `Could not process this delivery: ${String((error as Error)?.message ?? error)}` };
  }
}
