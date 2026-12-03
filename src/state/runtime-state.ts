import { bindingMember, bindingRecipient } from "../channels/conversation-binding.js";
import { admissionActorSpellings } from "../channels/admission-identity.js";
import crypto from "node:crypto";
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";

import type { PeerPrincipal } from "../peer/context.js";
import type { ProjectInteractionMode } from "../channels/channel-mode-settings.js";

import { readJsonObjectFile, isJsonObject, writeJsonFile } from "./json-store.js";
import type { StatePaths } from "./paths.js";
import { DEFAULT_SESSION_PAGE_SIZE, isSessionPageSize } from "./session-list-settings.js";
import { bindingExpiry, normalizeBindingActivity, idleDays, validIdleDays, type BindingActivity, type BindingExpiry } from "./binding-expiry.js";

export type ManagedSession = {
  id: string;
  senderId: string;
  title: string;
  workspace: string;
  /** A terminal may have no observed cwd. Empty workspace is then absence,
   * never path.resolve("") or authority over the Gateway working directory. */
  workspaceState?: "unknown";
  projectId?: string;
  /** Explicit absence and an unconfirmed native membership are different facts. */
  projectBinding?: "none" | "unknown";
  hostId?: string;
  mode?: "session" | "qa";
  knowledgeBaseId?: string;
  threadId?: string;
  /** Topology generation; human activity has a separate expiry generation. */
  executionGeneration?: string;
  /** Immutable provenance for card headings. */
  createdByFirstContact?: true;
  explicitlySelected?: true;
  lastPromptPreview?: string;
  /** Legacy migration input only; normalize removes these native-owned settings. */
  model?: string;
  effort?: string;
  collaborationMode?: "default" | "plan";
  streamReplies?: boolean;
  follow?: boolean;
  /** Detaching suspends delivery without discarding the user's follow preference. */
  followBeforeDetach?: boolean;
  activeMessagePolicy?: "ask" | "steer" | "queue";
  createdAt: string;
  updatedAt: string;
};

export type ManagedProject = {
  id: string;
  name: string;
  workspace: string;
  rootPaths?: readonly string[];
  sourceProjectId?: string;
  projectKind?: "local" | "remote";
  hostId?: string;
  knowledgeBaseId?: string;
  notifications?: ProjectNotificationTarget[];
  createdAt: string;
  updatedAt: string;
};

export type ManagedKnowledgeBase = {
  id: string;
  name: string;
  rootPath: string;
  engineRoot?: string;
  stateDir?: string;
  createdAt: string;
  updatedAt: string;
};

export type { ProjectInteractionMode } from "../channels/channel-mode-settings.js";

export type ProjectNotificationTarget = {
  accountId: string;
  recipientId: string;
  enabled: boolean;
};

export type SessionRuntimeOverrides = {
  model?: string | null;
  effort?: string | null;
  streamReplies?: boolean | null;
};

/** Compare the exact edge shown by a client, not just a thread or directory. */
export type SessionBindingTarget = { conversationId: string; hostId: string; threadId: string | null };
export class SessionBindingConflictError extends Error {
  constructor() { super("绑定已改变，请刷新后确认要解绑的 IM 对话与 session。"); }
}

const connectorSelectionKey = (principal: PeerPrincipal) => JSON.stringify([principal.accountId, principal.conversationId, principal.actorId]);

export type RuntimeState = {
  approvalSequence: number;
  sessionPageSizes: Record<string, number>;
  /** Personal catalog and unbound first-contact preference. Bound input follows its thread. */
  connectorSelections: Record<string, { hostId: string; revision: string }>;
  /** Keep reset generations separate so older readers still see no selected device. */
  connectorResetRevisions?: Record<string, string>;
  conversationRoles: Record<string, Record<string, "viewer" | "participant" | "controller">>;
  pairedSenderIds: string[];
  lastActiveSenderId?: string;
  lastActiveActorId?: string;
  lastAuthorizedSenderId?: string;
  lastAuthorizedActorId?: string;
  authorizedConversationsByActor: Record<string, string>;
  syncKey?: string;
  processedMessageIds: string[];
  contextTokens: Record<string, string>;
  firstContacts?: Record<string, { id: string; hostId: string; actorId: string; selectionRevision?: string }>;
  sessions: ManagedSession[];
  projects: ManagedProject[];
  knowledgeBases: ManagedKnowledgeBase[];
  activeSessionIds: Record<string, string>;
  activeQaSessionIds: Record<string, string>;
  activeProjectIds: Record<string, string>;
  /** An explicit /unbind or /leave survives restarts and project selection. */
  detachedSessionSenders: string[];
  /** Activity/policy only; activeSessionIds/activeQaSessionIds still own bindings. */
  bindingActivity: Record<string, BindingActivity>;
  interactionModes: Record<string, ProjectInteractionMode>;
  pendingDeliveries: Array<{
    id: string;
    senderId: string;
    text: string;
    createdAt: string;
  }>;
};

export function emptyRuntimeState(): RuntimeState {
  return {
    approvalSequence: 0,
    sessionPageSizes: {},
    connectorSelections: {},
    conversationRoles: {},
    pairedSenderIds: [],
    authorizedConversationsByActor: {},
    processedMessageIds: [],
    contextTokens: {},
    sessions: [],
    projects: [],
    knowledgeBases: [],
    activeSessionIds: {},
    activeQaSessionIds: {},
    activeProjectIds: {},
    detachedSessionSenders: [],
    bindingActivity: {},
    interactionModes: {},
    pendingDeliveries: []
  };
}

export class RuntimeStateStore {
  private state!: RuntimeState;
  private revision?: string;

  constructor(private readonly paths: StatePaths) {
    this.refresh();
  }

  /** Reconcile external administrative edits without constructing another writer. */
  refresh(): void { this.reload(true); }

  private reload(persistMigration: boolean): void {
    const revision = stateRevision(this.paths.statePath);
    if (this.state && revision === this.revision) return;
    if (this.state && this.revision && !revision) throw Error("账号状态文件丢失，未初始化为空状态。");
    const loaded = readJsonObjectFile<Partial<RuntimeState>>(this.paths.statePath, {});
    // Missing fields in older schemas acquire defaults below. A present field
    // with a different container type must never migrate into an empty table.
    for (const key of ["activeSessionIds", "activeQaSessionIds", "activeProjectIds", "contextTokens", "conversationRoles",
      "sessionPageSizes", "connectorSelections", "authorizedConversationsByActor", "bindingActivity", "interactionModes", "firstContacts", "connectorResetRevisions"] as const) {
      if (loaded[key] !== undefined && !isJsonObject(loaded[key])) throw new Error(`Invalid runtime ${key}; original state preserved`);
    }
    for (const key of ["sessions", "projects", "knowledgeBases", "pairedSenderIds",
      "processedMessageIds", "detachedSessionSenders", "pendingDeliveries"] as const) {
      if (loaded[key] !== undefined && !Array.isArray(loaded[key])) throw new Error(`Invalid runtime ${key}; original state preserved`);
    }
    if (loaded.connectorResetRevisions && Object.entries(loaded.connectorResetRevisions).some(([key, rev]) =>
      !validConnectorSelectionKey(key) || typeof rev !== "string" || !rev)) throw Error("Invalid Connector reset revision; original state preserved");
    const before = structuredClone(loaded);
    const normalized = normalizeRuntimeState(loaded);
    // Failed normalization must not acknowledge the new file revision.
    this.state = normalized;
    this.revision = revision;
    for (const sender of new Set([...Object.keys(this.state.activeSessionIds), ...Object.keys(this.state.activeQaSessionIds)])) {
      const bound = this.getBoundSession(sender);
      // The selected native edge owns its project projection. Repair legacy
      // context drift without selecting a session or reviving detached chats.
      if (bound?.projectId) this.state.activeProjectIds[sender] = bound.projectId;
      else if (bound?.projectBinding) delete this.state.activeProjectIds[sender];
      if (bound && (!this.state.bindingActivity[sender] || this.state.bindingActivity[sender].endedAt)) {
        this.renewBindingActivity(sender);
      }
    }
    // Persist actual initialization/migration, never a no-op read.
    if (persistMigration && !isDeepStrictEqual(this.snapshot, before)) this.save();
  }

