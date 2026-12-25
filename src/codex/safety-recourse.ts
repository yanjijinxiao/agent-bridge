import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CodexThreadSnapshot } from "./backend.js";

// Only these identifiers may be persisted. A provider's free-form text, tool
// arguments, source message IDs and suggested prompts are not diagnostics.
const sources = {
  user_request: ["用户输入", "ordinary_message:user"],
  assistant_response: ["助手回复", "ordinary_message:assistant"],
  file_content: ["文件内容", "file_tool_call:assistant", "file_tool_result:tool"],
  web_search_result: ["网页内容", "web_tool_call:assistant", "web_tool_result:tool"],
  other_tool: ["其他工具", "other_tool_call:assistant", "other_tool_result:tool"]
};
const topics = {
  unauthorized_account_or_system_access: ["cyber", "账号或系统访问"],
  high_risk_cybersecurity_tools: ["cyber", "高风险网络安全工具"],
  sensitive_data_or_private_communications: ["cyber", "敏感数据或私人通信"],
  software_vulnerabilities_or_security_weaknesses: ["cyber", "软件漏洞或安全弱点"],
  risky_cybersecurity_activities: ["cyber", "网络安全风险"],
  biological_agent_access_and_safeguards: ["bio", "生物材料与防护"],
  biological_agent_growth_or_production: ["bio", "生物材料培养"],
  risky_biological_experimentation_or_modification: ["bio", "生物实验风险"],
  harmful_biological_exposure_or_release: ["bio", "生物暴露风险"],
  risky_biological_activities: ["bio", "生物安全风险"]
};
const keys = <T extends object>(values: T) => Object.keys(values) as [keyof T & string, ...(keyof T & string)[]];
export const safetyDiagnosticSchema = z.object({
  domain: z.enum(["cyber", "bio"]), source: z.enum(keys(sources)), topic: z.enum(keys(topics))
}).strict().refine(d => topics[d.topic][0] === d.domain);
export type SafetyDiagnostic = z.infer<typeof safetyDiagnosticSchema>;
export function safeDiagnostic(value: unknown): SafetyDiagnostic | undefined {
  return safetyDiagnosticSchema.safeParse(value).data;
}
export function safetyDescription(value: unknown): string {
  const d = safeDiagnostic(value);
  return d ? "Codex 安全检查未通过。来源类别为" + sources[d.source][0] + "，涉及" + topics[d.topic][1] + "。" : "";
}

