// The refund.settled webhook (R13, R9). A completed refund carries status "settled"; the app
// records the settlement against the refund_id and stops any further payment activity on it.
// Nothing goes to the customer: the post-settlement wording was never set by the business.
// The harness keys events by refund_id and every changing call elsewhere is keyed, so a second
// delivery of the same refund_id changes nothing.
import type { Context, Delivery, Result } from "../types.ts";

export async function handleRefundSettled(delivery: Delivery, ctx: Context): Promise<Result> {
  const d = delivery.payload ?? {};
  const refundId = String(d.refund_id ?? "").trim();
  if (!refundId) return { status: "rejected", summary: "refund.settled payload carries no refund_id; it cannot be recorded." };
  const status = String(d.status ?? "").trim();
  const amount = Number(d.amount ?? 0);
  const orderId = String(d.order_id ?? "");
  if (status === "settled") {
    ctx.log(`Settlement recorded: refund ${refundId} on order ${orderId}, amount ${amount} minor units. No further payment activity on this refund and no message to the customer (R13).`);
    return {
      status: "handled",
      summary: `Settlement of refund ${refundId} recorded against its refund_id; no further payment activity on it and nothing sent to the customer until the business sets the wording (R13).`,
    };
  }
  return {
    status: "handled",
    summary: `refund.settled for ${refundId} carries status "${status}"; no rule defines work for a non-settled settlement, so nothing was composed, posted or changed (R13).`,
  };
}
