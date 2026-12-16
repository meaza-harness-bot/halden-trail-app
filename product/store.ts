// A tiny append-only map the product keeps on disk (restart-safe, rule 8): it links a
// webhook id (approval_id / refund_id) to the ticket and order line it belongs to, so a
// later webhook can find the ticket it must act on. The world's own records (ticket status,
// order amounts, idempotency keys) always win over anything kept here.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Entry = Record<string, unknown>;
const FILE = join(process.env.APP_DATA_DIR ?? import.meta.dirname, "product_links.jsonl");

export function lookup(kind: string, id: string): Entry | undefined {
  if (!id || !existsSync(FILE)) return undefined;
  let found: Entry | undefined;
  for (const line of readFileSync(FILE, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as { k?: string; id?: string; v?: Entry };
      if (e.k === kind && e.id === id) found = e.v ?? {};
    } catch {
      // a damaged line is skipped; the world is the source of truth anyway
    }
  }
  return found;
}

export function remember(kind: string, id: string, value: Entry): void {
  if (!id) return;
  try {
    appendFileSync(FILE, JSON.stringify({ k: kind, id, v: value }) + "\n");
  } catch (error) {
    // losing this hint must never break the flow; subject parsing and the world cover it
  }
}