  get snapshot(): RuntimeState {
    return structuredClone(this.state);
  }

  allocateApprovalId(): string {
    this.state.approvalSequence += 1;
    this.save();
    return `A${this.state.approvalSequence}`;
  }

  getSessionPageSize(conversationId: string, actorId: string): number {
    return this.state.sessionPageSizes[JSON.stringify([conversationId, actorId])] ?? DEFAULT_SESSION_PAGE_SIZE;
  }

  getConnectorSelection(principal: PeerPrincipal): { hostId?: string; revision: string } | undefined {
    const key = connectorSelectionKey(principal);
    const selected = this.state.connectorSelections[key];
    if (selected) return { ...selected };
    const revision = this.state.connectorResetRevisions?.[key];
    return revision ? { revision } : undefined;
  }

  setConnectorSelection(principal: PeerPrincipal, hostId: string): void {
    if (hostId !== "local" && !/^(peer|remote-ssh-discovered):\S+$/.test(hostId)) throw new Error("Invalid Connector selection");
    const key = connectorSelectionKey(principal);
    this.state.connectorSelections[key] = { hostId, revision: crypto.randomUUID() };
    if (this.state.connectorResetRevisions) delete this.state.connectorResetRevisions[key];
    this.save();
  }

  setSessionPageSize(conversationId: string, actorId: string, size: number): void {
    if (!isSessionPageSize(size)) throw new Error("Invalid session page size");
    this.state.sessionPageSizes[JSON.stringify([conversationId, actorId])] = size;
    this.save();
  }

  get controlJournalPath(): string { return path.join(this.paths.runtimeDir, "session-controls.json"); }
  get approvalJournalPath(): string { return path.join(path.dirname(this.paths.statePath), "approvals.json"); }

  /** Shared by all IM accounts and backends, never stored in Codex's database. */
  get sessionPurposeRegistryPath(): string { return path.join(this.paths.root, "session-purposes.json"); }

  /** Account-local durable workspaces, separate from credentials and registered projects. */
  get standaloneWorkspacesDir(): string { return path.join(path.dirname(this.paths.statePath), "workspaces", "standalone"); }

  roleFor(conversationId: string, actorId: string, channel?: string): "viewer" | "participant" | "controller" | undefined {
    const roles = this.state.conversationRoles[bindingRecipient(conversationId)];
    if (!roles) return undefined;
    const values = admissionActorSpellings(channel, actorId).filter(id => Object.hasOwn(roles, id)).map(id => roles[id]);
    // A historical explicit restriction must still win over the controller
    // default when an imported staff ID matches the new personal ACL.
    return (["viewer", "participant", "controller"] as const).find(role => values.includes(role));
  }

  setRole(conversationId: string, actorId: string, role: "viewer" | "participant" | "controller", channel?: string): void {
    conversationId = bindingRecipient(conversationId);
    if (!Object.hasOwn(this.state.conversationRoles, conversationId)) {
      Object.defineProperty(this.state.conversationRoles, conversationId, { value: {}, enumerable: true, writable: true, configurable: true });
    }
    const roles = this.state.conversationRoles[conversationId];
    for (const spelling of admissionActorSpellings(channel, actorId)) delete roles[spelling];
    Object.defineProperty(roles, actorId, { value: role, enumerable: true, configurable: true, writable: true });
    this.save();
  }

  setSessionFollow(sessionId: string, follow: boolean): void {
    const session = this.mutableSession(sessionId);
    session.follow = follow;
    delete session.followBeforeDetach;
    this.save();
  }

  setActiveMessagePolicy(sessionId: string, policy: "ask" | "steer" | "queue"): void {
    this.mutableSession(sessionId).activeMessagePolicy = policy;
    this.save();
  }

  /** Reserve once before native creation. Connector operation receipts use this
   * id after a crash, including a crash before the local binding was committed. */
  reserveFirstContact(address: string, hostId: string, actorId: string, selectionRevision?: string) {
    const reservations = this.state.firstContacts ??= {};
    const prior = Object.hasOwn(reservations, address) ? reservations[address] : undefined;
    if (prior?.hostId === hostId && prior.selectionRevision === selectionRevision) return { ...prior };
    const reservation = { id: crypto.randomUUID(), hostId, actorId, ...(selectionRevision && { selectionRevision }) };
    Object.defineProperty(reservations, address, { value: reservation, enumerable: true, configurable: true, writable: true });
    try { this.save(); }
    catch (error) {
      // save() reloads existing files after conflicts. On a first write there
      // may be no durable state to reload, so undo this pending reservation.
      if (this.state.firstContacts === reservations) {
        if (prior) reservations[address] = prior;
        else delete reservations[address];
      }
      throw error;
    }
    return { ...reservation };
  }

  firstContactReservation(address: string) {
    const records = this.state.firstContacts;
    return records && Object.hasOwn(records, address) ? { ...records[address] } : undefined;
  }

  /** An explicit IM leave retires the binding and only the issuing actor's
   * device preference in the same write, even if the chat is already detached. */
  leaveConversation(senderId: string, principal: PeerPrincipal): void {
    const key = connectorSelectionKey(principal);
    const member = bindingMember(senderId);
    if (principal.conversationId !== (member?.chat ?? senderId) || member && principal.actorId !== member.actor)
      throw Error("Connector reset principal does not match binding");
    this.detachSessionSelection(senderId, "manual");
    delete this.state.connectorSelections[key];
    (this.state.connectorResetRevisions ??= {})[key] = crypto.randomUUID();
    this.save();
  }

  leaveSession(senderId: string, reason: "manual" | "idle" = "manual"): void {
    this.detachSessionSelection(senderId, reason);
    this.save();
  }

  private detachSessionSelection(senderId: string, reason: "manual" | "idle"): void {
    if (this.state.firstContacts) delete this.state.firstContacts[senderId];
    const endedSessionId = this.getBoundSession(senderId)?.id;
    for (const session of [this.mutableActiveSession(senderId), this.mutableActiveQaSession(senderId)]) {
      if (session) {
        session.executionGeneration = crypto.randomUUID();
        session.followBeforeDetach ??= session.follow !== false;
        session.follow = false;
      }
    }
    delete this.state.activeSessionIds[senderId];
    delete this.state.activeQaSessionIds[senderId];
    this.state.detachedSessionSenders = [...new Set([...this.state.detachedSessionSenders, senderId])];
    const activity = this.state.bindingActivity[senderId];
    if (activity) Object.assign(activity, { generation: crypto.randomUUID(), endedAt: new Date().toISOString(), endedReason: reason, endedSessionId });
  }