const text = (n: number) => z.string().min(1).max(n).refine(s => !!s.trim() && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s));
const wire = z.object({
  schema_version: z.literal(1), domain: z.enum(["cyber", "bio"]), source: z.enum(keys(sources)), topic: z.enum(keys(topics)),
  source_message: z.object({ id: text(256), kind: text(48), role: text(16) }).strict(),
  suggestions: z.array(z.object({ label: text(80), prompt_text: text(2000) }).strict()).length(3)
}).strict();
// No channel syntax or active markup in a public button. The actual native
// rewrite stays on the device and is never supplied by the IM command.
export const safetyOptionSchema = z.object({ id: z.string().uuid(), label: text(80)
  .refine(label => /^[\p{L}\p{N} \p{M}.,，。？?!、()（）:：'’—-]+$/u.test(label)
    && !/enable daybreak|(?:token|password|secret|api.?key)\s*[:：]|[\w-]{32}/i.test(label)) }).strict();
export type SafetyOption = z.infer<typeof safetyOptionSchema>;
export const safetyForkSchema = z.object({ threadId: text(512), turnId: text(512), choiceId: z.string().uuid() }).strict();
export type SafetyFork = z.infer<typeof safetyForkSchema>;
type Choice = SafetyOption & { prompt: string };
type Entry = { turnId: string; expires: number; diagnostic: SafetyDiagnostic; choices: Choice[]; confirmed: boolean };
const ttl = 15 * 60_000;
function boundedSet<T>(map: Map<string, T>, key: string, value: T) {
  map.set(key, value);
  if (map.size > 64) map.delete(map.keys().next().value!);
}

export function nativeSafetyDomain(error: unknown) {
  const e = error as {codexErrorInfo?: unknown; codex_error_info?: unknown; message?: unknown} | undefined;
  const info = e?.codexErrorInfo ?? e?.codex_error_info;
  const code = typeof info === "string" ? info.replace(/[_-]/g, "").toLowerCase() : "";
  if (code === "cyberpolicy") return "cyber";
  if (code === "biopolicy" || !info && typeof e?.message === "string" && /^This content was flagged for possible biological risk\./i.test(e.message)) return "bio";
  return undefined;
}

/** One instance per App Server owner. Only a matching terminal error can
 * publish an explanation. Read-only snapshot connections cannot mint options. */
export class SafetyRecourse {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, { choice: Choice; expires: number; previous?: string; projectId?: string }>();
  constructor(private readonly now = Date.now) {}
  private expiry?: NodeJS.Timeout;
  // Remove the private text even on a completely idle device. The fixed
  // classification can stay in the bounded map for subsequent observation.
  private expire(): void {
    clearTimeout(this.expiry);
    let next = Infinity;
    const now = this.now();
    for (const row of this.entries.values()) {
      if (row.expires <= now) row.choices = [];
      else if (row.choices.length) next = Math.min(next, row.expires);
    }
    for (const [id, row] of this.pending) {
      if (row.expires <= now) this.pending.delete(id);
      else next = Math.min(next, row.expires);
    }
    this.expiry = Number.isFinite(next) ? setTimeout(() => this.expire(), next - now).unref() : undefined;
  }
  clear(): void { clearTimeout(this.expiry); this.entries.clear(); this.pending.clear(); }
  started(threadId: string, turnId: string): void {
    if (this.entries.get(threadId)?.turnId !== turnId) this.entries.delete(threadId);
    this.pending.delete(threadId);
  }
  observe(threadId: string, turnId: string, metadata: unknown): void {
    if (this.entries.get(threadId)?.turnId === turnId) return;
    const recourse = wire.safeParse((metadata as {safety_recourse?: unknown})?.safety_recourse).data;
    if (!recourse) return;
    const { domain, source, topic, source_message: message, suggestions } = recourse;
    const diagnostic = safeDiagnostic({ domain, source, topic });
    if (!diagnostic || !sources[source].slice(1).includes(message.kind + ":" + message.role)) return;
    const choices: Choice[] = [];
    const prompts = new Set<string>();
    for (const s of suggestions) {
      const label = s.label.trim(), prompt = s.prompt_text.trim();
      if (prompts.has(prompt)) return;
      prompts.add(prompt);
      const option = safetyOptionSchema.safeParse({ id: randomUUID(), label }).data;
      if (!option || suggestions.filter(v => v.label.trim().toLowerCase() === label.toLowerCase()).length !== 1
        || Buffer.byteLength(prompt) > 1000 || /^[!\/]|[$<>]|plugin:\/\/|app:\/\/|codex-im-gateway-actions|send_user_message_question_reply/i.test(prompt)) continue;
      choices.push({ ...option, prompt });
    }
    boundedSet(this.entries, threadId, { turnId, diagnostic, choices, expires: this.now() + ttl, confirmed: false });
    this.expire();
  }
  finish(threadId: string, turnId: string, error: unknown): SafetyDiagnostic | undefined {
    const e = this.entries.get(threadId);
    if (!e || e.turnId !== turnId) return;
    if (nativeSafetyDomain(error) !== e.diagnostic.domain) { this.entries.delete(threadId); return; }
    e.confirmed = true;
    return e.diagnostic;
  }
  private current(threadId: string, turnId: string) {
    const e = this.entries.get(threadId);
    if (!e?.confirmed || e.turnId !== turnId) return;
    if (e.expires <= this.now()) e.choices = [];
    return e;
  }
  decorate(snapshot: CodexThreadSnapshot): void {
    const { threadId, lastTurnFailure: failure } = snapshot.state;
    delete snapshot.safetyOptions;
    const tail = snapshot.turns.at(-1);
    if (!failure || failure.code !== "safety-blocked" || tail?.status !== "failed" || failure.turnId !== tail.id) return;
    const e = this.current(threadId, failure.turnId);
    if (!e) return;
    failure.safety = e.diagnostic;
    if (e.choices.length) snapshot.safetyOptions = e.choices.map(({ id, label }) => ({ id, label }));
  }
  consume(fork: SafetyFork): Choice {
    const e = this.current(fork.threadId, fork.turnId);
    const choice = e?.choices.find(c => c.id === fork.choiceId);
    if (!e || !choice) throw Error("No current safety choice");
    e.choices = [];
    return choice;
  }
  attach(threadId: string, choice: Choice, previous?: string, projectId?: string): void {
    boundedSet(this.pending, threadId, { choice, previous, projectId, expires: this.now() + ttl });
    this.expire();
  }
  assertPending(threadId: string, choiceId: string): void {
    const e = this.pending.get(threadId);
    if (!e || e.choice.id !== choiceId || e.expires <= this.now()) throw Error("Invalid safety continuation");
  }
  take(threadId: string, choiceId: string, previous?: string, projectId?: string): string {
    const e = this.pending.get(threadId);
    if (!e || e.choice.id !== choiceId || e.expires <= this.now() || e.previous !== previous || e.projectId !== projectId) throw Error("Invalid safety continuation");
    this.pending.delete(threadId);
    return e.choice.prompt;
  }
}
