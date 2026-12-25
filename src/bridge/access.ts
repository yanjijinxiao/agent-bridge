import { bindingRecipient } from "../channels/conversation-binding.js";
import { admissionActorSpellings } from "../channels/admission-identity.js";

export type AccessDecision =
  | { allowed: true; message: string }
  | { allowed: false; message: string };

export type SessionRole = "viewer" | "participant" | "controller";
const ROLE_LEVEL: Record<SessionRole, number> = { viewer: 0, participant: 1, controller: 2 };
export function roleAllows(actual: SessionRole, required: SessionRole): boolean {
  return ROLE_LEVEL[actual] >= ROLE_LEVEL[required];
}

export function requiredCommandRole(name: string, arg = ""): SessionRole {
  if (name === "connect" && (!arg.trim() || /^use(?:\s|$)/i.test(arg.trim()))) return "viewer";
  if (["share", "join"].includes(name)) return "viewer"; // Ownership is checked on the Connector.
  if (name === "inbox") return /^(?:retry|cancel)(?:\s|$)/.test(arg.trim()) ? "participant" : "viewer";
  if (name === "follow" && arg.trim() === "primary") return "controller";
  if (name === "session" && /^safety(?:\s|$)/i.test(arg.trim())) return "controller";
  if (name === "session" && /^detail(?:\s|$)/i.test(arg.trim())) return "viewer";
  if (["stop", "approve", "reject"].includes(name)) return "controller";
  if (name === "role") return arg.trim() ? "controller" : "viewer";
  if (name === "project" && /^(?:add|a|rename|rn|delete|d)\b/i.test(arg)) return "controller";
  if (["help", "status", "balance", "sessions", "history", "ide"].includes(name)) return "viewer";
  if (name === "queue" && (!arg.trim() || arg.trim() === "list")) return "viewer";
  if (["project", "session", "model", "effort", "goal", "mode", "policy", "follow"].includes(name) && !arg.trim()) return "viewer";
  return "participant";
}

export type AccessControllerOptions = {
  channel?: string;
  allowedSenderIds?: string[];
  pairedSenderIds?: string[];
};

export class AccessController {
  private readonly configuredAllowlist: Set<string>;
  private readonly pairedSenderIds: Set<string>;

  constructor(private readonly options: AccessControllerOptions = {}) {
    this.configuredAllowlist = new Set(options.allowedSenderIds ?? []);
    this.pairedSenderIds = new Set(options.pairedSenderIds ?? []);
  }

  isAllowed(senderId: string): boolean {
    return this.isConfigured(senderId) || this.isPaired(senderId);
  }

  isConversationAllowed(id: string): boolean {
    return this.configuredAllowlist.has(id) || this.pairedSenderIds.has(id);
  }

  isPaired(id: string): boolean {
    return admissionActorSpellings(this.options.channel, id).some(key => this.pairedSenderIds.has(key));
  }

  isConfigured(id: string): boolean {
    return admissionActorSpellings(this.options.channel, id).some(key => this.configuredAllowlist.has(key));
  }

  requireAccess(senderId: string, conversationId: string = senderId): AccessDecision {
    // A conversation ID in the allowlist is an explicit group-wide ACL. Otherwise,
    // the individual actor must be allowed; card callbacks never inherit authority
    // merely because their reply target is a chat.
    conversationId = bindingRecipient(conversationId);
    if (this.isAllowed(senderId) || this.isConversationAllowed(conversationId)) {
      return { allowed: true, message: "sender is allowed" };
    }

    return {
      allowed: false,
      message: `Access denied. Open the Codex IM Gateway management page and allow actor ${senderId} or conversation ${conversationId}`
    };
  }

  allow(senderId: string): void {
    if (!this.isPaired(senderId)) this.pairedSenderIds.add(senderId);
  }

  remove(senderId: string): void {
    for (const id of admissionActorSpellings(this.options.channel, senderId)) {
      this.pairedSenderIds.delete(id);
      this.configuredAllowlist.delete(id);
    }
  }

  listPairedSenderIds(): string[] {
    return [...this.pairedSenderIds].sort();
  }
}