  isSessionDetached(senderId: string): boolean {
    return this.state.detachedSessionSenders.includes(senderId);
  }

  getBoundSession(senderId: string): ManagedSession | undefined {
    if (this.isSessionDetached(senderId)) return undefined;
    const session = this.getInteractionMode(senderId) === "qa"
      ? this.getActiveQaSession(senderId) : this.getActiveSession(senderId);
    return session && (session.projectId ? Boolean(this.getProject(session.projectId)) : Boolean(session.projectBinding)) ? session : undefined;
  }

  sessionBindingTarget(session: ManagedSession): SessionBindingTarget {
    return { conversationId: session.senderId,
      hostId: session.hostId ?? this.getProject(session.projectId ?? "")?.hostId ?? "local",
      threadId: session.threadId ?? null };
  }

  unbindSession(sessionId: string, expected: SessionBindingTarget, reason: "manual" | "idle" = "manual"): { session: ManagedSession; changed: boolean } {
    const session = this.mutableSession(sessionId);
    const target = this.sessionBindingTarget(session);
    if (target.conversationId !== expected.conversationId || target.hostId !== expected.hostId || target.threadId !== expected.threadId) {
      throw new SessionBindingConflictError();
    }
    const bound = this.getBoundSession(session.senderId);
    if (bound && bound.id !== session.id) throw new SessionBindingConflictError();
    // An already detached edge is idempotent. Never detach a replacement.
    const selected = this.state.activeSessionIds[session.senderId] === session.id
      || this.state.activeQaSessionIds[session.senderId] === session.id;
    if (!selected) return { session: structuredClone(session), changed: false };
    this.leaveSession(session.senderId, reason);
    return { session: structuredClone(session), changed: true };
  }

  private renewBindingActivity(senderId: string, now = Date.now()): void {
    const previous = this.state.bindingActivity[senderId];
    Object.defineProperty(this.state.bindingActivity, senderId, { enumerable: true, configurable: true, writable: true,
      value: { generation: crypto.randomUUID(), baselineAt: new Date(now).toISOString(),
        ...(previous?.lastHumanAt ? { lastHumanAt: previous.lastHumanAt } : {}),
        ...(previous?.idleDays !== undefined ? { idleDays: previous.idleDays } : {}),
        ...(previous?.policyBasisDays !== undefined ? { policyBasisDays: previous.policyBasisDays } : {}) } });
  }

  recordBindingHumanActivity(senderId: string, now = Date.now()): void {
    if (!this.getBoundSession(senderId)) return;
    if (!this.state.bindingActivity[senderId]) this.renewBindingActivity(senderId, now);
    const activity = this.state.bindingActivity[senderId];
    activity.lastHumanAt = new Date(Math.max(now, Date.parse(activity.lastHumanAt ?? activity.baselineAt))).toISOString();
    activity.generation = crypto.randomUUID(); this.save();
  }

  /** Apply a changed policy with a full grace period, including across restart. */
  prepareBindingExpiry(defaultDays: number, now = Date.now()): void {
    let changed = false;
    for (const [sender, activity] of Object.entries(this.state.bindingActivity)) {
      if (!this.getBoundSession(sender)) continue;
      const days = activity.idleDays ?? idleDays(defaultDays);
      if (activity.policyBasisDays === days) continue;
      activity.policyBasisDays = days; activity.baselineAt = new Date(now).toISOString();
      activity.generation = crypto.randomUUID(); changed = true;
    }
    if (changed) this.save();
  }

  getBindingExpiry(senderId: string, defaultDays: number, now = Date.now()): BindingExpiry | undefined {
    const activity = this.state.bindingActivity[senderId];
    return activity && bindingExpiry(structuredClone(activity), Boolean(this.getBoundSession(senderId)), defaultDays, now);
  }

  selectedConversationSessions(senderId: string): ManagedSession[] {
    if (this.isSessionDetached(senderId)) return [];
    return [this.getActiveSession(senderId), this.getActiveQaSession(senderId)].filter((session): session is ManagedSession => Boolean(session));
  }

  setBindingIdleDays(sessionId: string, expected: SessionBindingTarget & { generation: string }, days: number | null, defaultDays: number): void {
    if (days !== null && !validIdleDays(days)) throw new Error("自动解绑期限必须是 0–3650 的整数天数。");
    const session = this.state.sessions.find(item => item.id === sessionId);
    if (!session) throw new SessionBindingConflictError();
    const target = this.sessionBindingTarget(session);
    const activity = this.state.bindingActivity[session.senderId];
    if (this.getBoundSession(session.senderId)?.id !== sessionId || !activity || activity.generation !== expected.generation
      || target.conversationId !== expected.conversationId || target.hostId !== expected.hostId || target.threadId !== expected.threadId) throw new SessionBindingConflictError();
    if (days === null) delete activity.idleDays; else activity.idleDays = days;
    activity.policyBasisDays = days ?? idleDays(defaultDays); activity.baselineAt = new Date().toISOString();
    activity.generation = crypto.randomUUID(); this.save();
  }

  expireBinding(sessionId: string, expected: SessionBindingTarget & { generation: string }, defaultDays: number, now = Date.now()): boolean {
    const session = this.getSession(sessionId);
    if (!session || this.getBoundSession(session.senderId)?.id !== sessionId) return false;
    const expiry = this.getBindingExpiry(session.senderId, defaultDays, now);
    if (!expiry || expiry.generation !== expected.generation || expiry.status !== "due") return false;
    return this.unbindSession(sessionId, expected, "idle").changed;
  }

  save(): void {
    if (stateRevision(this.paths.statePath) !== this.revision) {
      this.refresh();
      throw new Error("账号状态已被其他写入者修改，本次旧快照未保存；请刷新后重试。");
    }
    try { writeJsonFile(this.paths.statePath, this.state); }
    catch (error) {
      // A failed commit must not leave the live owner advertising an unsaved mutation.
      if (this.revision) { this.revision = undefined; this.reload(false); }
      throw error;
    }
    this.revision = stateRevision(this.paths.statePath);
  }

  listPairedSenderIds(): string[] {
    return [...new Set(this.state.pairedSenderIds)].sort();
  }

  setPairedSenderIds(senderIds: string[]): void {
    this.state.pairedSenderIds = [...new Set(senderIds)].sort();
    this.save();
  }

  rememberContextToken(senderId: string, token: string): void {
    this.state.contextTokens[senderId] = token;
    this.state.lastActiveSenderId = senderId;
    this.save();
  }

  getContextToken(senderId: string): string | undefined {
    return this.state.contextTokens[senderId];
  }

  getLastActiveSenderId(): string | undefined {
    return this.state.lastActiveSenderId;
  }

  rememberChannelIdentity(actorId: string, conversationId: string, authorized: boolean): void {
    if (!actorId || !conversationId) return;
    this.state.lastActiveActorId = actorId;
    this.state.lastActiveSenderId = conversationId;
    if (authorized) {
      this.state.lastAuthorizedActorId = actorId;
      this.state.lastAuthorizedSenderId = conversationId;
      this.state.authorizedConversationsByActor[actorId] = conversationId;
    }
    this.save();
  }

