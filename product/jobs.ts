// The scheduled jobs (R16, R17, R18, D5): acknowledged as handled and otherwise no-op. The
// business never stated what a daily summary, weekly report or packing report must contain, who
// receives it or through which channel, so the app composes, posts and changes nothing.
import type { Context, Delivery, Result } from "../types.ts";

export async function noOpJob(delivery: Delivery, ctx: Context, job: string, ruleId: string): Promise<Result> {
  ctx.log(`Scheduled job ${job} is due; no work is defined for it, so nothing is composed, posted or changed.`);
  return {
    status: "handled",
    summary: `Scheduled job ${job} acknowledged; no rule in the mold defines its contents, recipients or channel, so no summary or report was composed, no chat post was made and no ticket was changed (${ruleId}, D5).`,
  };
}
