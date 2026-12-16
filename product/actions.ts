// The ticket actions every outcome rests on, each repeat-safe with a stable idempotency
// key built from the ticket and the purpose (AGENTS rule 3, D4).
import type { Context } from "../types.ts";
import { str } from "./util.ts";

// D6: the team channel is the single escalation and approval surface. Channel names go
// without "#" (Factory contract, gap G68).
export const TEAM_CHANNEL = "refund-approvals";

export async function note(ctx: Context, ticketId: string, text: string, purpose: string): Promise<void> {
  await ctx.tool("helpdesk_note", {
    ticket_id: ticketId,
    text: text.slice(0, 2000),
    idempotency_key: ctx.key("note", ticketId, purpose),
  });
}

export async function reply(ctx: Context, ticketId: string, text: string, purpose: string): Promise<void> {
  await ctx.tool("helpdesk_reply", {
    ticket_id: ticketId,
    text: text.slice(0, 2000),
    idempotency_key: ctx.key("reply", ticketId, purpose),
  });
}

export async function setStatus(ctx: Context, ticketId: string, status: string, purpose: string): Promise<void> {
  await ctx.tool("helpdesk_set_status", {
    ticket_id: ticketId,
    status,
    idempotency_key: ctx.key("status", ticketId, purpose, status),
  });
}

// R14: hand a ticket to the team - a team-chat post, a note explaining why, and the
// escalated status. Idempotent, so a repeated delivery posts nothing twice.
export async function escalate(ctx: Context, ticketId: string, reason: string, slug: string): Promise<void> {
  await note(ctx, ticketId, `Escalated to the Halden Trail team. Reason: ${reason}`, `escalate-${slug}`);
  await ctx.tool("teamchat_post", {
    channel: TEAM_CHANNEL,
    text: `Escalation on ticket ${ticketId}: ${reason}`,
    idempotency_key: ctx.key("post", ticketId, "escalate", slug),
  });
  await setStatus(ctx, ticketId, "with_person", `escalate-${slug}`);
}

// R13: ask the customer for the missing piece and wait for the answer.
export async function askCustomer(ctx: Context, ticketId: string, question: string, purpose: string): Promise<void> {
  await reply(ctx, ticketId, question, purpose);
  await setStatus(ctx, ticketId, "waiting_on_customer", purpose);
}

export function ticketCustomer(ticket: any): string {
  return str(ticket?.customer ?? ticket?.customer_id ?? ticket?.email);
}