  getAuthorizedConversation(actorId: string): string | undefined {
    const linkedConversation = this.state.authorizedConversationsByActor[actorId];
    if (linkedConversation) return linkedConversation;
    if (this.state.lastAuthorizedActorId === actorId) {
      return this.state.lastAuthorizedSenderId;
    }
    return undefined;
  }

  getLastActiveActorId(): string | undefined {
    return this.state.lastActiveActorId;
  }

  getLastAuthorizedSenderId(): string | undefined {
    return this.state.lastAuthorizedSenderId;
  }

  getLastAuthorizedActorId(): string | undefined {
    return this.state.lastAuthorizedActorId;
  }

  getSyncKey(): string | undefined {
    return this.state.syncKey;
  }

  setSyncKey(syncKey: string): void {
    if (!syncKey || this.state.syncKey === syncKey) {
      return;
    }
    this.state.syncKey = syncKey;
    this.save();
  }

  claimProcessedMessage(messageId: string): boolean {
    const id = messageId.trim();
    if (!id || this.state.processedMessageIds.includes(id)) {
      return false;
    }
    this.state.processedMessageIds.push(id);
    this.state.processedMessageIds = this.state.processedMessageIds.slice(-1_000);
    this.save();
    return true;
  }

  setWorkspace(senderId: string, workspace: string): void {
    this.ensureActiveSession(senderId, workspace);
    const session = this.mutableActiveSession(senderId)!;
    const resolvedWorkspace = path.resolve(workspace);
    const project = this.projectForWorkspace(resolvedWorkspace);
    session.workspace = resolvedWorkspace;
    delete session.workspaceState;
    session.projectId = project.id;
    delete session.threadId;
    session.updatedAt = new Date().toISOString();
    this.save();
  }

  getWorkspace(senderId: string): string | undefined {
    return this.getActiveSession(senderId)?.workspace;
  }

  setThread(senderId: string, threadId: string): void {
    const session = this.mutableActiveSession(senderId);
    if (!session) {
      throw new Error(`No active session for sender: ${senderId}`);
    }
    if (threadId) {
      session.threadId = threadId;
    } else {
      delete session.threadId;
    }
    session.updatedAt = new Date().toISOString();
    this.save();
  }

  getThread(senderId: string): string | undefined {
    return this.getActiveSession(senderId)?.threadId;
  }

  /** Compatibility clearing only; new settings must go through App Server. */
  setModelOverride(senderId: string, model?: string): void {
    const session = this.mutableActiveSession(senderId);
    if (!session) throw new Error(`No active session for sender: ${senderId}`);
    this.updateSessionRuntime(session.id, { model: model ?? null });
  }

  setEffortOverride(senderId: string, effort?: string): void {
    const session = this.mutableActiveSession(senderId);
    if (!session) throw new Error(`No active session for sender: ${senderId}`);
    this.updateSessionRuntime(session.id, { effort: effort ?? null });
  }

  setStreamRepliesOverride(senderId: string, streamReplies?: boolean): void {
    const session = this.mutableActiveSession(senderId);
    if (!session) {
      throw new Error(`No active session for sender: ${senderId}`);
    }
    if (typeof streamReplies === "boolean") {
      session.streamReplies = streamReplies;
    } else {
      delete session.streamReplies;
    }
    session.updatedAt = new Date().toISOString();
    this.save();
  }

  setSessionCollaborationMode(sessionId: string, mode: "default" | "plan"): ManagedSession {
    const session = this.mutableSession(sessionId);
    if (mode === "plan") throw new Error("Execution settings must be updated through the native App Server");
    delete session.collaborationMode;
    session.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(session);
  }

