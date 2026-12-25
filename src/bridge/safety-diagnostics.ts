import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../state/json-store.js";
import { safeDiagnostic, safetyDiagnosticSchema, safetyOptionSchema, type SafetyDiagnostic,
  type SafetyFork } from "../codex/safety-recourse.js";

const row = z.object({ hostId: z.string(), threadId: z.string(), turnId: z.string(),
  observedAt: z.number(), diagnostic: safetyDiagnosticSchema }).strict();
const rows = z.array(row).max(256);
type Scope = Pick<z.infer<typeof row>, "hostId" | "threadId" | "turnId">;
const same = (a: Scope, b: Scope) => a.hostId === b.hostId && a.threadId === b.threadId && a.turnId === b.turnId;

// Account-local, synchronous read/modify/write. The follow reader and live
// turn can both attest the same fact. A corrupt file must not block delivery.
export function safetyDiagnostic(journal: string, scope: Scope, observed?: unknown): SafetyDiagnostic | undefined {
  const diagnostic = safeDiagnostic(observed);
  const file = path.join(path.dirname(journal), "safety-diagnostics.json");
  try {
    const entries = rows.parse(readJsonFile(file, []));
    const found = entries.find(item => same(item, scope));
    if (found) return found.diagnostic;
    if (diagnostic) {
      const item = row.parse({ ...scope, observedAt: Date.now(), diagnostic });
      writeJsonFile(file, [...entries.slice(-255), item], { durable: true });
    }
  } catch { console.warn("[codex-im-gateway] safety diagnostics unavailable, existing file retained"); }
  return diagnostic;
}

type Audience = Scope & { projectId?: string; sender: string; actor: string; session: string };
type Ticket = { owner: Audience; fork: SafetyFork; expires: number; guard: () => void };
const options = z.array(safetyOptionSchema).min(1).max(3);

// IM never receives the device capability. A group can see the reply but
// only the controller who requested it can consume the single-use ticket.
export class SafetyTickets {
  private readonly tickets = new Map<string, Ticket>();
  constructor(private readonly now = Date.now) {}
  issue(owner: Audience, values: unknown, guard: () => void) {
    const list = options.safeParse(values).data;
    if (!list || new Set(list.map(item => item.id)).size !== list.length) return [];
    for (const [key, ticket] of this.tickets)
      if (ticket.expires <= this.now() || ticket.owner.sender === owner.sender && ticket.owner.actor === owner.actor)
        this.tickets.delete(key);
    return list.map(({ id, label }) => {
      const key = randomUUID();
      this.tickets.set(key, { owner, guard, expires: this.now() + 15 * 60_000,
        fork: { threadId: owner.threadId, turnId: owner.turnId, choiceId: id } });
      if (this.tickets.size > 256) this.tickets.delete(this.tickets.keys().next().value!);
      return { label, value: "/session safety " + key };
    });
  }
  redeem(owner: Audience, key: string, current: unknown): SafetyFork | undefined {
    const ticket = this.tickets.get(key);
    if (!ticket || ticket.expires <= this.now() || !same(ticket.owner, owner)
      || ticket.owner.projectId !== owner.projectId || ticket.owner.actor !== owner.actor || ticket.owner.sender !== owner.sender || ticket.owner.session !== owner.session
      || !options.safeParse(current).data?.some(item => item.id === ticket.fork.choiceId)) return;
    ticket.guard();
    for (const [id, item] of this.tickets) if (same(item.owner, owner)) this.tickets.delete(id);
    return ticket.fork;
  }
}
