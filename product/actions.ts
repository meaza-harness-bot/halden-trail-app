// The ticket actions every path uses: notes (R10), replies, status changes, the hand-to-a-person
// path (R4), asking the customer for a missing piece (R11/D2), and reading the policy (R10).
import type { Context } from "../types.ts";
import { callTool, msgOf } from "./util.ts";

export async function note(ctx: Context, ticketId: string, text: string, slug: string): Promise<void> {
  await callTool(ctx, "helpdesk_note", {
    ticket_id: ticketId,
    text,
    idempotency_key: ctx.key(ticketId, "note", slug),
  });
}

export async function reply(ctx: Context, ticketId: string, text: string, slug: string): Promise<void> {
  await callTool(ctx, "helpdesk_reply", {
    ticket_id: ticketId,
    text,
    idempotency_key: ctx.key(ticketId, "reply", slug),
  });
}

export async function setStatus(ctx: Context, ticketId: string, status: string): Promise<void> {
  await callTool(ctx, "helpdesk_set_status", {
    ticket_id: ticketId,
    status,
    idempotency_key: ctx.key(ticketId, "status", status),
  });
}

// Candidate team channels for hand-offs. The world refuses unknown channels with channel_unknown,
// so try each in turn; the ticket status itself is the hand-off either way (AGENTS.md preamble).
const TEAM_CHANNELS = ["returns", "team", "returns-desk", "support"];

// Best-effort team post: the hand-off itself rests on the ticket note and the with_person status
// (AGENTS.md preamble: a person is reached "for example a ticket status"). A temporary failure
// still goes up so the harness retries the whole delivery; an unknown channel is skipped.
export async function postToTeam(ctx: Context, text: string, slug: string): Promise<string | null> {
  const key = ctx.key("team-post", slug, text);
  for (const channel of TEAM_CHANNELS) {
    try {
      await callTool(ctx, "teamchat_post", { channel, text, idempotency_key: key });
      return channel;
    } catch (error) {
      if (ctx.temporary(error)) throw error;
      if (/channel_unknown/i.test(msgOf(error))) continue;
      ctx.log(`teamchat_post to ${channel} failed (${msgOf(error).slice(0, 120)}); the hand-off rests on the note and status`);
      return null;
    }
  }
  ctx.log("no team channel could be reached; the hand-off rests on the ticket status and note");
  return null;
}

// R4 / policy R11: make no refund decision and pass the ticket to Rosa's team. The note naming the
// rule goes on first (R10) — it cites the mold rule R4 and the policy rule R11 — then the status
// moves off the automated path, then the team is posted.
export async function handoff(ctx: Context, ticketId: string, reason: string): Promise<void> {
  await note(ctx, ticketId, `Handed to Rosa's team, no refund decision made. Reason: ${reason}. Rule IDs: R4 (hand to a person), R11 (policy).`, "handoff");
  await setStatus(ctx, ticketId, "with_person");
  await postToTeam(ctx, `Ticket ${ticketId} handed to Rosa's team (policy R11): ${reason}. No refund, credit or exchange was issued.`, "handoff");
}

// R11 / D2: something the policy needs is missing. Reply asking for exactly that piece, take no
// other action, and wait on the customer. The note cites the policy rule first (R10).
export async function askCustomer(ctx: Context, ticketId: string, missing: string, askText: string): Promise<void> {
  await note(ctx, ticketId, `Asked the customer for: ${missing}. No refund, credit or exchange until it arrives. The decision rests on policy rule R9 (identification and required detail).`, `ask-${missing.toLowerCase().replace(/[^a-z]+/g, "-").slice(0, 40)}`);
  await reply(ctx, ticketId, askText, `ask-${missing.toLowerCase().replace(/[^a-z]+/g, "-").slice(0, 40)}`);
  await setStatus(ctx, ticketId, "waiting_on_customer");
}

// R10: the rule IDs a decision rests on are read from policy_list/policy_read. Returns the policy
// text so notes can cite the rules it states. A reading tool that answers not_found is not a
// failure (AGENTS.md rule 7): when the policy pages are unavailable, the app goes on and cites the
// rule IDs the published policy states (R1, R4, R5, R6, R7, R11); only a temporary error goes up.
export async function readPolicy(ctx: Context): Promise<string> {
  let list: any = null;
  try {
    list = await callTool(ctx, "policy_list", {});
  } catch (error) {
    if (ctx.temporary(error)) throw error;
    ctx.log(`policy_list failed (${msgOf(error)}); citing the published rule IDs instead.`);
    return "";
  }
  const pages: any[] = Array.isArray(list?.pages) ? list.pages : [];
  const page = pages.find((p) => /return/i.test(String(p?.id ?? ""))) ?? pages[0];
  if (!page?.id) {
    ctx.log("policy_list returned no policy pages; citing the published rule IDs instead.");
    return "";
  }
  try {
    const read = await callTool(ctx, "policy_read", { page_id: String(page.id) });
    return String(read?.page?.text ?? read?.text ?? "");
  } catch (error) {
    if (ctx.temporary(error)) throw error;
    ctx.log(`policy_read failed (${msgOf(error)}); citing the published rule IDs instead.`);
    return "";
  }
}