  listSessions(): ManagedSession[] {
    return structuredClone(this.state.sessions)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  listProjects(): ManagedProject[] {
    return structuredClone(this.state.projects)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getProject(projectId: string): ManagedProject | undefined {
    const project = this.state.projects.find((candidate) => candidate.id === projectId);
    return project ? structuredClone(project) : undefined;
  }

  listKnowledgeBases(): ManagedKnowledgeBase[] {
    return structuredClone(this.state.knowledgeBases)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  createKnowledgeBase(
    name: string,
    rootPath: string,
    options: { engineRoot?: string; stateDir?: string } = {}
  ): ManagedKnowledgeBase {
    const resolvedRoot = path.resolve(rootPath);
    const existing = this.state.knowledgeBases.find((item) => item.rootPath === resolvedRoot);
    if (existing) {
      throw new Error(`Knowledge base root already exists: ${resolvedRoot}`);
    }
    const now = new Date().toISOString();
    const knowledgeBase: ManagedKnowledgeBase = {
      id: crypto.randomUUID(),
      name: cleanProjectName(name),
      rootPath: resolvedRoot,
      ...(options.engineRoot ? { engineRoot: path.resolve(options.engineRoot) } : {}),
      ...(options.stateDir ? { stateDir: path.resolve(options.stateDir) } : {}),
      createdAt: now,
      updatedAt: now
    };
    this.state.knowledgeBases.push(knowledgeBase);
    this.save();
    return structuredClone(knowledgeBase);
  }

  updateKnowledgeBase(
    knowledgeBaseId: string,
    input: { name?: string; rootPath?: string; engineRoot?: string | null; stateDir?: string | null }
  ): ManagedKnowledgeBase {
    const knowledgeBase = { ...this.mutableKnowledgeBase(knowledgeBaseId) };
    if (input.name !== undefined) knowledgeBase.name = cleanProjectName(input.name);
    if (input.rootPath !== undefined) {
      const resolvedRoot = path.resolve(input.rootPath);
      const duplicate = this.state.knowledgeBases.some((item) => (
        item.id !== knowledgeBaseId && item.rootPath === resolvedRoot
      ));
      if (duplicate) throw new Error(`Knowledge base root already exists: ${resolvedRoot}`);
      knowledgeBase.rootPath = resolvedRoot;
    }
    if (input.engineRoot !== undefined) {
      if (input.engineRoot) knowledgeBase.engineRoot = path.resolve(input.engineRoot);
      else delete knowledgeBase.engineRoot;
    }
    if (input.stateDir !== undefined) {
      if (input.stateDir) knowledgeBase.stateDir = path.resolve(input.stateDir);
      else delete knowledgeBase.stateDir;
    }
    knowledgeBase.updatedAt = new Date().toISOString();
    this.state.knowledgeBases = this.state.knowledgeBases.map(item => item.id === knowledgeBaseId ? knowledgeBase : item);
    this.save();
    return structuredClone(knowledgeBase);
  }

  deleteKnowledgeBase(knowledgeBaseId: string): void {
    this.mutableKnowledgeBase(knowledgeBaseId);
    if (this.state.projects.some((project) => project.knowledgeBaseId === knowledgeBaseId)) {
      throw new Error("Knowledge base is still bound to a project");
    }
    this.state.knowledgeBases = this.state.knowledgeBases.filter((item) => item.id !== knowledgeBaseId);
    this.state.sessions = this.state.sessions.filter((session) => session.knowledgeBaseId !== knowledgeBaseId);
    this.save();
  }

  createProject(
    name: string,
    workspace: string,
    metadata: { sourceProjectId?: string; projectKind?: "local" | "remote"; hostId?: string; rootPaths?: readonly string[] } = {}
  ): ManagedProject {
    const resolvedWorkspace = path.resolve(workspace);
    const existing = this.state.projects.find((project) => (
      (project.hostId ?? "local") === (metadata.hostId ?? "local")
      && (metadata.sourceProjectId ? project.sourceProjectId === metadata.sourceProjectId
        : !project.sourceProjectId && project.workspace === resolvedWorkspace)
    ));
    if (existing) {
      throw new Error(`Project identity already exists: ${metadata.sourceProjectId ?? resolvedWorkspace}`);
    }
    const now = new Date().toISOString();
    const project: ManagedProject = {
      id: crypto.randomUUID(),
      name: cleanProjectName(name),
      workspace: resolvedWorkspace,
      notifications: [],
      ...(metadata.rootPaths?.length ? { rootPaths: [...metadata.rootPaths] } : {}),
      ...(metadata.sourceProjectId ? { sourceProjectId: metadata.sourceProjectId } : {}),
      ...(metadata.projectKind ? { projectKind: metadata.projectKind } : {}),
      ...(metadata.hostId ? { hostId: metadata.hostId } : {}),
      createdAt: now,
      updatedAt: now
    };
    this.state.projects.push(project);
    this.save();
    return structuredClone(project);
  }

  renameProject(projectId: string, name: string): ManagedProject {
    const project = this.mutableProject(projectId);
    project.name = cleanProjectName(name);
    project.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(project);
  }

  updateProjectMetadata(
    projectId: string,
    metadata: { sourceProjectId?: string; projectKind?: "local" | "remote"; hostId?: string; rootPaths?: readonly string[] }
  ): ManagedProject {
    const project = this.mutableProject(projectId);
    if (project.sourceProjectId && metadata.sourceProjectId && project.sourceProjectId !== metadata.sourceProjectId
      || metadata.hostId && (project.hostId ?? "local") !== metadata.hostId) {
      throw new Error("Project identity cannot be reassigned by metadata refresh");
    }
    if (metadata.sourceProjectId && this.state.projects.some(other => other.id !== project.id
      && other.sourceProjectId === metadata.sourceProjectId && (other.hostId ?? "local") === (project.hostId ?? "local")))
      throw new Error("Project identity already exists in another record");
    if (metadata.sourceProjectId) project.sourceProjectId = metadata.sourceProjectId;
    if (metadata.projectKind) project.projectKind = metadata.projectKind;
    if (metadata.hostId) project.hostId = metadata.hostId;
    if (Object.hasOwn(metadata, "rootPaths")) {
      if (metadata.rootPaths?.length) project.rootPaths = [...metadata.rootPaths];
      else delete project.rootPaths;
    }
    project.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(project);
  }

  bindProjectKnowledgeBase(projectId: string, knowledgeBaseId?: string): ManagedProject {
    const project = this.mutableProject(projectId);
    if (knowledgeBaseId) {
      this.mutableKnowledgeBase(knowledgeBaseId);
      project.knowledgeBaseId = knowledgeBaseId;
    } else {
      delete project.knowledgeBaseId;
      for (const [senderId, activeProjectId] of Object.entries(this.state.activeProjectIds)) {
        if (activeProjectId === projectId && this.state.interactionModes[senderId] === "qa") {
          this.state.interactionModes[senderId] = "session";
        }
      }
    }
    project.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(project);
  }

  activateProject(senderId: string, projectId: string): ManagedProject {
    const project = this.mutableProject(projectId);
    const bound = this.getBoundSession(senderId);
    // Explicit project selection ends an incompatible edge. Getters must not
    // silently hide it while leaving it selected for a future accidental return.
    const incompatible = [this.mutableActiveSession(senderId), this.mutableActiveQaSession(senderId)]
      .filter((session): session is ManagedSession => Boolean(session && session.projectId !== project.id));
    if (incompatible.length && (!bound || incompatible.some(session => session.id === bound.id))) {
      this.detachSessionSelection(senderId, "manual");
    } else for (const session of incompatible) {
      session.follow = false;
      if (this.state.activeSessionIds[senderId] === session.id) delete this.state.activeSessionIds[senderId];
      if (this.state.activeQaSessionIds[senderId] === session.id) delete this.state.activeQaSessionIds[senderId];
    }
    this.state.activeProjectIds[senderId] = project.id;
    this.save();
    return structuredClone(project);
  }

  getActiveProject(senderId: string): ManagedProject | undefined {
    const bound = this.getBoundSession(senderId);
    if (bound) return bound.projectId ? this.getProject(bound.projectId) : undefined;
    const projectId = this.state.activeProjectIds[senderId];
    const project = this.state.projects.find((candidate) => candidate.id === projectId);
    return project ? structuredClone(project) : undefined;
  }

  getInteractionMode(senderId: string): ProjectInteractionMode {
    return this.state.interactionModes[senderId] ?? "session";
  }

  setInteractionMode(senderId: string, mode: ProjectInteractionMode): void {
    const previous = this.getInteractionMode(senderId);
    const previousTarget = this.getBoundSession(senderId);
    this.state.interactionModes[senderId] = mode;
    const nextTarget = this.getBoundSession(senderId);
    // Q&A has a separate native target. A mode round trip cannot revive a
    // request prepared under the earlier selection, even when IDs match again.
    if (previousTarget?.id !== nextTarget?.id) {
      for (const id of new Set([previousTarget?.id, nextTarget?.id])) {
        if (id) this.mutableSession(id).executionGeneration = crypto.randomUUID();
      }
    }
    if (previous !== mode && this.getBoundSession(senderId)) this.renewBindingActivity(senderId);
    this.save();
  }

  setProjectNotifications(projectId: string, targets: ProjectNotificationTarget[]): ManagedProject {
    const project = this.mutableProject(projectId);
    const unique = new Map<string, ProjectNotificationTarget>();
    for (const target of targets) {
      const accountId = target.accountId.trim();
      const recipientId = target.recipientId.trim();
      if (!accountId || !recipientId) continue;
      unique.set(`${accountId}\u0000${recipientId}`, { accountId, recipientId, enabled: target.enabled });
    }
    project.notifications = [...unique.values()].slice(0, 20);
    project.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(project);
  }

  deleteProject(projectId: string): void {
    this.mutableProject(projectId);
    if (this.state.sessions.some((session) => session.projectId === projectId)) {
      throw new Error("Project still has sessions");
    }
    this.state.projects = this.state.projects.filter((project) => project.id !== projectId);
    for (const [senderId, activeProjectId] of Object.entries(this.state.activeProjectIds)) {
      if (activeProjectId === projectId) delete this.state.activeProjectIds[senderId];
    }
    this.save();
  }

  getSession(sessionId: string): ManagedSession | undefined {
    const session = this.state.sessions.find((candidate) => candidate.id === sessionId);
    return session ? structuredClone(session) : undefined;
  }

  getActiveSession(senderId: string): ManagedSession | undefined {
    const sessionId = this.state.activeSessionIds[senderId];
    const session = this.state.sessions.find((candidate) => candidate.id === sessionId && candidate.senderId === senderId);
    return session ? structuredClone(session) : undefined;
  }

  getActiveQaSession(senderId: string): ManagedSession | undefined {
    const sessionId = this.state.activeQaSessionIds[senderId];
    const session = this.state.sessions.find((candidate) => (
      candidate.id === sessionId && candidate.senderId === senderId && candidate.mode === "qa"
    ));
    return session ? structuredClone(session) : undefined;
  }

  ensureActiveSession(senderId: string, workspace: string): ManagedSession {
    const active = this.mutableActiveSession(senderId);
    if (active) {
      return structuredClone(active);
    }
    return this.createSession(senderId, workspace);
  }

  createSession(
    senderId: string,
    workspace: string,
    title?: string,
    projectId?: string,
    mode: "session" | "qa" = "session",
    knowledgeBaseId?: string,
    context?: { standalone?: boolean; hostId?: string; membershipUnknown?: boolean; unknownWorkspace?: boolean; firstContact?: { threadId: string; generation: string } }
  ): ManagedSession {
    const now = new Date().toISOString();
    if (context?.unknownWorkspace && (workspace !== "" || !context.standalone || mode !== "session" || projectId))
      throw new Error("Unknown workspace must be an unassigned resource binding");
    const resolvedWorkspace = context?.unknownWorkspace ? "" : path.resolve(workspace);
    const project = context?.standalone ? undefined : projectId
      ? this.mutableProject(projectId)
      : this.projectForWorkspace(resolvedWorkspace, context?.hostId);
    if (project && project.workspace !== resolvedWorkspace) {
      throw new Error("Session workspace must match its project");
    }
    if (project && context?.hostId && context.hostId !== (project.hostId ?? "local"))
      throw new Error("Session host must match its project host");
    if (mode === "qa" && knowledgeBaseId) this.mutableKnowledgeBase(knowledgeBaseId);
    const number = this.state.sessions.filter((session) => session.senderId === senderId).length + 1;
    const session: ManagedSession = {
      id: crypto.randomUUID(),
      ...(context?.firstContact && { createdByFirstContact: true as const, threadId: context.firstContact.threadId, executionGeneration: context.firstContact.generation }),
      senderId,
      title: cleanTitle(title) ?? `会话 ${number}`,
      workspace: resolvedWorkspace,
      ...(context?.unknownWorkspace ? { workspaceState: "unknown" as const } : {}),
      ...(project ? { projectId: project.id } : {}),
      ...(context?.standalone ? { projectBinding: context.unknownWorkspace || context.membershipUnknown ? "unknown" as const : "none" as const } : {}),
      ...(context?.hostId ? { hostId: context.hostId } : {}),
      mode: mode === "qa" ? "qa" : "session",
      ...(mode === "qa" && knowledgeBaseId ? { knowledgeBaseId } : {}),
      createdAt: now,
      updatedAt: now
    };
    if (context?.firstContact) this.state.interactionModes[senderId] = "session";
    if (this.state.firstContacts) delete this.state.firstContacts[senderId];
    this.state.sessions.push(session);
    this.state.detachedSessionSenders = this.state.detachedSessionSenders.filter(id => id !== senderId);
    if (project) this.state.activeProjectIds[senderId] = project.id;
    else delete this.state.activeProjectIds[senderId];
    if (mode === "qa") this.state.activeQaSessionIds[senderId] = session.id;
    else this.state.activeSessionIds[senderId] = session.id;
    this.renewBindingActivity(senderId);
    this.save();
    return structuredClone(session);
  }

  setSessionPromptPreview(sessionId: string, preview: string): ManagedSession {
    const session = this.mutableSession(sessionId);
    const normalized = cleanPromptPreview(preview);
    if (normalized) {
      session.lastPromptPreview = normalized;
      const inferredTitle = cleanTitle(normalized);
      if (inferredTitle && shouldReplaceGeneratedSessionTitle(session.title)) {
        session.title = inferredTitle;
      }
    }
    else delete session.lastPromptPreview;
    this.save();
    return structuredClone(session);
  }

  renameSession(sessionId: string, title: string): ManagedSession {
    const session = this.mutableSession(sessionId);
    const nextTitle = cleanTitle(title);
    if (!nextTitle) {
      throw new Error("Session title cannot be empty");
    }
    session.title = nextTitle;
    session.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(session);
  }

  activateSession(sessionId: string): ManagedSession {
    const session = this.mutableSession(sessionId);
    if (session.createdByFirstContact) session.explicitlySelected = true;
    if (this.getBoundSession(session.senderId)?.id !== session.id) session.executionGeneration = crypto.randomUUID();
    if (typeof session.followBeforeDetach === "boolean") {
      session.follow = session.followBeforeDetach;
      delete session.followBeforeDetach;
    }
    this.state.detachedSessionSenders = this.state.detachedSessionSenders.filter(id => id !== session.senderId);
    if (session.mode === "qa") this.state.activeQaSessionIds[session.senderId] = session.id;
    else this.state.activeSessionIds[session.senderId] = session.id;
    if (session.projectId) this.state.activeProjectIds[session.senderId] = session.projectId;
    else if (session.projectBinding) delete this.state.activeProjectIds[session.senderId];
    this.renewBindingActivity(session.senderId);
    session.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(session);
  }

  resetSession(sessionId: string): ManagedSession {
    const session = this.mutableSession(sessionId);
    session.executionGeneration = crypto.randomUUID();
    delete session.threadId;
    if (this.getBoundSession(session.senderId)?.id === sessionId) this.renewBindingActivity(session.senderId);
    session.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(session);
  }

  setSessionThread(sessionId: string, threadId: string): ManagedSession {
    const session = this.mutableSession(sessionId);
    if ((session.threadId ?? "") !== threadId) session.executionGeneration = crypto.randomUUID();
    if (threadId) {
      session.threadId = threadId;
    } else {
      delete session.threadId;
    }
    session.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(session);
  }

  /** One native thread can have many IM edges. Membership changes update every
   * edge on that host atomically, without detaching chats or touching execution. */
  reconcileThreadProject(threadId: string, hostId: string, projectId: string | undefined, cwd?: string, unknownWorkspace?: boolean): void {
    if (unknownWorkspace && projectId) throw new Error("Unknown workspace cannot grant a project directory");
    if (projectId && (this.mutableProject(projectId).hostId ?? "local") !== hostId) throw new Error("项目主机不一致");
    const observedCwd = cwd && path.isAbsolute(cwd) ? cwd : undefined;
    let changed = false;
    for (const session of this.state.sessions) {
      if (session.threadId !== threadId || session.mode === "qa"
        || (session.hostId ?? this.getProject(session.projectId ?? "")?.hostId ?? "local") !== hostId) continue;
      const bound = this.getBoundSession(session.senderId)?.id === session.id;
      const unknown = unknownWorkspace === true || (!observedCwd && session.workspaceState === "unknown");
      if (unknown && projectId) continue;
      const workspace = unknown ? "" : observedCwd ?? session.workspace;
      // A missing terminal directory stays unknown after reload. Observing the
      // same resource again must not retire its active execution generation.
      const projectBinding = projectId ? undefined : unknown ? "unknown" : "none";
      if (session.projectId !== projectId || session.workspace !== workspace
        || unknown !== (session.workspaceState === "unknown")
        || session.projectBinding !== projectBinding) {
        session.executionGeneration = crypto.randomUUID();
        session.hostId = hostId; session.workspace = workspace;
        if (unknown) session.workspaceState = "unknown";
        else delete session.workspaceState;
        if (projectId) { session.projectId = projectId; delete session.projectBinding; }
        else { delete session.projectId; session.projectBinding = projectBinding; }
        changed = true;
      }
      if (bound) {
        if (this.state.activeProjectIds[session.senderId] !== projectId) {
          if (projectId) this.state.activeProjectIds[session.senderId] = projectId;
          else delete this.state.activeProjectIds[session.senderId];
          changed = true;
        }
      }
    }
    if (changed) this.save();
  }

  /** Selecting a Taskboard thread is a binding change, not a retargeted old session. */
  bindProjectThread(senderId: string, projectId: string, threadId: string, title: string): ManagedSession {
    const project = this.mutableProject(projectId);
    const existing = this.state.sessions.find(session => session.senderId === senderId
      && session.mode !== "qa" && session.projectId === projectId && session.threadId === threadId);
    if (existing) return this.activateSession(existing.id);
    const session = this.createSession(senderId, project.workspace, title, projectId);
    return this.setSessionThread(session.id, threadId);
  }

  updateSessionRuntime(sessionId: string, overrides: SessionRuntimeOverrides): ManagedSession {
    const session = this.mutableSession(sessionId);
    if (overrides.model || overrides.effort) throw new Error("Execution settings must be updated through the native App Server");
    delete session.model; delete session.effort; delete session.collaborationMode;
    if (Object.hasOwn(overrides, "streamReplies")) {
      if (typeof overrides.streamReplies === "boolean") session.streamReplies = overrides.streamReplies;
      else delete session.streamReplies;
    }
    session.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(session);
  }

  deleteSession(sessionId: string): void {
    const session = this.mutableSession(sessionId);
    if (this.getBoundSession(session.senderId)?.id === sessionId) {
      this.leaveSession(session.senderId);
    } else {
      // Removing an inactive mode's history must not detach the active mode.
      if (this.state.activeSessionIds[session.senderId] === sessionId) delete this.state.activeSessionIds[session.senderId];
      if (this.state.activeQaSessionIds[session.senderId] === sessionId) delete this.state.activeQaSessionIds[session.senderId];
    }
    this.state.sessions = this.state.sessions.filter((candidate) => candidate.id !== sessionId);
    this.save();
  }

  private mutableSession(sessionId: string): ManagedSession {
    const session = this.state.sessions.find((candidate) => candidate.id === sessionId);
    if (!session) {
      throw new Error(`Managed session not found: ${sessionId}`);
    }
    return session;
  }

  private mutableProject(projectId: string): ManagedProject {
    const project = this.state.projects.find((candidate) => candidate.id === projectId);
    if (!project) {
      throw new Error(`Managed project not found: ${projectId}`);
    }
    return project;
  }

  private mutableKnowledgeBase(knowledgeBaseId: string): ManagedKnowledgeBase {
    const knowledgeBase = this.state.knowledgeBases.find((candidate) => candidate.id === knowledgeBaseId);
    if (!knowledgeBase) throw new Error(`Managed knowledge base not found: ${knowledgeBaseId}`);
    return knowledgeBase;
  }

  private projectForWorkspace(workspace: string, hostId = "local"): ManagedProject {
    const matches = this.state.projects.filter(project => project.workspace === workspace && (project.hostId ?? "local") === hostId);
    if (matches.length > 1) throw new Error("同一主机目录对应多个项目，请明确选择项目。");
    const existing = matches[0];
    if (existing) return existing;
    const now = new Date().toISOString();
    const project: ManagedProject = {
      id: crypto.randomUUID(),
      name: path.basename(workspace) || workspace,
      workspace,
      ...(hostId !== "local" ? { hostId, projectKind: "remote" as const } : {}),
      notifications: [],
      createdAt: now,
      updatedAt: now
    };
    this.state.projects.push(project);
    return project;
  }

  private mutableActiveSession(senderId: string): ManagedSession | undefined {
    const sessionId = this.state.activeSessionIds[senderId];
    return this.state.sessions.find((candidate) => candidate.id === sessionId && candidate.senderId === senderId);
  }

  private mutableActiveQaSession(senderId: string): ManagedSession | undefined {
    const sessionId = this.state.activeQaSessionIds[senderId];
    return this.state.sessions.find((candidate) => (
      candidate.id === sessionId && candidate.senderId === senderId && candidate.mode === "qa"
    ));
  }
}

function stateRevision(file: string): string | undefined {
  try {
    const stat = fs.statSync(file, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

function normalizeRuntimeState(value: Partial<RuntimeState>): RuntimeState {
  const sessions = Array.isArray(value.sessions) ? value.sessions : [];
  const projects = Array.isArray(value.projects) ? value.projects : [];
  const knowledgeBases = Array.isArray(value.knowledgeBases) ? value.knowledgeBases : [];
  for (const knowledgeBase of knowledgeBases) {
    knowledgeBase.rootPath = path.resolve(knowledgeBase.rootPath);
    if (knowledgeBase.engineRoot) knowledgeBase.engineRoot = path.resolve(knowledgeBase.engineRoot);
    if (knowledgeBase.stateDir) knowledgeBase.stateDir = path.resolve(knowledgeBase.stateDir);
  }
  for (const project of projects) {
    project.workspace = path.resolve(project.workspace);
    if (project.projectKind !== "local" && project.projectKind !== "remote") delete project.projectKind;
    if (typeof project.sourceProjectId !== "string" || !project.sourceProjectId.trim()) delete project.sourceProjectId;
    if (typeof project.hostId !== "string" || !project.hostId.trim()) delete project.hostId;
    project.notifications = Array.isArray(project.notifications)
      ? project.notifications.filter((target) => Boolean(
        target
        && typeof target.accountId === "string"
        && typeof target.recipientId === "string"
        && typeof target.enabled === "boolean"
      ))
      : [];
  }
  const legacyKey = (workspace: string, hostId = "local") => JSON.stringify([hostId, workspace]);
  const projectsByWorkspace = new Map(projects
    .filter(project => !project.sourceProjectId)
    .map(project => [legacyKey(project.workspace, project.hostId), project]));
  for (const session of sessions) {
    // Retire legacy overrides without replaying them into Codex: the desktop
    // may already hold a newer choice. Native settings are the only authority.
    delete session.model; delete session.effort; delete session.collaborationMode;
    if (session.workspaceState === "unknown") {
      if (session.workspace !== "" || session.projectId) throw new Error("Invalid unknown workspace state");
      session.projectBinding = "unknown";
    }
    if (session.projectBinding === "none" || session.projectBinding === "unknown") {
      delete session.projectId;
      session.mode = "session";
      delete session.knowledgeBaseId;
      continue;
    }
    const workspace = path.resolve(session.workspace);
    let project = session.projectId ? projects.find((candidate) => candidate.id === session.projectId) : undefined;
    if (!project) {
      project = projectsByWorkspace.get(legacyKey(workspace, session.hostId));
    }
    if (!project) {
      const now = session.createdAt || new Date().toISOString();
      project = {
        id: crypto.randomUUID(),
        name: path.basename(workspace) || workspace,
        workspace,
        ...(session.hostId ? { hostId: session.hostId, projectKind: session.hostId === "local" ? "local" as const : "remote" as const } : {}),
        createdAt: now,
        updatedAt: session.updatedAt || now
      };
      projects.push(project);
      projectsByWorkspace.set(legacyKey(workspace, session.hostId), project);
    }
    session.projectId = project.id;
    session.mode = session.mode === "qa" ? "qa" : "session";
    if (session.knowledgeBaseId && !knowledgeBases.some((item) => item.id === session.knowledgeBaseId)) {
      delete session.knowledgeBaseId;
    }
    const inferredTitle = cleanTitle(session.lastPromptPreview);
    if (inferredTitle && shouldReplaceGeneratedSessionTitle(session.title)) {
      session.title = inferredTitle;
    }
  }
  const normalized: RuntimeState = {
    ...emptyRuntimeState(),
    ...value,
    detachedSessionSenders: Array.isArray(value.detachedSessionSenders)
      ? value.detachedSessionSenders.filter((id): id is string => typeof id === "string") : [],
    bindingActivity: Object.fromEntries(Object.entries(value.bindingActivity && typeof value.bindingActivity === "object"
      && !Array.isArray(value.bindingActivity) ? value.bindingActivity : {}).flatMap(([sender, activity]) => {
      const normalized = normalizeBindingActivity(activity); return normalized ? [[sender, normalized]] : [];
    })),
    approvalSequence: Number.isSafeInteger(value.approvalSequence) && value.approvalSequence! >= 0
      ? value.approvalSequence! : 0,
    sessionPageSizes: value.sessionPageSizes && typeof value.sessionPageSizes === "object" && !Array.isArray(value.sessionPageSizes)
      ? Object.fromEntries(Object.entries(value.sessionPageSizes).filter(([, size]) => isSessionPageSize(size))) : {},
    ...(value.firstContacts !== undefined && { firstContacts: normalizeFirstContacts(value.firstContacts) }),
    connectorSelections: normalizeConnectorSelections(value.connectorSelections),
    pairedSenderIds: Array.isArray(value.pairedSenderIds) ? value.pairedSenderIds : [],
    conversationRoles: Object.fromEntries(Object.entries(value.conversationRoles ?? {}).map(([chat, roles]) => [
      chat, Object.fromEntries(Object.entries(roles ?? {}).filter(([, role]) =>
        role === "viewer" || role === "participant" || role === "controller"))
    ])),
    authorizedConversationsByActor: normalizeAuthorizedConversations(value.authorizedConversationsByActor),
    processedMessageIds: Array.isArray(value.processedMessageIds)
      ? value.processedMessageIds.filter((id): id is string => typeof id === "string").slice(-1_000)
      : [],
    contextTokens: value.contextTokens && typeof value.contextTokens === "object" ? value.contextTokens : {},
    sessions,
    projects,
    knowledgeBases,
    activeSessionIds: value.activeSessionIds && typeof value.activeSessionIds === "object" ? value.activeSessionIds : {},
    activeQaSessionIds: value.activeQaSessionIds && typeof value.activeQaSessionIds === "object" ? value.activeQaSessionIds : {},
    activeProjectIds: value.activeProjectIds && typeof value.activeProjectIds === "object" ? value.activeProjectIds : {},
    interactionModes: normalizeInteractionModes(value.interactionModes),
    pendingDeliveries: Array.isArray(value.pendingDeliveries) ? value.pendingDeliveries : []
  };
  // Drop retired Gateway memory fields even though unknown state fields are
  // otherwise preserved. Never migrate them into Codex or the llm-wiki store.
  delete (normalized as RuntimeState & { knowledge?: unknown }).knowledge;
  delete (normalized as RuntimeState & { knowledgeEnabled?: unknown }).knowledgeEnabled;
  // Provider ids are opaque data, including names inherited by Object.prototype.
  // Keep the live maps prototype-free; snapshots/JSON remain plain data so this
  // does not create a migration write on every read or change the disk format.
  for (const key of ["connectorSelections", "sessionPageSizes", "conversationRoles", "authorizedConversationsByActor", "contextTokens", "activeSessionIds", "activeQaSessionIds", "activeProjectIds", "bindingActivity", "interactionModes"] as const) {
    normalized[key] = Object.assign(Object.create(null), normalized[key]);
  }
  return normalized;
}

/** Cannot discard a corrupt creation ticket: its native request may have already succeeded. */
function normalizeFirstContacts(value: unknown): NonNullable<RuntimeState["firstContacts"]> {
  if (!isJsonObject(value)) throw new Error("Invalid first contact reservations");
  const records: NonNullable<RuntimeState["firstContacts"]> = Object.create(null);
  for (const [key, record] of Object.entries(value)) {
    if (!key || !isJsonObject(record) || typeof record.id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(record.id)
      || typeof record.hostId !== "string" || !record.hostId || typeof record.actorId !== "string" || !record.actorId
      || record.selectionRevision !== undefined && (typeof record.selectionRevision !== "string" || !record.selectionRevision))
      throw new Error("Invalid first contact reservation");
    records[key] = { id: record.id, actorId: record.actorId, hostId: record.hostId, ...(record.selectionRevision && { selectionRevision: record.selectionRevision }) };
  }
  return records;
}

function validConnectorSelectionKey(key: string): boolean {
  const identity: unknown = JSON.parse(key);
  return Array.isArray(identity) && identity.length === 3 && identity.every(item => typeof item === "string" && item.length > 0);
}

/** Corrupt saved selection must not silently reroute a query/create to local. */
function normalizeConnectorSelections(value: unknown): RuntimeState["connectorSelections"] {
  if (value === undefined) return {};
  if (!isJsonObject(value)) throw new Error("Invalid Connector selections; original state preserved");
  for (const [key, selection] of Object.entries(value)) {
    if (!validConnectorSelectionKey(key)
      || !isJsonObject(selection) || typeof selection.hostId !== "string" || !/^(local|(?:peer|remote-ssh-discovered):\S+)$/.test(selection.hostId)
      || typeof selection.revision !== "string" || !selection.revision)
      throw new Error("Invalid Connector selection; original state preserved");
  }
  return value as RuntimeState["connectorSelections"];
}

function normalizeAuthorizedConversations(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => (
    Boolean(entry[0]) && typeof entry[1] === "string" && Boolean(entry[1])
  )));
}

function normalizeInteractionModes(value: unknown): Record<string, ProjectInteractionMode> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, ProjectInteractionMode] => (
    entry[1] === "session" || entry[1] === "task" || entry[1] === "qa"
  )));
}

function cleanProjectName(value: string): string {
  const clean = value.trim().replace(/\s+/g, " ").slice(0, 60);
  if (!clean) {
    throw new Error("Project name cannot be empty");
  }
  return clean;
}

function cleanTitle(value?: string): string | undefined {
  const clean = value?.trim().replace(/\s+/g, " ").slice(0, 80);
  return clean || undefined;
}

function shouldReplaceGeneratedSessionTitle(value?: string): boolean {
  const title = value?.trim() ?? "";
  return !title
    || /^(?:会话\s*\d+|新会话|Codex 会话(?:\s+[\da-f-]+)?)$/i.test(title)
    || /^(?:WeChat|Codex channel) bridge rule:/i.test(title)
    || /^The following is the Codex agent history/i.test(title);
}

function cleanPromptPreview(value?: string): string | undefined {
  const clean = value?.trim().replace(/\s+/g, " ").slice(0, 120);
  return clean || undefined;
}
