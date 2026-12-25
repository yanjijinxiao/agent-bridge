import { sessionHeadingContext } from "../channels/turn-status.js";
import { addressInbound, bindingRecipient, allowsUnboundSession, memberBinding, type FirstContactPolicy } from "../channels/conversation-binding.js";
import { withChannelWriteLeases } from "./channel-write-leases.js";
import { offlineConnectorLabel, peerPrincipal, type PeerBridgePort } from "../peer/context.js";
import { ConnectorSelection, ConnectorSelectionError } from "./connector-selection.js";
import { PeerError } from "../peer/rpc.js";
import { DEFAULT_COMMAND_LIST_SIZE, DEFAULT_HISTORY_SIZE } from "../channels/command-display.js";
import { AdmissionService, admissionPrincipal, type AdmissionRequest } from "./admission.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { localProjectsAtWorkspace, managedProjectForNative, nativeProjectForManaged } from "../state/project-identity.js";

import { AccessController, requiredCommandRole, roleAllows, type SessionRole } from "./access.js";
import { sessionExecutionScope, sessionExecutionStamp } from "./session-execution.js";
import { RuntimeError, assertSameReadTarget, type RuntimeResource } from "../agents/contracts.js";
import { runtimeInputFingerprint } from "../agents/handoff.js";
import { resourceBindingId, bindingResourceRef } from "../agents/resource-catalog.js";
import { parseRuntimeCreateCommand, RUNTIME_CREATE_USAGE } from "./runtime-lifecycle-command.js";
import type { RuntimeLifecycleInput } from "../agents/lifecycle.js";
import { RuntimeObservationController, RuntimeObservationJournal, terminalScreenText, runtimeObservationPrincipal, type RuntimeObservationScope } from "./runtime-observation.js";
import { runtimeCommandRestriction, runtimeCommandTarget } from "./runtime-command-policy.js";
import { runtimeHelp } from "./runtime-help.js";
import { commandHelpChoices, type CommandHelpContext } from "./command-help.js";
import { observeStatus, STATUS_RPC_BUDGET_MS } from "./status-observation.js";
import { SessionControlJournal, SessionControlQueue } from "./session-control.js";
import type { AcceptedPresentationInput } from "./input-presentation.js";
import { TurnAudienceJournal, type TurnParticipantOrigin } from "./turn-audience.js";
import { ChannelTurnPresentation, type TurnReplyStream } from "../channels/turn-presentation.js";
import { completedCardForMentions } from "../channels/completion-mentions.js";
import { ideEntryLink, withIDEEntry } from "../ide/completion.js";
import { NativeQueueCoordinator, type QueueReceipt } from "./native-queue.js";
import { InboundReceiptJournal } from "./inbound-receipts.js";
import { prepareTurnSubmission, stageTurnAttachments, TurnSubmission, TurnDeliveryError, TurnApplicationError } from "./turn-submission.js";
import { SafetyTickets, safetyDiagnostic } from "./safety-diagnostics.js";
import { isSafetyFailure, codexFailureSummary } from "../codex/turn-failure.js";
import { CodexTurnExecutionError, CodexInterventionError, CodexRunAdmissionError } from "../codex/backend.js";
import { communicationError, CodexCommunicationError } from "../codex/communication-error.js";
import { codexRecoverySummary } from "../codex/turn-recovery.js";
import { ChannelApprovalController, type ApprovalDeliveryResult } from "./approval.js";
import { parseActionBlocks } from "./actions.js";
import {
  assertNeverChannelCapabilityResolution,
  buildChannelCapabilityPrompt,
  resolveChannelCapabilityCommand,
  type ChannelCapabilityProvider,
  type ChannelCommandCapability
} from "./channel-capability.js";
import {
  channelHelpText,
  classifyChannelInput,
  mayBeChannelCommand,
  isReservedChannelCommandToken,
  parseCommand
} from "./channel-commands.js";
import {
  commandProjectRequirement,
  requiredModeForCommand
} from "./channel-command-policy.js";
import {
  type ChannelCommand
} from "./channel-intent.js";
import type { ChannelIntentResolver } from "./ai-channel-intent.js";
import { buildPromptParts, buildPromptPreview, parsePrompt } from "./format.js";
import { resultPages } from "../channels/result-pages.js";
import { copyableTaskCard } from "../channels/task-card-copy.js";
import { copyBlock, copyableChoices } from "../channels/copyable.js";
import { InboundReferenceStore, referenceContext } from "./inbound-references.js";
import { PromptBuffer } from "./prompt-buffer.js";
import { NEW_SESSION_USAGE, parseNewSessionTarget } from "./new-session.js";
import { selectChannelProject } from "./project-selection.js";
import { orderSessionCatalog, sessionHostLabel, type SessionCatalogRow } from "./session-catalog-order.js";
import { sessionCatalogItems, type SessionCatalogItem } from "./session-catalog-view.js";
import { compactTableCell, renderTextTable, escapeTableMarkdown, type ChannelTable } from "../channels/table.js";
import { isSessionPageSize, MIN_SESSION_PAGE_SIZE, MAX_SESSION_PAGE_SIZE } from "../state/session-list-settings.js";
import { readSessionPurposes, SessionPurposeIndex } from "../state/session-purposes.js";
import { ChannelUserInputController } from "./user-input.js";
import { RestartWork } from "./restart-work.js";
import { ForwardingDeferredError, isRetryableForwardingError } from "./forwarding-error.js";
import type { ForwardingInbox } from "./forwarding-inbox.js";
import { forwardingCard } from "./forwarding-card.js";
import type { TurnResultAction } from "./turn-result-actions.js";
import { TaskboardChannelController } from "./taskboard-channel-controller.js";
import {
  conciseButtonLabel,
  createCommandSelectionCard,
  createMainMenuCard
} from "./interaction-cards.js";
import type {
  CodexDynamicToolCall,
  CodexBridgeBackend,
  CodexRunnerInput,
  CodexHistoryMessage,
  CodexModelOption,
  CodexRuntimeInfo,
  CodexRuntimeQuery,
  CodexInputReceipt,
  CodexThreadState,
  CodexThreadGoal,
  CodexThreadGoalStatus
} from "../codex/backend.js";
import { assertCodexThreadRunnable, capacityFailureScope, CodexBackendCapabilityError, CodexThreadStateError } from "../codex/backend.js";
import type { CodexApprovalDecision, CodexApprovalRequest } from "../codex/approval.js";
import { CodexAppServerGateway } from "../codex/app-server-gateway.js";
import {
  LlmWikiMcpClientPool,
  llmWikiDynamicTools
} from "../knowledge/llm-wiki-mcp-client.js";
import type { CodexImGatewayConfig } from "../state/config.js";
import {
  normalizeChannelModeSettings,
  type ChannelModeSettings,
  type ProjectInteractionMode
} from "../channels/channel-mode-settings.js";
import {
  RuntimeStateStore,
  type ManagedKnowledgeBase,
  type ManagedProject,
  type ManagedSession
} from "../state/runtime-state.js";
import {
  projectCandidatesFromBackendCatalog,
  projectCandidatesFromConnectorCatalog,
  type CodexProjectCandidate,
  type CodexSessionCandidate
} from "../server/codex-projects.js";
import { ChannelContextExpiredError, ChannelPartialDeliveryError, InboundMediaTooLargeError } from "../channels/errors.js";
import { validateLocalAttachments } from "../channels/client.js";
import { adaptLegacyClient } from "../channels/legacy.js";
import { formatFollowStatus, type SessionFollowPort } from "./session-follow.js";
import { formatInteractionRoute, type SessionInteractionPort } from "./interaction-routing.js";
import { ideApprovalCommand, isIDEApprovalCommand } from "./ide-approval.js";
import type { IDEApprovalService } from "../ide/approval-service.js";
export { ChannelTurnTextStream, type ChannelStreamCheckpoint } from "../channels/progress.js";
import type { ChannelMessage } from "../channels/message.js";
import type { OutboundChannelMessage } from "../webhooks/channel-message-webhook.js";
import type { PromptBufferItem } from "./prompt-buffer.js";
import { formatAccountBalance, type CodexAccountBalance } from "../codex/account-balance.js";
import type { ChannelClient, ChannelTextClient, ChannelReceipt } from "../channels/types.js";
import {
  createChoiceCard,
  type ChannelActionCard,
  type ChannelChoice
} from "../channels/action-card.js";
import { createGoalFormCard } from "../channels/goal-form-card.js";
import { formatTaskboardStatus, type ChannelTaskCard } from "../channels/task-card.js";
import type { TaskboardClient, TaskboardIssue } from "../taskboard/client.js";
import {
  markMessageHandlingErrorReported,
  userFacingMessageHandlingError
} from "./errors.js";

export { parseCommand } from "./channel-commands.js";

class InboundAttachmentDownloadError extends Error {
  constructor() {
    super("Inbound attachment download failed");
    this.name = "InboundAttachmentDownloadError";
  }
}

type ProjectSessionChoice = {
  managed?: ManagedSession;
  candidate?: CodexSessionCandidate;
  title: string;
  updatedAt: string;
};

export type BridgeServiceOptions = {
  peer?: PeerBridgePort;
  inputReceipts?: InboundReceiptJournal;
  /** A durable inbox owns preparation notices for this ordinary input. This
   * only delays task presentation, never authorizes a submission or retry. */
  ownsPendingInput?: (messageId: string) => boolean;
  ideApprovals?: IDEApprovalService;
  admission?: AdmissionService;
  /** Captured from the actual running adapter account, not mutable UI state. */
  ideProviderId?: string;
  ideEntry?: (session: ManagedSession) => string | undefined | Promise<string | undefined>;
  ideFinalEntry?: (session: ManagedSession) => string | undefined | Promise<string | undefined>;
  ideProgressEntry?: (session: ManagedSession) => string | undefined;
  deferCapacityFailure?: (scope: { hostId: string; threadId: string; turnId: string }) => boolean;
  requestCapacityRecovery?: (scope: { hostId: string; threadId: string; turnId: string }, assertCurrent: () => void) => Promise<boolean>;
  requestSystemRecovery?: (scope: { hostId: string; threadId: string; turnId: string }, assertCurrent: () => void) => Promise<CodexThreadState | undefined>;
  accountId?: string;
  nativeQueue?: NativeQueueCoordinator;
  sessionControls?: SessionControlJournal;
  turnAudience?: TurnAudienceJournal;
  createTextStream?: (session: ManagedSession, acceptedTurnId?: string) => TurnReplyStream | Promise<TurnReplyStream>;
  onAcceptedInput?: (input: AcceptedPresentationInput) => Promise<void>;
  deliverTurnResult?: (session: ManagedSession, turnId: string, text: string, outcome?: "failed" | "interrupted") => Promise<boolean>;
  onSubscriptionsChanged?: () => Promise<void>;
  sessionFollow?: SessionFollowPort;
  sessionInteractions?: SessionInteractionPort;
  onTurnStarted?: (session: ManagedSession, turnId: string, status?: import("../codex/backend.js").CodexTurnStatus) => Promise<void> | void;
  config: CodexImGatewayConfig;
  stateStore: RuntimeStateStore;
  channel?: ChannelClient;
  /** @deprecated Inject a channel adapter client instead. */
  weixin?: ChannelTextClient;
  runner?: CodexBridgeBackend;
  listCodexModels?: (scope: CodexRuntimeQuery) => Promise<CodexModelOption[]>;
  getCodexBalance?: (hostId: string) => Promise<CodexAccountBalance>;
  llmWiki?: LlmWikiMcpClientPool;
  modeSettings?: ChannelModeSettings;
  firstContact?: FirstContactPolicy;
  listCodexProjects?: () => readonly CodexProjectCandidate[] | Promise<readonly CodexProjectCandidate[]>;
  inboundDir?: string;
  inboundReferences?: InboundReferenceStore;
  userInputFilePath?: string;
  cdnBaseUrl?: string;
  mediaFetch?: typeof globalThis.fetch;
  taskboard?: TaskboardClient;
  intentResolver?: ChannelIntentResolver;
  channelCapabilities?: ChannelCapabilityProvider;
  approvalTimeoutMs?: number;
  assertRuntimeWritable?: () => void;
  /** Administrative Web requests may use only explicitly managed deployment
   * routes. This is injected by the authenticated server, never by an IM actor. */
  administrativeRuntimeAccess?: (sessionId: string, hostId: string) => boolean;
  forwardingStatus?: (conversationId: string) => { waiting: number; held: number; unconfirmed: number } | undefined;
  forwardingInbox?: Pick<ForwardingInbox, "items" | "retry" | "cancel">;
  onAttachmentsPrepared?: (messageId: string, attachments: ChannelMessage["attachments"], references?: ChannelMessage["references"]) => void;
  isRuntimeDraining?: () => boolean;
  onTurnStatus?: (status: { senderId: string; sessionId: string; active: boolean }) => void;
  onTurnCompleted?: (result: {
    senderId: string;
    sessionId: string;
    text: string;
    success: boolean;
    turnId?: string;
  }) => Promise<void> | void;
  onOutboundMessage?: (message: OutboundChannelMessage) => void;
};

export class BridgeService {
  private readonly channel: ChannelClient;
  private readonly runtimeObserver: RuntimeObservationController;
  private readonly sessionLists = new Map<string, {
    rows: SessionCatalogRow[];
    items: SessionCatalogItem[];
    page: number; pageSize: number; createdAt: number; label: string; warnings: string[];
    selectionRevision?: string;
    hosts: string[];
  }>();
  private catalogDefaultRevision = 0;
  private readonly projectLists = new Map<string, { id: string; createdAt: number; codes: Map<string, { projectId?: string; candidate?: CodexProjectCandidate }> }>();

  private catalogActorKey(senderId: string): string {
    return JSON.stringify([senderId, this.actor.getStore() ?? senderId]);
  }

  private catalogPrincipal(senderId: string) {
    return this.peerIdentity(this.actor.getStore() ?? senderId, senderId);
  }

  private invalidateCatalogs(senderId: string): void {
    const key = this.catalogActorKey(senderId);
    this.sessionLists.delete(key); this.projectLists.delete(key);
  }

  private catalogHost(senderId: string): string | undefined {
    const principal = this.catalogPrincipal(senderId);
    const host = this.connectorSelection.resolve(principal, this.options.firstContact?.connector);
    if (host === "local" && !this.access.requireAccess(principal.actorId, senderId).allowed)
      throw new ConnectorSelectionError("当前授权不包含本机 Connector，请通过 /connect 选择已授权设备。");
    return host;
  }

  private catalogGuard(senderId: string, sourceGuard: () => void = () => {}, host?: string): () => void {
    const principal = this.catalogPrincipal(senderId);
    const selectionGuard = this.connectorSelection.guard(principal);
    const defaultRevision = this.options.stateStore.getConnectorSelection(principal)?.hostId ? undefined : this.catalogDefaultRevision;
    return () => {
      sourceGuard();
      selectionGuard();
      if (defaultRevision !== undefined && defaultRevision !== this.catalogDefaultRevision)
        throw new ConnectorSelectionError("查询期间默认 Connector 已改变，请刷新后重新选择。");
      if (host) this.connectorSelection.assertAuthorized(principal, host);
    };
  }

  private catalogProjects(senderId: string, host: string | undefined): ManagedProject[] {
    const root = host && (this.options.peer?.connectorRoot?.(host) ?? host);
    const authorized = this.options.peer?.hosts(this.catalogPrincipal(senderId)) ?? [];
    const hosts = root ? (this.options.peer?.catalogHosts?.(root) ?? [root]).filter(h => !h.startsWith("peer:") || authorized.includes(h)) : undefined;
    return this.options.stateStore.listProjects().filter(project => !this.options.peer?.isFirstContactOnly?.(project.hostId ?? "local")
      && (!hosts || hosts.includes(project.hostId ?? "local")));
  }

  private readonly actor = new AsyncLocalStorage<string>();
  private readonly participant = new AsyncLocalStorage<Pick<TurnParticipantOrigin, "actorId" | "conversationId" | "mention"> & Pick<ChannelMessage, "conversationKind">>();
  private readonly conversationWork = new Map<string, number>();
  private readonly restartWork = new RestartWork();
  private readonly turnAudience: TurnAudienceJournal;
  private audienceSuspended = false;
  private readonly controls: SessionControlJournal;
  private readonly nativeQueue: NativeQueueCoordinator;
  private recoveringQueue = false;
  private lastQueueWarningAt = 0;
  private readonly runningSessions = new Map<string, number>();
  private readonly submittingSessions = new Map<string, object>();
  private readonly activePresentations = new Map<string, { hostId: string; threadId?: string; turnId?: string; stream: TurnReplyStream }>();
  private readonly safetyTickets = new SafetyTickets();
  private readonly catalogControls = new SessionControlQueue();
  private readonly historyPages = new Map<string, {
    threadId: string; hostId: string; cursor?: string; exhausted: boolean; pending: CodexHistoryMessage[];
  }>();
  private readonly historyRequests = new Map<string, symbol>();
  private get access(): AccessController {
    // Durable personal admission is the authority, including at the final
    // native-write fence. Never resurrect an externally revoked cached grant.
    this.options.stateStore.refresh();
    return new AccessController({ channel: this.channel.channel, allowedSenderIds: this.options.config.allowedSenderIds,
      pairedSenderIds: this.options.stateStore.listPairedSenderIds() });
  }
  private readonly buffers: PromptBuffer;
  private readonly runner: CodexBridgeBackend;
  private readonly connectorSelection: ConnectorSelection;
  private readonly approvals: ChannelApprovalController;
  private readonly taskboardController: TaskboardChannelController;
  private readonly llmWiki: LlmWikiMcpClientPool;
  private readonly userInputs: ChannelUserInputController;
  private readonly cardInteraction = new AsyncLocalStorage<ChannelMessage["interaction"]>();
  private modeSettings: ChannelModeSettings;

  constructor(private readonly options: BridgeServiceOptions) {
    this.connectorSelection = new ConnectorSelection(options.stateStore, options.peer,
      principal => this.access.requireAccess(principal.actorId, principal.conversationId).allowed);
    if (!options.channel && !options.weixin) throw new Error("A channel adapter client is required");
    this.channel = withChannelWriteLeases(options.channel ?? adaptLegacyClient(options.weixin!, {
      inboundDir: options.inboundDir ?? path.join(options.config.defaultCwd, ".codex-im-gateway-inbound"),
      maxInboundBytes: options.config.maxInboundBytes, cdnBaseUrl: options.cdnBaseUrl, mediaFetch: options.mediaFetch
    }), this.restartWork);
    this.controls = options.sessionControls ?? new SessionControlJournal(options.stateStore.controlJournalPath);
    this.turnAudience = options.turnAudience ?? new TurnAudienceJournal(
      path.join(path.dirname(options.stateStore.controlJournalPath), "turn-audience.json"));
    this.nativeQueue = options.nativeQueue ?? new NativeQueueCoordinator(
      path.join(path.dirname(options.stateStore.controlJournalPath), "native-submissions.json"));
    this.buffers = new PromptBuffer({
      maxItems: options.config.maxBufferItems,
      ttlMs: options.config.promptBufferTtlMs,
      filePath: path.join(path.dirname(options.stateStore.approvalJournalPath), "prompt-buffers.json")
    });
    this.approvals = new ChannelApprovalController(
      async (senderId, notice) => {
        const session = this.executionSession(senderId);
        // The confirmed boundary creates the continuation card. Do not add a
        // second success-only card when that task's progress is enabled.
        if (notice.presentation && this.channel.capabilities.progress === "available"
          && (session?.streamReplies ?? options.config.streamReplies) !== false
          && session?.threadId === notice.presentation.threadId
          && (this.sessionHostId(session) ?? "local") === notice.presentation.hostId
          && (options.onAcceptedInput || this.activePresentations.get(session.id)?.stream instanceof ChannelTurnPresentation)) return;
        if (notice.card) {
          // An approval is its own notice, never a patch to the clicked card.
          const sent = await this.channel.sendActionCard({ toUserId: senderId, card: notice.card,
            ...(notice.mentions?.length ? { mentions: notice.mentions } : {}),
            contextToken: options.stateStore.getContextToken(senderId) });
          this.reportCardDelivery(senderId, sent, notice.card.fallbackText);
          return this.channel.capabilities.actions === "available" ? sent : undefined;
        } else if (notice.mentions?.length) {
          const sent = await this.channel.sendMentionNotification({ toUserId: senderId, text: notice.text,
            mentions: notice.mentions, contextToken: options.stateStore.getContextToken(senderId) });
          this.reportCardDelivery(senderId, sent, notice.text);
        } else await this.reply(senderId, notice.text);
      },
      options.approvalTimeoutMs,
      () => options.stateStore.allocateApprovalId(),
      options.stateStore.approvalJournalPath,
      {
        resolveMentions: (senderId, request) => {
          if (this.channel.capabilities.mentions !== "available") return;
          const session = this.executionSession(senderId);
          if (!session || session.threadId !== request.threadId
            || (this.sessionHostId(session) ?? "local") !== (request.hostId ?? "local")) return;
          return this.turnAudience.mentions({ bindingKey: JSON.stringify([options.accountId ?? "standalone", session.id]),
            conversationId: senderId, hostId: request.hostId ?? "local", threadId: request.threadId, turnId: request.turnId });
        },
        onAcceptedInput: input => this.presentAcceptedInput(input),
        ...(this.channel.capabilities.cardUpdates === "available" ? {
          updateCard: (messageId: string, card: ChannelActionCard) => this.channel.updateActionCard({ messageId, card })
        } : {}),
        noticeSourceKey: senderId => this.promptBufferScope(senderId),
        validateNotice: scope => {
          if (this.audienceSuspended) return false;
          this.options.stateStore.refresh();
          if (scope.sourceKey !== undefined) return this.promptBufferScope(scope.recipientId) === scope.sourceKey;
          const session = this.executionSession(scope.recipientId);
          return session?.threadId === scope.threadId && (this.sessionHostId(session) ?? "local") === scope.hostId;
        },
      }
    );
    this.runner = options.runner ?? new CodexAppServerGateway({
      backend: options.config.codexBackend,
      appServerTransport: options.config.codexAppServerTransport,
      codexBin: options.config.codexBin,
      execSandbox: options.config.codexExecSandbox
    });
    // Terminal observations survive the account process, but never own agent
    // execution or call native turn recovery. Source authority is reconstructed
    // from its original actor/chat and the exact durable binding generation.
    this.runtimeObserver = new RuntimeObservationController({
      journal: new RuntimeObservationJournal(path.join(path.dirname(options.stateStore.approvalJournalPath), "runtime-observations-v1.json")),
      current: scope => this.currentRuntimeObservation(scope),
      followEnabled: scope => options.stateStore.getSession(scope.sessionId)?.follow !== false,
      progressEnabled: scope => (options.stateStore.getSession(scope.sessionId)?.streamReplies ?? options.config.streamReplies) !== false,
      inspect: scope => peerPrincipal.run(runtimeObservationPrincipal(scope), async () => {
        const state = await this.runner.inspectThread(scope.threadId, scope.hostId);
        if (!state.resource) throw new RuntimeError("changed", "运行资源类型已改变");
        return state.resource;
      }),
      read: scope => peerPrincipal.run(runtimeObservationPrincipal(scope), () => {
        if (!this.runner.runtimeRead) throw new RuntimeError("unsupported", "运行接口未就绪");
        return this.runner.runtimeRead(scope.threadId, scope.hostId);
      }),
      receipt: row => peerPrincipal.run(runtimeObservationPrincipal(row.scope), async () => {
        if (!this.runner.runtimeReceipt || !row.recovery) return null;
        return this.runner.runtimeReceipt({ threadId: row.scope.threadId, ...row.recovery }, row.scope.hostId);
      }),
      recovered: (row, receipt) => {
        if (receipt.phase === "confirmed" && row.recovery)
          options.inputReceipts?.recoverRuntimeAccepted({ ...row.scope, clientUserMessageId: row.recovery.clientUserMessageId });
      },
      presentation: (row, save) => new ChannelTurnPresentation(this.channel, row.scope.conversationId, {
        headingContext: this.cardSessionContext(options.stateStore.getSession(row.scope.sessionId)),
        restore: row.checkpoint, save, contextToken: options.stateStore.getContextToken(row.scope.conversationId),
        interruptControl: this.runtimeInterruptControl(row.scope.hostId),
        progressEnabled: options.stateStore.getSession(row.scope.sessionId)?.streamReplies ?? options.config.streamReplies,
        decorateProgress: text => this.runtimeDisplayText(row.scope, text),
        onTextDelivered: part => this.options.onOutboundMessage?.({ direction: "outbound", id: part.messageId,
          recipientId: row.scope.conversationId, text: part.text, attachments: [] })
      }),
      decorateText: (scope, text) => this.runtimeDisplayText(scope, text),
      notify: async row => {
        if (!row.scope.mention || this.channel.capabilities.mentions !== "available" || !this.currentRuntimeObservation(row.scope)) return;
        const completedCard = completedCardForMentions(row.checkpoint);
        const combine = completedCard && this.channel.canCombineCompletionMentionCard({ completedCard, mentions: [row.scope.mention] });
        await this.channel.sendMentionNotification({ toUserId: row.scope.conversationId, mentions: [row.scope.mention],
          text: "终端状态已更新，请查看本次输入的结果卡。", contextToken: options.stateStore.getContextToken(row.scope.conversationId),
          ...(combine ? { completedCard } : {}) });
      },
      diagnostic: code => console.warn(`[agent-bridge] ${code}`)
    });
    this.runtimeObserver.start();
    this.llmWiki = options.llmWiki ?? new LlmWikiMcpClientPool();
    this.modeSettings = normalizeChannelModeSettings(options.modeSettings);
    this.userInputs = new ChannelUserInputController(
      async (senderId, card, mentions) => {
        const receipt = await this.channel.sendActionCard({ toUserId: senderId, card,
          ...(mentions?.length ? { mentions } : {}),
          contextToken: this.options.stateStore.getContextToken(senderId) });
        this.reportCardDelivery(senderId, receipt, card.fallbackText);
        return receipt;
      }, undefined, {
        filePath: options.userInputFilePath ?? path.join(path.dirname(options.stateStore.controlJournalPath), "user-input.json"),
        validate: (senderId, request) => {
          const session = this.executionSession(senderId);
          return session?.threadId === request.threadId && (this.sessionHostId(session) ?? "local") === request.hostId;
        },
        resolveMentions: (senderId, request) => {
          const session = this.executionSession(senderId);
          if (!session || session.threadId !== request.threadId || (this.sessionHostId(session) ?? "local") !== request.hostId) return;
          return this.turnAudience.mentions({ bindingKey: JSON.stringify([this.options.accountId ?? "standalone", session.id]),
            conversationId: senderId, ...request });
        },
        ...(this.channel.capabilities.cardUpdates === "available" ? {
          updateCard: (messageId: string, card: ChannelActionCard) => this.channel.updateActionCard({ messageId, card })
        } : {}),
        sendNotice: (senderId, text) => this.reply(senderId, text),
        holdAudience: (origin, request) => this.turnAudience.hold({ bindingKey: origin.bindingKey,
          conversationId: origin.conversationId, hostId: request.hostId, threadId: request.threadId, turnId: request.turnId }),
        onAcceptedInput: input => this.presentAcceptedInput(input)
      }
    );
    this.taskboardController = new TaskboardChannelController({
      client: options.taskboard,
      submissionScope: message => JSON.stringify([this.options.accountId ?? "standalone", message.senderId, this.actor.getStore() ?? message.senderId]),
      stateStore: options.stateStore,
      replyText: (senderId, text) => this.reply(senderId, text),
      sendCard: (message, card) => this.replyTaskCard(message, card),
      runWorkflow: async (message, instruction) => {
        // This is an ordinary instruction, not a structured tool invocation or
        // task completion receipt. The selected runtime owns input semantics;
        // Taskboard remains the authority for issue changes and acceptance.
        await this.runCodexTurn(message, taskboardSkillPrompt(instruction));
      },
      sourceGuard: (message, raw) => this.conversationControlGuard(message.senderId, requiredCommandRole("task", raw), false),
      attachmentPaths: async (message) => {
        const items = await this.promptItemsFromMessageWithNotice(message);
        return items?.flatMap((item) => item.kind === "text" ? [] : [item.path]);
      }
    });
  }

  /** Forwarding notices can precede dispatch. Only disclose a device name to an admitted sender. */
  offlineForwardingDevice(message: ChannelMessage, hostId: string): string | undefined {
    if (!this.access.requireAccess(message.senderId, message.replyTargetId).allowed) return;
    return offlineConnectorLabel(this.options.peer, hostId);
  }

  configureFirstContact(policy: FirstContactPolicy): void {
    if (policy.connector !== this.options.firstContact?.connector) {
      this.catalogDefaultRevision++;
      this.sessionLists.clear();
      this.projectLists.clear();
    }
    this.options.firstContact = policy;
  }

  /** Bind ingress identity before inbox admission; historic records retain
   * the audience which actually received that approval or question. */
  addressInbound(message: ChannelMessage): ChannelMessage {
    const policy = this.options.firstContact;
    const addressed = addressInbound(message, policy);
    const chat = message.replyTargetId ?? message.senderId;
    const target = addressed.replyTargetId ?? message.senderId;
    const cmd = parseCommand(message.text);
    if (cmd && message.conversationKind === "group" && chat !== message.senderId) {
      const id = cmd.arg.trim().split(/\s+/)[0]?.toUpperCase();
      const previous = target === chat ? memberBinding(chat, message.senderId) : chat;
      if ((["answer", "skip"].includes(cmd.name) && this.userInputs.hasPendingId(previous, id))
        || (["approve", "reject"].includes(cmd.name) && this.approvals.list().some(r => r.id === id && r.recipientId === previous))) {
        return { ...message, replyTargetId: previous };
      }
    }
    const store = this.options.stateStore;
    // Channels can deliver a reply with an empty body and a separate reference.
    // The quote is prompt material; only the outer message supplies the actor and command.
    if (cmd && isReservedChannelCommandToken(cmd.name) || message.interaction || message.source || message.unsupportedMessageType
      || !message.conversationKind || (!message.text.trim() && !message.attachments.length && !message.references?.length)
      || store.getBoundSession(target)) return addressed;
    const route = this.firstContactRoute(target, message.senderId, message.conversationKind);
    if (!route) return addressed;
    const ticket = store.reserveFirstContact(target, route.host, message.senderId, route.selectionRevision);
    return { ...addressed, firstContactId: ticket.id, firstContactHost: route.host };
  }

  private async startFirstSession(message: ChannelMessage, host: string): Promise<void> {
    const address = message.senderId, store = this.options.stateStore;
    await this.catalogControls.run(address, async () => {
      if (store.getBoundSession(address)?.executionGeneration === message.firstContactId && message.firstContactId) return;
      const ticket = store.firstContactReservation(address);
      if (!ticket || ticket.id !== message.firstContactId) throw new CodexInterventionError("首次创建记录已改变，请核对当前会话。");
      const principal = this.catalogPrincipal(address);
      const origin = { ...principal, actorId: ticket.actorId };
      const guard = this.conversationControlGuard(address, "participant");
      const assertCurrent = () => {
        guard();
        const route = this.firstContactRoute(address, principal.actorId, message.conversationKind);
        if (store.firstContactReservation(address)?.id !== ticket.id
          || route?.host !== host || route.selectionRevision !== ticket.selectionRevision
          || message.conversationKind === "group" && (this.options.firstContact?.groupScope === "member") !== (address !== principal.conversationId)
          || !this.access.requireAccess(principal.actorId, principal.conversationId).allowed)
          throw new CodexInterventionError("首次对话设置或绑定已改变，请重新核对。");
        if (!this.options.peer?.isRouted?.(host)) throw new ConnectorSelectionError("默认 Connector 未配置或不可用。");
        if (origin.actorId !== principal.actorId && (address !== principal.conversationId
          || !this.access.requireAccess(origin.actorId, origin.conversationId).allowed || !roleAllows(this.role(address, origin.actorId), "participant")))
          throw new CodexInterventionError("首次创建来源已失效，请核对绑定。");
        if (!this.options.peer.isFirstContactOnly?.(host)) {
          this.connectorSelection.assertAuthorized(principal, host);
          this.connectorSelection.assertAuthorized(origin, host);
        }
      };
      assertCurrent();
      if (this.options.peer?.isOnline?.(host) === false) throw new ForwardingDeferredError("默认 Connector 尚未上线。");
      if (this.options.peer?.supportsFirstContact?.(host) === false)
        throw new ConnectorSelectionError("默认设备无法创建独立的 Codex 会话，请管理员选择支持新建会话的 Codex Connector。");
      if (!this.runner.createThread) throw Error("默认 Connector 尚未支持独立会话创建。");
      // A shared room can acquire its next input from another authorized member.
      // Keep the Connector creation identity while submitting the turn as its real sender.
      const state = await peerPrincipal.run(origin, () => this.runner.createThread!({ standalone: true, title: "默认会话",
        clientUserMessageId: ticket.id, assertCurrent }, host));
      assertCurrent();
      if (!state.threadId || !state.cwd || !path.isAbsolute(state.cwd) || state.internal || state.persistence !== "active")
        throw Error("默认会话创建结果待核实。");
      store.createSession(address, state.cwd, state.title || "默认会话", undefined, "session", undefined,
        { standalone: true, hostId: host, firstContact: { threadId: state.threadId, generation: ticket.id } });
    });
  }

  configureModeSettings(settings: ChannelModeSettings): void {
    this.modeSettings = normalizeChannelModeSettings(settings);
    for (const [senderId, mode] of Object.entries(this.options.stateStore.snapshot.interactionModes)) {
      if (!this.modeSettings.enabledModes.includes(mode)) {
        this.options.stateStore.setInteractionMode(senderId, this.modeSettings.defaultMode);
      }
    }
  }

  hasInFlightWork(): boolean {
    return this.conversationWork.size > 0 || this.runningSessions.size > 0 || this.recoveringQueue;
  }

  hasRestartBlockingWork(): boolean {
    return this.restartWork.hasBlockingWork(scope => this.runner.isIndependentObservation?.(scope) === true)
      || this.approvals.hasRestartBlockingWork() || this.userInputs.hasRestartBlockingWork();
  }

  async handleMessage(message: ChannelMessage): Promise<void> {
    return peerPrincipal.run(this.peerIdentity(message.senderId, message.replyTargetId ?? message.senderId),
      () => this.restartWork.run(() => this.handleMessageNow(message)));
  }

  private async handleMessageNow(message: ChannelMessage): Promise<void> {
    this.options.assertRuntimeWritable?.();
    if (this.audienceSuspended) throw new CodexInterventionError("渠道正在停止或重新配置，消息未提交，请稍后重试。");
    const conversationId = message.replyTargetId ?? message.senderId;
    const binding = () => {
      const session = this.executionSession(conversationId);
      const project = this.options.stateStore.getActiveProject(conversationId);
      return JSON.stringify([session?.id, session?.threadId, session?.follow, session?.streamReplies,
        project?.id, this.options.stateStore.getInteractionMode(conversationId)]);
    };
    const before = binding();
    this.conversationWork.set(conversationId, (this.conversationWork.get(conversationId) ?? 0) + 1);
    try {
      await this.participant.run({ actorId: message.senderId, conversationId, conversationKind: message.conversationKind,
        ...(message.mention ? { mention: message.mention } : {}) }, () => this.actor.run(message.senderId, () =>
        this.cardInteraction.run(message.interaction, () => this.handleInboundMessage(message))));
    } finally {
      const remaining = (this.conversationWork.get(conversationId) ?? 1) - 1;
      if (remaining) this.conversationWork.set(conversationId, remaining); else this.conversationWork.delete(conversationId);
      // All binding entry points (new, project, Taskboard, catalog and leave)
      // use the same subscription invalidation boundary.
      if (binding() !== before) {
        await this.refreshRuntimeBinding(conversationId, message.senderId, message.mention);
        await this.options.onSubscriptionsChanged?.();
      }
    }
  }

  private role(conversationId: string, actorId = this.actor.getStore() ?? conversationId): SessionRole {
    return this.options.stateStore.roleFor(conversationId, actorId, this.channel.channel)
      ?? (this.access.isAllowed(actorId) ? "controller" : this.options.stateStore.roleFor(conversationId, "*") ?? "participant");
  }

  private peerIdentity(actorId: string, conversationId: string) { return { accountId: this.options.accountId ?? "standalone", conversationId: bindingRecipient(conversationId), actorId }; }
  private hasAccess(actorId: string, conversationId: string): boolean {
    return this.access.requireAccess(actorId, conversationId).allowed || Boolean(this.options.peer?.sharing?.admitted(this.peerIdentity(actorId, conversationId)));
  }

  private async requireRole(conversationId: string, required: SessionRole): Promise<boolean> {
    if (roleAllows(this.role(conversationId), required)) return true;
    await this.reply(conversationId, `当前权限为 ${this.role(conversationId)}，此操作需要 ${required} 权限。`);
    return false;
  }

  private async handleInboundMessage(message: ChannelMessage): Promise<void> {
    const replyTargetId = message.replyTargetId ?? message.senderId;
    let scopedMessage = replyTargetId === message.senderId
      ? message
      : { ...message, senderId: replyTargetId };
    if (scopedMessage.contextToken) {
      this.options.stateStore.rememberContextToken(replyTargetId, scopedMessage.contextToken);
    }

    // Dedicated personal authority, before chat ACL/session gating. Source actor
    // and provider-confirmed conversation kind must never be rewritten to a room.
    const parsedControl = parseCommand(message.text);
    const control = parsedControl && isReservedChannelCommandToken(parsedControl.name) ? parsedControl : undefined;
    if (control?.name === "join") {
      const sharing = this.options.peer?.sharing;
      if (!sharing) { await this.reply(replyTargetId, "此 Gateway 尚未启用会话共享。"); return; }
      const before = this.executionSession(replyTargetId)?.id;
      const result = await sharing.command(this.peerIdentity(message.senderId, replyTargetId), "join", control.arg, undefined, () => {
        if (this.audienceSuspended || this.executionSession(replyTargetId)?.id !== before) throw new Error("会话绑定已改变，请重新申请。");
      });
      await this.reply(replyTargetId, result.text);
      if (result.bind) await this.bindCatalogSession(replyTargetId, result.bind.threadId, result.bind.hostId);
      return;
    }
    if (control && isIDEApprovalCommand(control.name, control.arg)) {
      const result = await ideApprovalCommand({ service: this.options.ideApprovals, accountId: this.options.accountId,
        providerId: this.options.ideProviderId, channel: this.channel.channel, message, arg: control.arg });
      if (typeof result === "string") await this.reply(replyTargetId, result);
      else await this.replyActionCard(replyTargetId, result);
      return;
    }
    const principal = admissionPrincipal(this.options.accountId, this.options.ideProviderId, this.channel.channel, message);
    if (control?.name === "access") {
      if (!principal || !this.options.admission) { await this.reply(replyTargetId, "无法核验个人来源或准入审批服务未就绪。请从机器人私聊或已核验群聊发送。"); return; }
      try {
        const result = this.options.admission.command(principal, bindingRecipient(replyTargetId), message.conversationKind as "direct" | "group", control.arg);
        if (typeof result === "string") await this.reply(replyTargetId, result); else await this.replyActionCard(replyTargetId, result);
      } catch (error) { await this.reply(replyTargetId, error instanceof Error ? error.message : "准入审批未完成，请重新查看申请。"); }
      return;
    }
    const access = this.access.requireAccess(message.senderId, replyTargetId);
    const shared = Boolean(this.options.peer?.sharing?.admitted(this.peerIdentity(message.senderId, replyTargetId)));
    if (!access.allowed && !shared) {
      if (principal && this.options.admission) {
        let request: AdmissionRequest;
        try {
          request = this.options.admission.observe(principal, bindingRecipient(replyTargetId), message.conversationKind as "direct" | "group");
        } catch {
          console.warn("[codex-im-gateway] admission registration failed");
          await this.reply(replyTargetId, "准入申请未能登记。原消息未提交，请管理员检查准入服务。");
          return;
        }
        // observe() is durable. An unconfirmed reply cannot undo registration.
        try {
          await this.reply(replyTargetId, this.options.admission.requestReceipt(request));
        } catch {
          console.warn("[codex-im-gateway] admission receipt unconfirmed");
          await this.reply(replyTargetId, `准入申请已登记（${request.id}），首次回执送达未确认。原消息未提交，请在获准后重新发送。`);
        }
        return;
      }
      await this.reply(replyTargetId, access.message);
      return;
    }
    if (!access.allowed && shared) {
      const permitted = new Set(["connect", "sessions", "session", "history", "status", "help", "ide", "share", "leave", "unbind", "stop", "approve", "reject", "answer", "skip", "steer", "role"]);
      const bound = this.executionSession(replyTargetId), host = bound && this.sessionHostId(bound);
      const specified = control && /(?:^|\s)--host\s+(\S+)/.exec(control.arg)?.[1];
      if (control && !permitted.has(control.name) || specified && !this.options.peer!.hosts(this.peerIdentity(message.senderId, replyTargetId)).includes(specified)
        || control?.name === "connect" && control.arg.trim() !== "" && !/^use\s+C[1-9]\d*(?:@[a-f0-9-]{36})?$/i.test(control.arg.trim())
        || (!control || !["connect", "sessions", "session", "help", "share", "leave", "unbind", "role"].includes(control.name)) && (!host?.startsWith("peer:") || !this.options.peer!.hosts(this.peerIdentity(message.senderId, replyTargetId)).includes(host))) {
        await this.reply(replyTargetId, "你获得的是指定会话的资源授权。请通过 /sessions 选择已授权会话；此入口不能操作 Gateway 的其他资源。"); return;
      }
    }
    if (message.receivedAt === undefined
      || Date.parse(this.options.stateStore.snapshot.bindingActivity[replyTargetId]?.lastHumanAt ?? "") < message.receivedAt
      || !this.options.stateStore.snapshot.bindingActivity[replyTargetId]?.lastHumanAt)
      this.options.stateStore.recordBindingHumanActivity(replyTargetId, message.receivedAt);
    const directCommand = parseCommand(scopedMessage.text);
    const assertSourceCurrent = this.conversationControlGuard(replyTargetId, "viewer", false);
    const diagnosticOnly = directCommand?.name === "status" || directCommand?.name === "help"
      || directCommand?.name === "queue" && ["", "list"].includes(directCommand.arg.trim());
    if (!diagnosticOnly) {
      scopedMessage = this.options.inboundReferences?.resolve(scopedMessage) ?? scopedMessage;
      scopedMessage = await this.channel.resolveReferences(scopedMessage);
      assertSourceCurrent();
    }
    if (message.unsupportedMessageType) {
      await this.reply(replyTargetId, `当前渠道适配器尚未实现 ${message.unsupportedMessageType} 消息，请改发文字或支持的附件。`);
      return;
    }

    // Only explicit control syntax enters Gateway routing. Ordinary language
    // belongs to Codex, including text mentioning projects, modes or skills.
    const builtIn = parseCommand(scopedMessage.text);
    // Core controls stay available even if installed-skill discovery stalls.
    // Help enriches its own read-only menu after authorization.
    const channelCapabilities = builtIn && mayBeChannelCommand(scopedMessage.text) && !isReservedChannelCommandToken(builtIn.name)
      ? await (this.options.channelCapabilities?.() ?? []) : [];
    assertSourceCurrent();
    const input = classifyChannelInput(scopedMessage.text, channelCapabilities);
    const slashCommand = input.kind === "command" ? input.command : undefined;
    // Shared grants authorize ordinary input to the original resource, not
    // installed Gateway extensions with their own side effects.
    if (slashCommand && !access.allowed && shared && !isReservedChannelCommandToken(slashCommand.name)) {
      await this.reply(replyTargetId, "会话共享授权不包含 Gateway 扩展命令。"); return;
    }
    const commands = slashCommand ? [slashCommand] : undefined;
    if (commands) {
      for (const command of commands) {
        const readBinding = shared && (["leave", "unbind"].includes(command.name) || command.name === "session");
        const required = readBinding ? "viewer" : requiredCommandRole(command.name, command.arg);
        const assertCommandCurrent = this.conversationControlGuard(replyTargetId, required, false);
        if (!await this.requireRole(replyTargetId, required)) return;
        assertCommandCurrent();
        const requiredMode = requiredModeForCommand(command);
        if (requiredMode && !this.modeSettings.enabledModes.includes(requiredMode)) {
          await this.replyModeUnavailable(replyTargetId, requiredMode);
          return;
        }
        const contextRequirement = commandProjectRequirement(command);
        if (contextRequirement === "session-or-project" && !this.executionSession(replyTargetId)) {
          await this.replySessionRequired(replyTargetId);
          return;
        }
        if (
          contextRequirement === "required"
          && !this.ensureBoundProjectContext(replyTargetId)
        ) {
          await this.replyProjectRequired(replyTargetId);
          return;
        }
        try { if (await this.handleCommand(scopedMessage, command, channelCapabilities) === false) return; }
        catch (error) {
          if (!(error instanceof ConnectorSelectionError)) throw error;
          await this.reply(replyTargetId, error.message); return;
        }
      }
      return;
    }

    // Stale buttons/menu callbacks must never turn into terminal keystrokes.
    if (scopedMessage.source || scopedMessage.interaction) {
      await this.reply(replyTargetId, "此操作已不可用，请发送 /help 查看当前命令。"); return;
    }
    if (!this.executionSession(replyTargetId)) {
      if (!message.firstContactHost || !access.allowed) {
        await this.replySessionRequired(replyTargetId);
        return;
      }
      if (!this.modeSettings.enabledModes.includes("session")) { await this.replyModeUnavailable(replyTargetId, "session"); return; }
      if (!await this.requireRole(replyTargetId, "participant")) return;
      try { await this.startFirstSession(scopedMessage, message.firstContactHost); }
      catch (error) {
        if (!(error instanceof ConnectorSelectionError)) throw error;
        await this.reply(replyTargetId, error.message); return;
      }
    }

    if (message.firstContactId) {
      const current = this.executionSession(replyTargetId);
      if (current?.executionGeneration !== message.firstContactId || this.sessionHostId(current) !== message.firstContactHost)
        throw new CodexInterventionError("首次消息的绑定已改变，未转交新的会话。");
    }
    const assertMessageCurrent = this.conversationControlGuard(replyTargetId, "participant", false);
    if (!await this.requireRole(replyTargetId, "participant")) return;
    assertMessageCurrent();
    const items = await this.promptItemsFromMessageWithNotice(scopedMessage);
    if (!items) return;
    assertMessageCurrent();

    if (input.kind === "message" && input.unknownCommand) {
      await this.reply(replyTargetId, `/${input.unknownCommand} 未注册为 Gateway 命令，将按普通消息处理。`);
      assertMessageCurrent();
    }
    if (this.buffers.isActive(replyTargetId)) {
      this.conversationControlGuard(replyTargetId, "participant")();
      this.buffers.appendBatch(replyTargetId, items, scopedMessage.id, this.promptBufferScope(replyTargetId));
      await this.replyActionCard(replyTargetId, createChoiceCard({
        title: "消息已加入合并区",
        body: "可以继续发送内容；准备好后点击“提交合并消息”。",
        fallbackText: "Buffered. Send /prompt done when ready.",
        choices: [{ label: "提交合并消息", command: "prompt", arg: "done", style: "primary" }]
      }));
      return;
    }

    if (await this.handleActiveMessage(scopedMessage, items)) return;
    await this.runCodexTurn(scopedMessage, "", items);
  }

  private async handleCommand(
    message: ChannelMessage,
    command: ChannelCommand,
    channelCapabilities: readonly ChannelCommandCapability[]
  ): Promise<void | false> {
    if (command.name === "status" || command.name === "where") {
      await this.replyStatus(message.senderId);
      return;
    }
    if (command.name === "help") {
      await this.replyHelp(message.senderId, command.arg);
      return;
    }
    if (await this.handleRuntimeCommand(message, command)) return;
    // These native-input paths own a later write-ahead boundary, after async
    // attachment preparation and the source guard. Marking them here would turn
    // a proven preparation refusal into an unknown native acknowledgement.
    // Other commands can mutate local/Taskboard state before native dispatch;
    // retain their conservative boundary so interrupted side effects cannot replay.
    const deferredInputBoundary = command.name === "steer" || command.name === "queue"
      && command.arg.trim().length > 0 && command.arg.trim() !== "list" && !/^cancel(?:\s|$)/.test(command.arg.trim());
    if (!deferredInputBoundary) this.options.inputReceipts?.submitting();
    const capabilityResolution = isReservedChannelCommandToken(command.name)
      ? undefined
      : resolveChannelCapabilityCommand(command, channelCapabilities);
    if (capabilityResolution) {
      switch (capabilityResolution.kind) {
        case "reply":
          await this.reply(message.senderId, capabilityResolution.text);
          return;
        case "run_skill":
          await this.runCodexTurn(message, buildChannelCapabilityPrompt(capabilityResolution));
          return;
        default:
          return assertNeverChannelCapabilityResolution(capabilityResolution);
      }
    }
    switch (command.name) {
      case "share": {
        const sharing = this.options.peer?.sharing;
        if (!sharing) { await this.reply(message.senderId, "此 Gateway 尚未启用会话共享。"); return; }
        const principal = peerPrincipal.getStore()!, browser = /^browser\s+(\d{6})$/.exec(command.arg.trim());
        if (browser) { await this.reply(message.senderId, await sharing.browser(principal, browser[1])); return; }
        const session = this.executionSession(message.senderId), hostId = session && this.sessionHostId(session);
        const result = await sharing.command(principal, "share", command.arg,
          session?.threadId && hostId?.startsWith("peer:") ? { threadId: session.threadId, hostId } : undefined,
          this.conversationControlGuard(message.senderId, "viewer"));
        await this.reply(message.senderId, result.text); return;
      }
      case "connect": {
        if (!this.options.peer) { await this.reply(message.senderId, "此 Gateway 尚未启用远程设备接入。"); return; }
        const guard = this.conversationControlGuard(message.senderId, requiredCommandRole("connect", command.arg), false);
        const principal = peerPrincipal.getStore()!;
        if (!command.arg.trim()) {
          const snapshot = this.connectorSelection.list(principal);
          const selected = this.options.stateStore.getConnectorSelection(principal)?.hostId;
          const defaultHost = this.options.firstContact?.connector;
          const title = "当前聊天的 Connector";
          const body = snapshot.hosts.length ? snapshot.hosts.map((host, i) => {
            const online = this.options.peer!.isOnline?.(host);
            return `C${i + 1} · ${escapeTableMarkdown(this.options.peer!.label(host))}${selected === host ? " · 当前选择" : !selected && host === defaultHost ? " · 账号默认" : ""} · ${online === undefined ? "连接状态未知" : online ? "在线" : "离线"}\n${escapeTableMarkdown(host)}`;
          }).join("\n\n") : "你在当前聊天尚未配对设备。请先启动 Connector，再发送终端显示的完整 /connect 配对命令。";
          const defaultNote = !selected && defaultHost && !snapshot.hosts.includes(defaultHost) ? "未绑定会话的普通消息使用账号的默认开聊设备。设备列表仅显示你有权浏览的目录。\n" : "";
          const note = `${defaultNote}${selected && !snapshot.hosts.includes(selected) ? selected === "local" ? "当前选择：本机 Connector。\n" : "原选择已无授权，请重新选择；未自动切换设备。\n" : ""}切换会更新目录来源，已有会话继续使用原设备。私聊或个人群会话未绑定时，按所选设备的策略开聊。`;
          await this.replyActionCard(message.senderId, createChoiceCard({ title, body, note, fallbackText: [title, body, note].join("\n\n"),
            choices: snapshot.hosts.map((host, i) => ({ label: `切换 C${i + 1}`, command: "connect", arg: `use C${i + 1}@${snapshot.id}`, copyValue: `/connect use C${i + 1}@${snapshot.id}` })) }));
          return;
        }
        const use = /^use\s+(\S+)$/i.exec(command.arg.trim());
        if (use) {
          guard();
          const host = use[1].toLowerCase() === "local" ? "local" : this.connectorSelection.select(principal, use[1], !!this.cardInteraction.getStore());
          if (host === "local") {
            if (this.options.peer.isRouted && !this.options.peer.isRouted(host)) throw new ConnectorSelectionError("此 Gateway 未配置本机 Connector，请通过 /connect 选择已连接的设备。");
            if (!this.access.requireAccess(principal.actorId, principal.conversationId).allowed) throw new ConnectorSelectionError("当前授权不包含本机 Connector。");
            this.options.stateStore.setConnectorSelection(principal, host);
          }
          this.invalidateCatalogs(message.senderId);
          const bound = this.executionSession(message.senderId);
          const location = host === "local" ? "本机 Connector" : `${this.options.peer.label(host)}（${host}）`;
          await this.reply(message.senderId, `当前查看：${location}${host !== "local" && this.options.peer.isOnline?.(host) === false ? "（离线，已保留选择）" : ""}。\n\n${bound ? `当前对话仍绑定「${bound.title}」（${this.sessionHostId(bound)}）；选择目标设备的会话后才会换绑。` : "当前对话尚未绑定会话。"}\n\n/sessions 查看该设备的会话，/project 查看项目。`);
          return;
        }
        if (/^use(?:\s|$)/i.test(command.arg.trim())) throw new ConnectorSelectionError("请先发送 /connect，再使用列表中的切换按钮或 /connect use C编号。");
        await this.reply(message.senderId, "正在请求本机确认设备访问，请在本机终端核对聊天与申请人。");
        const selectionGuard = this.connectorSelection.guard(principal);
        const target = await this.options.peer.connect(command.arg, principal, guard);
        guard(); selectionGuard();
        this.options.stateStore.setConnectorSelection(principal, target.hostId);
        this.invalidateCatalogs(message.senderId);
        const pairedGuard = this.catalogGuard(message.senderId, guard, target.hostId);
        if (target.threadId) {
          const state = await this.runner.inspectThread(target.threadId, target.hostId);
          pairedGuard();
          if (state.persistence === "archived") {
            await this.reply(message.senderId, "设备已配对，指定会话已归档。请在原生 Codex 中恢复后，再通过 /sessions 选择。");
          } else await this.bindCatalogSession(message.senderId, target.threadId, target.hostId, pairedGuard);
        }
        else {
          await this.reply(message.senderId, `设备已配对：${target.label}。请选择要绑定的会话。`);
          await this.handleSessionCommand(message.senderId, `--host ${target.hostId}`, message.id);
        }
        return;
      }
      case "ide": {
        const session = this.executionSession(message.senderId);
        const hostId = session && this.sessionHostId(session);
        if (session?.threadId && hostId?.startsWith("peer:") && this.options.peer?.sharing
          && !this.options.peer.fullIDEAvailable?.(peerPrincipal.getStore()!, { threadId: session.threadId, hostId })) {
          const url = await this.options.peer.sharing.ide(peerPrincipal.getStore()!, { threadId: session.threadId, hostId }, this.conversationControlGuard(message.senderId, "viewer"));
          await this.reply(message.senderId, `[打开共享 Web 编辑器](${url})\n浏览器需通过 /share browser 六位码确认。权限由会话所有者授予；共享编辑器不提供终端。`); return;
        }
        const url = session && await this.options.ideEntry?.(session);
        await this.reply(message.senderId, url ? `${ideEntryLink(url)}\n打开项目编辑器，不会启动新的 Codex 任务。`
          : "当前没有可用的 Web IDE 入口。请先绑定有项目的 session，并在 Gateway 网页端启用对应主机的 Web IDE。");
        return;
      }
      case "inbox": {
        const inbox = this.options.forwardingInbox;
        if (!inbox) { await this.reply(message.senderId, "当前实例尚未启用持久化转发记录。"); return; }
        const [action, id, targetVersion, extra] = command.arg.trim().split(/\s+/);
        const actor = this.actor.getStore() ?? message.senderId;
        const controller = this.role(message.senderId, actor) === "controller";
        if (action === "retry" || action === "cancel") {
          this.conversationControlGuard(message.senderId, "participant")();
          if (!id || extra || action === "retry" && !targetVersion || action === "cancel" && targetVersion)
            throw new CodexInterventionError("操作参数不完整，请重新查看转发记录并使用当前操作。");
          try {
            if (action === "retry") inbox.retry(id, message.senderId, actor, controller, targetVersion);
            else inbox.cancel(id, message.senderId, actor, controller);
          } catch (error) { throw new CodexInterventionError(error instanceof Error ? error.message : "转发操作未完成，请重新查看记录。"); }
          await this.reply(message.senderId, action === "retry" ? "已安排转发这条已保存消息，接收结果以原生回执为准。" : "已取消这条尚未提交的转发；没有停止 Codex 任务。");
          return;
        }
        const items = inbox.items(message.senderId);
        await this.replyActionCard(message.senderId, forwardingCard(items, command.arg.trim(), target =>
          `${this.options.stateStore.getSession(target.sessionId)?.title ?? target.sessionId} · ${target.hostId}`));
        return;
      }
      case "balance":
        await this.handleBalanceCommand(message.senderId);
        return;
      case "project":
      case "projects":
        return await this.handleProjectCommand(message.senderId, command.arg) ? undefined : false;
      case "task":
        this.options.stateStore.setInteractionMode(message.senderId, "task");
        await this.taskboardController.handle(message, command.arg);
        return;
      case "mode":
      case "view":
        await this.handleModeCommand(message, command.arg);
        return;
      case "qa":
        await this.handleModeCommand(message, "qa");
        return;
      case "plan":
        await this.handlePlanCommand(message.senderId, command.arg);
        return;
      case "goal":
        await this.handleGoalCommand(message, command.arg);
        return;
      case "answer":
        await this.reply(message.senderId, this.userInputs.answer(message.senderId, command.arg,
          this.participantOrigin(this.executionSession(message.senderId))));
        return;
      case "skip":
        await this.reply(message.senderId, this.userInputs.skip(message.senderId, command.arg,
          this.participantOrigin(this.executionSession(message.senderId))));
        return;
      case "new":
        return await this.handleNewSessionCommand(message.senderId, command.arg, message.id) ? undefined : false;
      case "sessions":
      case "session":
        if (command.name === "session" && /^safety(?:\s|$)/i.test(command.arg.trim())) {
          await this.handleSafetyCommand(message, command.arg.trim().slice(6).trim());
          return;
        }
        await this.handleSessionCommand(message.senderId, command.arg, message.id);
        return;
      case "history":
        await this.handleHistoryCommand(message.senderId, command.arg);
        return;
      case "follow":
      case "policy":
      case "leave":
      case "unbind":
      case "role":
        await this.handleInterventionSetting(message.senderId, command, message.text);
        return;
      case "intervene":
        await this.handleInterventionChoice(message, command.arg);
        return;
      case "steer":
        {
          const assertCurrent = this.conversationControlGuard(message.senderId, "participant", false);
          const session = this.executionSession(message.senderId);
          assertCurrent();
          const items = await this.promptItemsFromMessageWithNotice({ ...message, text: "" });
          assertCurrent();
          if (items && session) {
            const staged = await this.stagePromptItems(items, session, message);
            assertCurrent();
            await this.handleSteerCommand(message, buildPromptParts(command.arg, staged, channelPromptSource(this.channel.channel)).prompt);
          }
          else if (!session) await this.handleSteerCommand(message, command.arg);
        }
        return;
      case "queue":
        await this.handleQueueCommand(message, command.arg);
        return;
      case "model":
        await this.handleModelCommand(message.senderId, command.arg);
        return;
      case "effort":
        await this.handleEffortCommand(message.senderId, command.arg);
        return;
      case "stream":
        await this.handleStreamCommand(message.senderId, command.arg);
        return;
      case "prompt":
        await this.handlePromptCommand(message, command.arg);
        return;
      case "approve":
        await this.reply(message.senderId, this.approvals.decide(message.senderId, command.arg, "accept"));
        return;
      case "reject":
        await this.reply(message.senderId, this.approvals.decide(message.senderId, command.arg, "decline"));
        return;
      case "stop":
        {
        const session = this.executionSession(message.senderId);
        const assertCurrent = this.controlGuard(message.senderId, session, "controller");
        assertCurrent();
        this.approvals.declineAll(message.senderId);
        this.userInputs.cancelSender(message.senderId);
        let stopResult: "interrupted" | "not-active";
        {
          stopResult = session?.threadId
            ? await this.runner.stop(session.threadId, this.sessionHostId(session), assertCurrent)
            : "not-active";
        }
        await this.reply(
          message.senderId,
          stopResult === "interrupted" ? "已停止当前会话正在执行的任务。" : "当前会话没有正在执行的任务。"
        );
        return;
        }
      default:
        // Registration was established before dispatch. A disappearing handler
        // is an implementation error, never permission to send a control as input.
        await this.reply(message.senderId, "此命令暂不可用，请发送 /help 查看当前命令。");
    }
  }

  private async replyProjectRequired(senderId: string): Promise<void> {
    const fallbackText = "还没有绑定 Codex 项目。发送 /project 选择项目；如果只想继续已有会话，可直接用 /sessions 选择，无需先选项目。";
    await this.replyActionCard(senderId, createChoiceCard({
      title: "先添加一个 Codex 项目",
      body: "还没有绑定项目。点击下方按钮，从 Codex 历史项目中选择。",
      fallbackText,
      choices: [{ label: "选择历史项目", command: "project", arg: "add", style: "primary" }]
    }));
  }

  private firstContactRoute(address: string, actor = this.actor.getStore() ?? address, kind = this.participant.getStore()?.conversationKind) {
    const chat = bindingRecipient(address);
    const account = this.options.firstContact;
    const peer = this.options.peer, store = this.options.stateStore;
    const principal = this.peerIdentity(actor, chat);
    // A private catalog selection cannot create a binding on behalf of a shared group.
    const selection = kind === "direct" || chat !== address ? store.getConnectorSelection(principal) : undefined;
    const host = selection?.hostId ?? account?.connector;
    if (!host || !this.modeSettings.enabledModes.includes("session") || !this.access.requireAccess(actor, chat).allowed
      || !roleAllows(this.role(address, actor), "participant")) return;
    if (!allowsUnboundSession(peer?.unboundSessionPolicy?.(host), account, host, store.isSessionDetached(address))) return;
    if (peer?.isFirstContactOnly?.(host)) {
      if (host !== account?.connector) return;
    } else if (peer?.isRouted?.(host)) {
      if (host.startsWith("peer:") && peer.hasDeviceGrant?.(principal, host) === false) return;
      try { this.connectorSelection.assertAuthorized(principal, host); }
      catch (error) { if (error instanceof ConnectorSelectionError) return; throw error; }
    }
    return { host, selectionRevision: selection?.revision };
  }

  private async replySessionRequired(senderId: string): Promise<void> {
    const expired = this.options.stateStore.getBindingExpiry(senderId, this.options.config.bindingIdleDays)?.endedReason === "idle";
    const next = this.firstContactRoute(senderId) ? "发送普通消息即可在当前设备新建会话，也可以从会话列表中选择。"
      : "先查看会话列表，再使用列表给出的完整切换命令；不会自动恢复旧绑定或启动任务。";
    await this.reply(senderId, copyableChoices(`${expired ? "此 IM 对话因长期没有人工消息已自动解绑；原 session 和任务均保留。\n\n" : ""}当前 IM 对话未绑定任何 session，这条消息未提交给 Codex。${next}`, [
      { label: "查看可绑定会话", value: "/sessions" }, { label: "在当前项目新建会话（需先选择项目）", value: "/new" },
      { label: "新建独立会话", value: "/new --standalone" }, { label: "查看绑定帮助", value: "/help session" }
    ]));
  }

  /** Local conversation state only; never resolve native approvals/questions. */
  clearConversationBindingState(senderId: string): void {
    this.historyPages.delete(senderId);
    this.historyRequests.delete(senderId);
    this.buffers.cancel(senderId);
  }

  private ensureBoundProjectContext(senderId: string): boolean {
    if (this.options.stateStore.getBoundSession(senderId)?.projectBinding) return false;
    const projects = this.options.stateStore.listProjects();
    const activeProject = this.options.stateStore.getActiveProject(senderId);
    if (activeProject && projects.some((project) => project.id === activeProject.id)) {
      this.ensureEnabledMode(senderId);
      return true;
    }
    return false;
  }

  private ensureEnabledMode(senderId: string): void {
    const currentMode = this.options.stateStore.getInteractionMode(senderId);
    if (!this.modeSettings.enabledModes.includes(currentMode)) {
      this.options.stateStore.setInteractionMode(senderId, this.modeSettings.defaultMode);
    }
  }

  private async handleNewSessionCommand(senderId: string, arg: string, sourceId?: string): Promise<boolean> {
    const target = parseNewSessionTarget(arg);
    const store = this.options.stateStore;
    if (target.kind === "invalid" || target.kind === "help") {
      await this.reply(senderId, `${target.kind === "invalid" ? "参数无效；指定项目和独立会话不能同时使用。\n\n" : ""}${NEW_SESSION_USAGE}`);
      return false;
    }
    const selectedHost = this.catalogHost(senderId);
    const assertCurrent = this.catalogGuard(senderId, this.conversationControlGuard(senderId, "participant"), selectedHost);
    if (target.kind === "standalone") {
      if (selectedHost?.startsWith("peer:") || this.options.peer?.isRouted?.(selectedHost ?? "local")) return this.createPeerSession(senderId, selectedHost ?? "local", { standalone: true }, undefined, sourceId);
      // Never reuse the current project's cwd, and never allocate on an inferred remote host.
      assertCurrent();
      fs.mkdirSync(store.standaloneWorkspacesDir, { recursive: true, mode: 0o700 });
      const workspace = fs.mkdtempSync(path.join(store.standaloneWorkspacesDir, "session-"));
      const session = store.createSession(senderId, workspace, undefined, undefined, "session", undefined, { standalone: true, hostId: "local" });
      store.setInteractionMode(senderId, "session");
      await this.reply(senderId, `已新建并绑定本机独立会话：${session.title}\n\n项目：无\n\n工作目录：${session.workspace}\n\n下一条消息将在这个新会话中开始；目录会持久保留。`);
      return true;
    }
    const project = target.kind === "project"
      ? await this.resolveSelectedProject(senderId, target.selector)
      : store.getActiveProject(senderId);
    if (!project) {
      if (target.kind === "current") {
        await this.replyActionCard(senderId, createChoiceCard({
          title: "选择新会话的位置",
          body: "当前没有项目。请选择项目，或新建独立会话。",
          fallbackText: `当前没有项目，不会自动选择其他项目。\n\n${NEW_SESSION_USAGE}`,
          choices: [
            { label: "选择项目", command: "project", arg: "list", style: "primary" },
            { label: "新建独立会话", command: "new", arg: "--standalone" }
          ]
        }));
      }
      return false;
    }
    if (target.kind === "current" && !await this.validateProjectRoute(senderId, project)) return false;
    if (selectedHost && !(this.options.peer?.catalogHosts?.(selectedHost) ?? [selectedHost]).includes(project.hostId ?? "local"))
      throw new ConnectorSelectionError("当前项目属于另一台设备，请通过 /project 选择当前 Connector 的项目后再新建；原绑定未改变。");
    assertCurrent();
    if (project.hostId?.startsWith("peer:") || this.options.peer?.isRouted?.(project.hostId ?? "local")) return this.createPeerSession(senderId, project.hostId ?? "local",
      { cwd: project.workspace, projectId: project.sourceProjectId, projectName: project.name,
        sourceThreadId: this.sessionHostId(this.executionSession(senderId)) === project.hostId ? this.executionSession(senderId)?.threadId : undefined }, project, sourceId);
    const session = store.createSession(senderId, project.workspace, undefined, project.id);
    store.setInteractionMode(senderId, "session");
    await this.reply(senderId, `已在${target.kind === "current" ? "当前" : "指定"}项目“${project.name}”新建并绑定会话：${session.title}\n\n主机：${project.hostId ?? "local"}\n\n工作目录：${session.workspace}\n\n下一条消息将在这个新会话中开始。`);
    return true;
  }

  private async createPeerSession(senderId: string, hostId: string,
    input: import("../codex/backend.js").CodexThreadCreateInput, project?: ManagedProject, sourceId?: string): Promise<boolean> {
    if (!this.runner.createThread) throw new Error("当前后端尚未支持原生会话创建。");
    const assertCurrent = this.catalogGuard(senderId, this.conversationControlGuard(senderId, "participant"), hostId);
    const state = await this.runner.createThread({ ...input, title: "新会话", clientUserMessageId: sourceId ?? randomUUID(), assertCurrent }, hostId);
    assertCurrent();
    if (!state.cwd || state.persistence !== "active" || state.internal
      || project?.sourceProjectId && state.projectId !== project.sourceProjectId)
      throw new Error(`新会话归属未确认，未改变当前绑定。请核对会话 ${state.threadId}，不要重复创建。`);
    await this.bindCatalogSession(senderId, state.threadId, hostId, assertCurrent);
    return true;
  }

  private selectProject(senderId: string, selector: string, candidates: readonly CodexProjectCandidate[], projects: readonly ManagedProject[]) {
    let selected: ReturnType<typeof selectChannelProject>;
    const snapshot = this.projectLists.get(this.catalogActorKey(senderId));
    const nativeChoice = /^([pc][1-9]\d*)@([a-f0-9-]{36})$/i.exec(selector);
    if (nativeChoice) {
      if (nativeChoice[2] !== snapshot?.id) return {
        error: copyableChoices("这张项目卡片已被刷新，请从最新列表重新选择。", [{ label: "刷新项目列表", value: "/project" }])
      };
      selector = nativeChoice[1];
    }
    if (/^[pc][1-9]\d*$/i.test(selector) && !snapshot) return {
      error: copyableChoices("当前没有这份项目列表，请刷新后重新选择。", [{ label: "刷新项目列表", value: "/project" }])
    };
    if (/^[pc][1-9]\d*$/i.test(selector) && snapshot) {
      const saved = snapshot.codes.get(selector.toUpperCase());
      const project = saved?.projectId && projects.find(p => p.id === saved.projectId);
      const candidate = saved?.candidate && candidates.find(c => c.projectId === saved.candidate!.projectId
        && (c.hostId ?? "local") === (saved.candidate!.hostId ?? "local") && c.workspace === saved.candidate!.workspace);
      selected = Date.now() - snapshot.createdAt > 15 * 60_000 || (!project && !candidate) || (saved?.candidate && !candidate)
        ? { error: copyableChoices("项目列表已变化或过期，请刷新后重新选择。", [{ label: "刷新项目列表", value: "/project" }]) }
        : project ? { project } : { candidate: candidate! };
    } else selected = selectChannelProject(selector, projects, candidates, candidate => this.boundProjectForCandidate(candidate, projects));
    if (selected.candidate) {
      const bound = this.boundProjectForCandidate(selected.candidate, projects);
      if (bound) return { project: bound };
    }
    return selected;
  }

  private async resolveSelectedProject(senderId: string, selector: string, catalog?: readonly CodexProjectCandidate[]): Promise<ManagedProject | undefined> {
    const selectedHost = this.catalogHost(senderId);
    const assertCurrent = this.catalogGuard(senderId, this.conversationControlGuard(senderId, "participant"), selectedHost);
    const candidates = catalog ?? await this.codexProjectCandidates();
    assertCurrent();
    this.synchronizeManagedProjects(candidates);
    const projects = this.catalogProjects(senderId, selectedHost);
    const selected = this.selectProject(senderId, selector, candidates, projects);
    if (selected.error) {
      await this.reply(senderId, selected.error);
      return;
    }
    const target = selected.project ?? selected.candidate!;
    if (!await this.validateProjectRoute(senderId, target)) return;
    assertCurrent();
    return selected.project ?? this.options.stateStore.createProject(target.name, target.workspace, {
      sourceProjectId: selected.candidate!.projectId,
      rootPaths: selected.candidate!.rootPaths,
      projectKind: target.projectKind,
      hostId: target.hostId
    });
  }

  private async validateProjectRoute(senderId: string, target: Pick<ManagedProject, "name" | "projectKind" | "hostId">): Promise<boolean> {
    if (target.projectKind === "remote" && !target.hostId) {
      await this.reply(senderId, `远程项目「${target.name}」没有 hostId，暂时无法建立远程路由。`);
      return false;
    }
    if (target.hostId && target.hostId !== "local" && !target.hostId.startsWith("peer:") && this.options.config.codexBackend === "exec") {
      await this.reply(senderId, "纯 CLI 后端不能创建远程项目会话，请切换为 app-server 后端。当前会话未改变。");
      return false;
    }
    return true;
  }

  private async handleProjectCommand(senderId: string, arg: string): Promise<boolean> {
    if (this.cardInteraction.getStore() && /^(?:switch\s+)?[pc][1-9]\d*$/i.test(arg.trim())) {
      await this.reply(senderId, "这张旧项目卡片缺少列表版本，请发送 /project 刷新后重新选择。");
      return false;
    }
    const selectedHost = this.catalogHost(senderId);
    const assertCurrent = this.catalogGuard(senderId, this.conversationControlGuard(senderId, requiredCommandRole("project", arg)), selectedHost);
    const candidates = await this.codexProjectCandidates();
    assertCurrent();
    this.synchronizeManagedProjects(candidates);
    // add is a compatibility alias; discovery alone never creates bindings.
    const input = arg.trim().replace(/^(?:add|a)(?:\s+|$)/i, "");
    const addMatch = /^(c[1-9]\d*)$/i.exec(input);
    if (addMatch) {
      const project = await this.resolveSelectedProject(senderId, input, candidates);
      if (!project) return false;
      assertCurrent();
      this.options.stateStore.activateProject(senderId, project.id);
      this.options.stateStore.setInteractionMode(senderId, "session");
      await this.reply(
        senderId,
        `已绑定并切换 Codex 项目：${project.name}${project.hostId ? `\n远程主机：${project.hostId}` : ""}\n${project.workspace}`
      );
      return true;
    }
    const projects = this.catalogProjects(senderId, selectedHost);
    const detail = /^detail\s+(.+)$/i.exec(input);
    if (detail) {
      const selected = this.selectProject(senderId, detail[1].trim(), candidates, projects);
      if (selected.error) { await this.reply(senderId, selected.error); return false; }
      const project = selected.project ?? selected.candidate!;
      await this.reply(senderId, [`项目详情 · ${project.name}（查看不会切换项目）`, `主机：${project.hostId ?? "local"}`,
        `目录：${project.workspace}`, ...("rootPaths" in project && project.rootPaths?.length ? [`项目根目录：${project.rootPaths.join("、")}`] : []),
        `项目 ID：${selected.project?.sourceProjectId ?? selected.candidate?.projectId ?? selected.project?.id}`].join("\n\n"));
      return false;
    }
    const renameMatch = /^(?:rename|rn)\s+(.+)$/i.exec(input);
    if (renameMatch) {
      const [rawCode, name] = renameMatch[1].split("|").map((value) => value.trim());
      const match = /^p([1-9]\d*)$/i.exec(rawCode ?? "");
      const snapshot = this.projectLists.get(this.catalogActorKey(senderId));
      const savedId = match && snapshot?.codes.get(`P${match[1]}`)?.projectId;
      const project = !match ? undefined : snapshot
        ? Date.now() - snapshot.createdAt <= 15 * 60_000 ? projects.find(p => p.id === savedId) : undefined
        : undefined;
      if (!project || !name) {
        await this.reply(senderId, "用法：/project rename P1|新名称");
        return false;
      }
      const renamed = this.options.stateStore.renameProject(project.id, name);
      await this.reply(senderId, `已修改 Gateway 项目显示名称：${renamed.name}\nCodex App 项目名称和磁盘目录未改变。`);
      return false;
    }
    const deleteMatch = /^(?:delete|d)\s+(.+)$/i.exec(input);
    if (deleteMatch) {
      const match = /^p([1-9]\d*)$/i.exec(deleteMatch[1].trim());
      const snapshot = this.projectLists.get(this.catalogActorKey(senderId));
      const savedId = match && snapshot?.codes.get(`P${match[1]}`)?.projectId;
      const project = !match ? undefined : snapshot
        ? Date.now() - snapshot.createdAt <= 15 * 60_000 ? projects.find(p => p.id === savedId) : undefined
        : undefined;
      if (!project) {
        await this.reply(senderId, "用法：/project delete P1");
        return false;
      }
      try {
        this.options.stateStore.deleteProject(project.id);
        await this.reply(senderId, `已移除 Gateway 项目登记：${project.name}\nCodex App 项目和磁盘目录未删除；刷新目录时仍可能发现该项目。`);
      } catch {
        await this.reply(senderId, "项目下还有任务，请先删除或迁移任务后再移除项目。");
      }
      return false;
    }
    const listingInput = /^(?:list|l|retained(?:\s+page\s+[1-9]\d*)?|page\s+[1-9]\d*)?$/i.exec(input);
    if (listingInput) {
      const retained = /^retained/i.test(input);
      const activeProjectId = this.options.stateStore.getActiveProject(senderId)?.id;
      const codes = new Map<string, { projectId?: string; candidate?: CodexProjectCandidate }>();
      const currentIds = new Set<string>();
      let nextAddIndex = 1;
      const rows = candidates.map(candidate => {
        const bound = this.boundProjectForCandidate(candidate, projects);
        if (bound) currentIds.add(bound.id);
        const code = bound ? `P${projects.findIndex(p => p.id === bound.id) + 1}` : `C${nextAddIndex++}`;
        codes.set(code, bound ? { projectId: bound.id, candidate } : { candidate });
        return { code, name: candidate.name, host: sessionHostLabel(candidate.hostId ?? "local"), workspace: candidate.workspace,
          status: bound && bound.id === activeProjectId ? "当前" : bound ? "已登记" : "可选择" };
      });
      // Historical native registrations remain durable, but do not masquerade
      // as projects currently present in the App or create false name matches.
      const historical = projects.filter(p => !currentIds.has(p.id));
      for (const p of historical) {
        const code = `P${projects.findIndex(item => item.id === p.id) + 1}`;
        codes.set(code, { projectId: p.id });
        if (retained || !p.sourceProjectId) rows.push({ code, name: p.name, host: sessionHostLabel(p.hostId ?? "local"), workspace: p.workspace,
          status: p.id === activeProjectId ? "当前 · 历史登记" : "历史登记" });
      }
      const displayed = retained ? rows.filter(row => row.status.includes("历史登记")) : rows;
      const pageSize = DEFAULT_COMMAND_LIST_SIZE, pages = Math.max(1, Math.ceil(displayed.length / pageSize));
      const page = Math.min(pages, Number(/(?:^|\s)page\s+(\d+)$/i.exec(input)?.[1] ?? 1));
      const pageRows = displayed.slice((page - 1) * pageSize, page * pageSize);
      const key = this.catalogActorKey(senderId);
      const previous = this.projectLists.get(key);
      // Page navigation uses the exact same identities; refresh is explicit.
      if (/(?:^|\s)page/i.test(input) && (!previous || Date.now() - previous.createdAt > 15 * 60_000)) {
        await this.reply(senderId, copyableChoices("项目列表已过期，请刷新后翻页。", [{ label: "刷新项目列表", value: "/project" }])); return false;
      }
      if (/(?:^|\s)page/i.test(input) && previous) {
        if (codes.size !== previous.codes.size || [...codes].some(([code, value]) => JSON.stringify(value) !== JSON.stringify(previous.codes.get(code)))) {
          await this.reply(senderId, copyableChoices("项目目录已变化，请刷新后重新选择。", [{ label: "刷新项目列表", value: "/project" }])); return false;
        }
      }
      for (const [k,v] of this.projectLists) if (Date.now() - v.createdAt > 15 * 60_000 && k !== key) this.projectLists.delete(k);
      const snapshot = previous && /(?:^|\s)page/i.test(input)
        ? { id: previous.id, createdAt: previous.createdAt, codes }
        : { id: randomUUID(), createdAt: Date.now(), codes };
      this.projectLists.set(key, snapshot);
      const title = `${retained ? "历史项目登记" : "Codex 项目"}${selectedHost ? ` · ${this.options.peer?.label(selectedHost) ?? sessionHostLabel(selectedHost)}` : ""} · ${displayed.length} 个 · ${page}/${pages} 页`;
      const table: ChannelTable = { columns: ["编号", "项目", "主机", "状态"].map(label => ({ label })),
        rows: pageRows.map(row => [row.code, compactTableCell(row.name, 32), row.host, row.status]) };
      const body = pageRows.length ? "" : "当前没有可选择的项目。";
      const note = (selectedHost ? `当前目录来源：${selectedHost}\n` : "") + (retained ? "历史登记不会被删除，也不参与当前项目的同名匹配。" : "来自当前 Codex 目录；手工登记及历史项目单独标明。") + "\n查看路径：/project detail 项目编号。";
      const navigation = [
        ...(page > 1 ? [{ label: "上一页", value: `/project ${retained ? "retained " : ""}page ${page - 1}` }] : []),
        ...(page < pages ? [{ label: "下一页", value: `/project ${retained ? "retained " : ""}page ${page + 1}` }] : []),
        ...(!retained && historical.some(p => p.sourceProjectId) ? [{ label: "查看历史登记", value: "/project retained" }] : [])
      ];
      await this.replyActionCard(senderId, createChoiceCard({ title, body, table, note,
        fallbackText: [title, body, renderTextTable(table), note].filter(Boolean).join("\n\n"),
        copyChoices: [...(pageRows.length ? [{ label: "选择项目模板（将“项目编号”替换为上表的 P 或 C 编号）", value: "/project 项目编号" }] : []), ...navigation],
        choices: [...pageRows.map(row => ({ label: `${row.code} ${row.name}`, command: "project" as const, arg: `${row.code}@${snapshot.id}`, copyValue: `/project ${row.code}` })),
          ...navigation.map(item => ({ label: item.label, command: "project" as const, arg: item.value.slice(9) }))] }));
      return false;
    }
    const requestedProject = /^(?:switch)\s+(.+)$/i.exec(input)?.[1]?.trim() ?? input;
    const project = await this.resolveSelectedProject(senderId, requestedProject, candidates);
    if (!project) return false;
    assertCurrent();
    this.options.stateStore.activateProject(senderId, project.id);
    this.options.stateStore.setInteractionMode(senderId, this.modeSettings.defaultMode);
    const fallbackText = [
      `已切换 Codex 项目：${project.name}`,
      project.workspace,
      "请选择接下来要进入的工作模式。"
    ].join("\n");
    await this.replyActionCard(senderId, createChoiceCard({
      title: `已切换到 ${conciseButtonLabel(project.name, 28)}`,
      template: "green",
      body: `${project.workspace}\n\n请选择此渠道已开放的工作模式。`,
      fallbackText,
      choices: this.modeChoices(this.modeSettings.defaultMode)
    }));
    return true;
  }

  private async handleModeCommand(message: ChannelMessage, arg: string): Promise<void> {
    const senderId = message.senderId;
    const assertCurrent = this.conversationControlGuard(senderId, requiredCommandRole("mode", arg));
    const project = this.options.stateStore.getActiveProject(senderId);
    if (!project) {
      await this.replyActionCard(senderId, createChoiceCard({
        title: "先选择项目",
        body: "三种工作模式都归属于当前项目。",
        fallbackText: "请先选择项目。",
        choices: [{ label: "选择项目", command: "project", arg: "list", style: "primary" }]
      }));
      return;
    }
    const requested = normalizeMode(arg);
    if (!requested) {
      await this.replyModeCard(senderId, project);
      return;
    }
    if (!this.modeSettings.enabledModes.includes(requested)) {
      await this.replyModeUnavailable(senderId, requested);
      return;
    }
    if (requested === "task") {
      this.options.stateStore.setInteractionMode(senderId, "task");
      await this.taskboardController.handle(message, "list");
      return;
    }
    if (requested === "session") {
      const existing = this.options.stateStore.listSessions()
        .filter((session) => (
          session.senderId === senderId && session.projectId === project.id && session.mode !== "qa"
        ))
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
      const session = existing
        ? this.options.stateStore.activateSession(existing.id)
        : this.options.stateStore.createSession(senderId, project.workspace, undefined, project.id);
      this.options.stateStore.setInteractionMode(senderId, "session");
      await this.replyActionCard(senderId, createChoiceCard({
        title: "已进入会话模式",
        template: "green",
        body: `项目：${project.name}\n会话：${session.title}\n\n直接发送自然语言即可继续协作。`,
        fallbackText: `已进入会话模式：${project.name} / ${session.title}`,
        choices: [
          { label: "选择会话", command: "sessions", arg: "", style: "primary" },
          { label: "计划模式", command: "plan", arg: "toggle" },
          { label: "查看目标", command: "goal", arg: "" }
        ]
      }));
      return;
    }
    const knowledgeBase = this.resolveQaContext(project);
    if (!knowledgeBase) {
      await this.replyActionCard(senderId, createChoiceCard({
        title: "尚未绑定 llm-wiki",
        body: `项目“${project.name}”还没有绑定知识库。请先在渠道后台的“知识库”页面完成绑定。`,
        fallbackText: `项目“${project.name}”尚未绑定 llm-wiki，请在渠道后台完成绑定。`,
        choices: [
          { label: "切换项目", command: "project", arg: "list", style: "primary" },
          ...this.modeChoices().filter((choice) => choice.arg !== "qa")
        ]
      }));
      return;
    }
    try {
      await this.llmWiki.inspect(knowledgeBase);
    } catch (error) {
      await this.replyActionCard(senderId, createChoiceCard({
        title: "知识库暂不可用",
        template: "red",
        body: `${knowledgeBase.name}\n${error instanceof Error ? error.message : String(error)}`,
        fallbackText: `知识库“${knowledgeBase.name}”暂不可用。`,
        choices: [
          { label: "重试", command: "mode", arg: "qa", style: "primary" },
          ...this.modeChoices().filter((choice) => choice.arg !== "qa")
        ]
      }));
      return;
    }
    const current = this.options.stateStore.getActiveQaSession(senderId);
    assertCurrent();
    const reusable = current?.projectId === project.id && current.knowledgeBaseId === knowledgeBase.id
      ? current
      : this.options.stateStore.listSessions()
        .filter((session) => (
          session.senderId === senderId
          && session.projectId === project.id
          && session.mode === "qa"
          && session.knowledgeBaseId === knowledgeBase.id
        ))
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    const session = reusable
      ? this.options.stateStore.activateSession(reusable.id)
      : this.options.stateStore.createSession(
          senderId,
          project.workspace,
          `问答 · ${knowledgeBase.name}`,
          project.id,
          "qa",
          knowledgeBase.id
        );
    this.options.stateStore.setInteractionMode(senderId, "qa");
    await this.replyActionCard(senderId, createChoiceCard({
      title: "已进入问答模式",
      template: "green",
      body: `当前项目：${project.name}\n知识库：${knowledgeBase.name}\n\nCodex 会在项目目录中工作，并按问题自主调用 llm-wiki 的只读检索工具。`,
      fallbackText: `已进入问答模式：项目 ${project.name}，知识库 ${knowledgeBase.name}`,
      choices: [
        { label: "查看当前上下文", command: "status", arg: "", style: "primary" },
        ...this.modeChoices("qa").filter((choice) => choice.arg !== "qa")
      ]
    }));
  }

  private async replyModeCard(senderId: string, project: ManagedProject): Promise<void> {
    const active = this.options.stateStore.getInteractionMode(senderId);
    const knowledgeBase = this.resolveQaContext(project);
    await this.replyActionCard(senderId, createChoiceCard({
      title: `当前项目 · ${conciseButtonLabel(project.name, 24)}`,
      body: [
        project.workspace,
        `当前模式：${formatInteractionMode(active)}`,
        `问答知识库：${knowledgeBase?.name ?? "未绑定"}`
      ].join("\n"),
      fallbackText: `当前项目 ${project.name}，当前模式 ${formatInteractionMode(active)}`,
      choices: this.modeChoices(active)
    }));
  }

  private modeChoices(active?: ProjectInteractionMode): ChannelChoice[] {
    return this.modeSettings.enabledModes.map((mode): ChannelChoice => {
      switch (mode) {
        case "session":
          return { label: "会话模式", command: "mode", arg: mode, style: active === mode ? "primary" : "default" };
        case "task":
          return { label: "任务模式", command: "mode", arg: mode, style: active === mode ? "primary" : "default" };
        case "qa":
          return { label: "问答模式", command: "mode", arg: mode, style: active === mode ? "primary" : "default" };
        default:
          return assertNeverMode(mode);
      }
    });
  }

  private async replyModeUnavailable(senderId: string, requested: ProjectInteractionMode): Promise<void> {
    const active = this.options.stateStore.getInteractionMode(senderId);
    await this.replyActionCard(senderId, createChoiceCard({
      title: "此渠道未开放该模式",
      template: "orange",
      body: `${formatInteractionMode(requested)}未在渠道配置中启用。可直接选择当前渠道开放的模式。`,
      fallbackText: `${formatInteractionMode(requested)}未在渠道配置中启用。`,
      choices: this.modeChoices(active)
    }));
  }

  private async handlePlanCommand(senderId: string, arg: string): Promise<void> {
    this.assertSessionCapability(senderId, "collaborationModes");
    const session = this.executionSession(senderId);
    if (!session) {
      await this.replyActionCard(senderId, createChoiceCard({
        title: "尚未进入可执行会话",
        body: "先进入会话或问答模式，再切换 Codex 的计划模式。",
        fallbackText: "请先进入会话或问答模式。",
        choices: [{ label: "会话模式", command: "mode", arg: "session", style: "primary" }]
      }));
      return;
    }
    const input = arg.trim().toLowerCase();
    if (input && !["on", "plan", "off", "default", "toggle"].includes(input)) {
      await this.reply(senderId, "用法：/plan [on|off|toggle]。未更改当前计划模式。");
      return;
    }
    const requested = input === "on" || input === "plan"
      ? "plan"
      : input === "off" || input === "default"
        ? "default"
        : "toggle";
    const updated = await this.applyNativeExecutionSettings(senderId, { collaborationMode: requested }, this.conversationControlGuard(senderId, "controller"));
    if (!updated) return;
    const mode = updated.collaborationMode;
    await this.replyActionCard(senderId, createChoiceCard({
      title: mode === "plan" ? "已开启计划模式" : "已回到普通对话",
      template: mode === "plan" ? "blue" : "green",
      body: mode === "plan"
        ? "下一条消息起，Codex 会在同一会话中使用原生计划能力，并正常回复澄清问题和方案。"
        : "原生会话已切回普通模式，下一轮开始生效。",
      fallbackText: mode === "plan" ? "已开启 Codex 计划模式。" : "已回到普通对话。",
      choices: [
        { label: mode === "plan" ? "回到普通对话" : "切到计划模式", command: "plan", arg: "toggle", style: "primary" },
        { label: "查看目标", command: "goal", arg: "" }
      ]
    }));
  }

  private async handleGoalCommand(message: ChannelMessage, arg: string): Promise<void> {
    const senderId = message.senderId;
    this.assertSessionCapability(senderId, "goals");
    const session = this.executionSession(senderId);
    if (!session?.threadId) {
      await this.replyActionCard(senderId, createChoiceCard({
        title: "当前项目尚未开始会话",
        body: "Codex 目标绑定到具体会话。先选择工作模式并开始协作，创建 thread 后即可用原生目标卡片设置。",
        fallbackText: "当前项目尚未创建 Codex thread，暂时不能设置目标。",
        choices: [
          { label: "会话模式", command: "mode", arg: "session", style: "primary" },
          { label: "问答模式", command: "mode", arg: "qa" }
        ]
      }));
      return;
    }
    const input = arg.trim();
    const assertCurrent = this.controlGuard(senderId, session, requiredCommandRole("goal", input));
    const replyToOriginalSource = async (reply: () => Promise<void>) => {
      // A successful native mutation is already applied to the original thread.
      // Retire only its stale presentation; throwing the pre-write guard here
      // would falsely report "not submitted" and could invite another mutation.
      try { assertCurrent(); } catch { return; }
      await reply();
    };
    if (/^(?:new|form|set)$/i.test(input)) {
      const project = this.options.stateStore.getActiveProject(senderId);
      await this.replyTaskCard(message, createGoalFormCard(project?.name ?? "当前项目"));
      return;
    }
    if (/^clear$/i.test(input)) {
      assertCurrent();
      await this.runner.clearGoal(session.threadId, this.sessionHostId(session), assertCurrent);
      await replyToOriginalSource(() => this.reply(senderId, "已清除当前 Codex 目标。"));
      return;
    }
    const statusMatch = /^(pause|resume|complete)$/i.exec(input);
    if (statusMatch) {
      const status = ({ pause: "paused", resume: "active", complete: "complete" } as const)[
        statusMatch[1].toLowerCase() as "pause" | "resume" | "complete"
      ];
      assertCurrent();
      const goal = await this.runner.setGoal(session.threadId, { status }, this.sessionHostId(session), assertCurrent);
      await replyToOriginalSource(() => this.replyGoalCard(message, goal));
      return;
    }
    const setMatch = /^(?:set\s+)?(.+)$/is.exec(input);
    if (setMatch && input) {
      const objective = setMatch[1].trim();
      assertCurrent();
      const goal = await this.runner.setGoal(
        session.threadId,
        { objective, status: "active" },
        this.sessionHostId(session),
        assertCurrent
      );
      await replyToOriginalSource(() => this.replyGoalCard(message, goal));
      return;
    }
    assertCurrent();
    const goal = await this.runner.getGoal(session.threadId, this.sessionHostId(session));
    await replyToOriginalSource(() => this.replyGoalCard(message, goal));
  }

  private async replyGoalCard(message: ChannelMessage, goal: CodexThreadGoal | undefined): Promise<void> {
    const senderId = message.senderId;
    if (!goal) {
      const project = this.options.stateStore.getActiveProject(senderId);
      await this.replyTaskCard(message, createGoalFormCard(project?.name ?? "当前项目"));
      return;
    }
    await this.replyActionCard(senderId, createChoiceCard({
      title: `目标 · ${formatGoalStatus(goal.status)}`,
      template: goal.status === "complete" ? "green" : goal.status === "blocked" ? "red" : "blue",
      body: [
        goal.objective,
        `已使用 ${goal.tokensUsed} tokens · ${formatDuration(goal.timeUsedSeconds)}`,
        goal.tokenBudget ? `预算 ${goal.tokenBudget} tokens` : "未设置 token 预算",
        "继续直接发送消息，Codex 会在这个目标下正常回复；清除目标后回到无目标的普通对话。"
      ].join("\n\n"),
      fallbackText: `Codex 目标：${goal.objective}（${formatGoalStatus(goal.status)}）`,
      choices: goal.status === "active"
          ? [
            { label: "暂停目标", command: "goal", arg: "pause", style: "primary" },
            { label: "标记完成", command: "goal", arg: "complete" },
            { label: "修改目标", command: "goal", arg: "form" },
            { label: "清除目标", command: "goal", arg: "clear" }
          ]
        : [
            { label: "继续目标", command: "goal", arg: "resume", style: "primary" },
            { label: "修改目标", command: "goal", arg: "form" },
            { label: "清除目标", command: "goal", arg: "clear" }
          ]
    }));
  }

  private cardSessionContext(session?: ManagedSession): string | undefined {
    if (!session) return;
    const host = this.sessionHostId(session) ?? "local";
    return sessionHeadingContext(session, this.options.peer?.label(host) ?? sessionHostLabel(host));
  }

  private executionSession(senderId: string): ManagedSession | undefined {
    const session = this.options.stateStore.getBoundSession(senderId);
    if (!session) return undefined;
    const project = this.options.stateStore.getActiveProject(senderId);
    const mode = this.options.stateStore.getInteractionMode(senderId);
    if (mode === "qa" && (!project || session.knowledgeBaseId !== this.resolveQaContext(project)?.id)) return undefined;
    return session;
  }

  private currentRuntimeObservation(scope: RuntimeObservationScope): boolean {
    if (this.audienceSuspended || scope.accountId !== (this.options.accountId ?? "standalone")) return false;
    this.options.stateStore.refresh();
    const session = this.executionSession(scope.conversationId);
    return Boolean(session && session.id === scope.sessionId && session.threadId === scope.threadId
      && (this.sessionHostId(session) ?? "local") === scope.hostId
      && sessionExecutionStamp(this.options.stateStore, session) === scope.bindingStamp
      && (scope.origin === "web" ? scope.actorId === "web-admin"
        && this.options.administrativeRuntimeAccess?.(scope.sessionId, scope.hostId) === true
        : this.hasAccess(scope.actorId, scope.conversationId) && roleAllows(this.role(scope.conversationId, scope.actorId), "viewer")));
  }

  private runtimeScope(conversationId: string, session: ManagedSession, actorId = this.actor.getStore() ?? conversationId,
    mention?: RuntimeObservationScope["mention"]): RuntimeObservationScope {
    if (!session.threadId) throw new RuntimeError("scope", "当前绑定没有运行资源");
    return { sessionId: session.id, threadId: session.threadId, hostId: this.sessionHostId(session) ?? "local",
      conversationId, actorId, accountId: this.options.accountId ?? "standalone",
      bindingStamp: sessionExecutionStamp(this.options.stateStore, session), ...(mention ? { mention } : {}) };
  }

  /** Binding/settings mutations do not become task writes. Failure to obtain a
   * fresh read is reported by follow status, never a reason to undo a binding. */
  private async refreshRuntimeBinding(conversationId: string, actorId: string, mention?: RuntimeObservationScope["mention"]): Promise<void> {
    try {
      const session = this.executionSession(conversationId);
      if (!session?.threadId || !this.runner.backendInfo?.(this.sessionHostId(session)).runtime) return;
      const scope = this.runtimeScope(conversationId, session, actorId, mention);
      await this.runtimeObserver.refreshPresentation(scope);
      if (session.follow !== false && !this.runtimeObserver.followStatus(scope)) {
        const state = await this.runner.inspectThread(scope.threadId, scope.hostId);
        if (state.resource && this.currentRuntimeObservation(scope)) this.runtimeObserver.follow(scope, state.resource);
      }
      await this.runtimeObserver.synchronize(scope);
      this.runtimeObserver.start();
    } catch { console.warn("[agent-bridge] runtime-subscription-refresh-unconfirmed"); }
  }

  private runtimeDisplayText(scope: RuntimeObservationScope, text: string): string {
    let url: string | undefined;
    try {
      const session = this.options.stateStore.getSession(scope.sessionId);
      if (session && this.currentRuntimeObservation(scope)) url = this.options.ideProgressEntry?.(session);
    } catch { /* Optional IDE metadata must not invent another target. */ }
    return withIDEEntry(text, url, { atEnd: true });
  }

  private runtimeInterruptControl(hostId: string): "request" | "hidden" {
    try { return this.runner.backendInfo(hostId).runtime?.operations.interrupt.supported ? "request" : "hidden"; }
    catch { return "hidden"; } // Retiring a saved card must not require a live endpoint.
  }

  /** Help reads existing configuration only. It neither probes native writers
   * nor changes the selected device, mode, role or binding. */
  private async replyHelp(senderId: string, topic: string): Promise<void> {
    const assertCurrent = this.conversationControlGuard(senderId, "viewer", false);
    const extensions = await observeStatus(async () => await this.options.channelCapabilities?.() ?? []);
    assertCurrent();
    const session = this.executionSession(senderId);
    const host = session ? this.sessionHostId(session)
      : this.options.stateStore.getConnectorSelection(this.catalogPrincipal(senderId))?.hostId;
    let backendUnavailable = Boolean(host && offlineConnectorLabel(this.options.peer, host));
    let info: ReturnType<CodexBridgeBackend["backendInfo"]> | undefined;
    if (!backendUnavailable) {
      try { info = this.runner.backendInfo?.(host); }
      catch { backendUnavailable = true; }
    }
    const project = this.options.stateStore.getActiveProject(senderId);
    const context: CommandHelpContext = { runtime: info?.runtime, backendCapabilities: info?.runtime ? undefined : info?.capabilities,
      backendUnavailable, taskboardAvailable: Boolean(this.options.taskboard),
      enabledModes: this.modeSettings.enabledModes, qaAvailable: Boolean(project && this.resolveQaContext(project)) };
    const capabilities = extensions.available ? extensions.value : [];
    const text = info?.runtime ? runtimeHelp(info.runtime, topic, { ...context, capabilities }) : channelHelpText(capabilities, topic, context);
    await this.replyActionCard(senderId, createMainMenuCard(
      extensions.available ? text : text + "\n扩展清单暂时无法读取，以上为内置命令。", commandHelpChoices(topic, context)));
  }

  /** Common operation routing consumes declared semantics. Unrelated Gateway
   * controls remain usable while the execution device is disconnected. */
  private async handleRuntimeCommand(message: ChannelMessage, command: ChannelCommand): Promise<boolean> {
    const route = runtimeCommandTarget(command);
    if (route === "gateway" || route === "record") return false;
    const session = this.executionSession(message.senderId);
    const selectedHost = route === "catalog" ? this.catalogHost(message.senderId)
      : this.options.stateStore.getConnectorSelection(this.catalogPrincipal(message.senderId))?.hostId;
    const hostId = route === "catalog" ? selectedHost ?? this.options.stateStore.getActiveProject(message.senderId)?.hostId
      : session ? this.sessionHostId(session) ?? "local" : selectedHost;
    if (!hostId) return false;
    const descriptor = this.runner.backendInfo?.(hostId).runtime;
    if (!descriptor) return false;
    const restriction = runtimeCommandRestriction(descriptor, command);
    if (restriction) { await this.reply(message.senderId, restriction); return true; }
    if (command.name === "qa" || command.name === "mode" && command.arg.trim() === "qa") {
      await this.reply(message.senderId, "现有 QA 工作流依赖结构化工具调用，终端工作流适配尚未完成；未改变模式或发送输入。"); return true;
    }
    if (command.name === "new" || command.name === "session" && /^(?:new|rename|close)(?:\s|$)/.test(command.arg.trim())) {
      await this.handleRuntimeLifecycle(message, command, hostId); return true;
    }
    if (!session?.threadId) return false;
    if (command.name === "follow") {
      await this.handleRuntimeFollow(message, command.arg.trim(), session); return true;
    }
    if (command.name === "history" || command.name === "stop") {
      const assertCurrent = this.controlGuard(message.senderId, session, command.name === "stop" ? "controller" : "viewer");
      const state = await this.runner.inspectThread(session.threadId, hostId); assertCurrent();
      if (!state.resource) throw new RuntimeError("changed", "运行资源类型已改变");
      if (command.name === "history") { await this.runtimeScreen(message.senderId, session, state.resource, assertCurrent); return true; }
      if (!this.runner.runtimeInterrupt) throw new RuntimeError("unsupported", "Connector 中断接口未就绪");
      this.options.inputReceipts?.submitting({ sessionId: session.id, hostId, threadId: session.threadId });
      const result = await this.runner.runtimeInterrupt({ threadId: session.threadId, target: state.resource,
        clientUserMessageId: this.options.inputReceipts?.currentId() ?? message.id, assertCurrent }, hostId);
      assertCurrent();
      await this.reply(message.senderId, result.kind === "not-active" ? "终端当前没有报告运行中的任务，未发送中断。"
        : `已请求终端中断。观察结果：${({ stopped: "已停止运行", exited: "进程已退出", still_working: "仍在运行", unknown: "未确认" })[result.observation ?? "unknown"]}。`);
      return true;
    }
    return false;
  }

  private async handleRuntimeLifecycle(message: ChannelMessage, command: ChannelCommand, hostId: string): Promise<void> {
    if (!await this.requireRole(message.senderId, "controller")) return;
    if (!this.runner.runtimeLifecycle) throw new RuntimeError("unsupported", "Connector 尚未提供生命周期接口");
    const action = command.name === "new" ? "new" : command.arg.trim().split(/\s/, 1)[0];
    const arg = command.name === "new" ? command.arg : command.arg.trim().slice(action.length).trim();
    const assertCurrent = action === "new"
      ? this.catalogGuard(message.senderId, this.conversationControlGuard(message.senderId, "controller"), hostId)
      : this.controlGuard(message.senderId, this.executionSession(message.senderId), "controller");
    const clientUserMessageId = this.options.inputReceipts?.currentId() ?? message.id;
    let input: RuntimeLifecycleInput;
    if (action === "new") {
      const parsed = parseRuntimeCreateCommand(arg);
      if (!parsed) { await this.reply(message.senderId, RUNTIME_CREATE_USAGE); return; }
      // An explicit directory is scoped to the selected Connector. The prior
      // chat binding may still belong to another device until create succeeds.
      // Only an omitted directory inherits and validates the active project.
      const project = parsed.cwd ? undefined : this.options.stateStore.getActiveProject(message.senderId);
      if (project && (project.hostId ?? "local") !== hostId) throw new RuntimeError("scope", "当前项目属于另一台设备，请先选择目标项目");
      const cwd = parsed.cwd ?? project?.workspace;
      if (!cwd) { await this.reply(message.senderId, "请先选择项目，或用 --cwd 指定设备上的绝对目录。\n\n" + RUNTIME_CREATE_USAGE); return; }
      const endpoint = this.runner.backendInfo(hostId).runtime!.endpointId;
      const projectId = !parsed.cwd && project?.sourceProjectId ? bindingResourceRef(project.sourceProjectId, endpoint).id : undefined;
      input = { action: "create", ...parsed, cwd, projectId, clientUserMessageId, assertCurrent };
    } else {
      const session = this.executionSession(message.senderId);
      if (!session?.threadId) { await this.reply(message.senderId, "请先绑定要管理的终端。"); return; }
      if (action === "close" && arg !== "--confirm") {
        await this.reply(message.senderId, "此操作会结束当前终端进程；App 结束指定终端，TUI 关闭面板。若要执行，请发送 /session close --confirm。解绑请使用 /unbind。"); return;
      }
      if (action === "rename" && !arg) { await this.reply(message.senderId, "用法：/session rename 新名称。App 仅能修改独占终端的标签页名称。"); return; }
      const state = await this.runner.inspectThread(session.threadId, hostId); assertCurrent();
      if (!state.resource) throw new RuntimeError("changed", "目标已不再是运行资源");
      input = { action: action === "rename" ? "rename" : "close", threadId: session.threadId, target: state.resource,
        ...(action === "rename" ? { title: arg } : {}), clientUserMessageId, assertCurrent } as RuntimeLifecycleInput;
    }
    const result = await this.runner.runtimeLifecycle(input, hostId); assertCurrent();
    if (result.phase !== "confirmed" || !result.result) {
      await this.reply(message.senderId, result.phase === "not-sent" ? "生命周期操作未提交，原绑定未改变。请核对参数和运行接口状态。"
        : `${result.phase === "partial" ? "已创建面板，但后续启动未完成" : "生命周期操作结果尚未确认"}；未重放操作，原绑定未改变。${result.created ? `已确认资源：${result.created.id}。` : ""}请在 Herdr 中核对。`); return;
    }
    if (result.result.kind === "created") {
      await this.bindCatalogSession(message.senderId, resourceBindingId(result.result.resource.ref), hostId, assertCurrent);
    } else if (result.result.kind === "renamed") {
      const session = this.executionSession(message.senderId);
      if (session) this.options.stateStore.renameSession(session.id, result.result.resource.title);
      this.invalidateCatalogs(message.senderId);
      await this.reply(message.senderId, `名称已更新：${result.result.resource.title}。`);
    } else if (result.result.kind === "closed") await this.reply(message.senderId, result.result.scope === "pane" ? "已关闭指定终端面板。" : "已结束指定终端进程；布局和历史由 Herdr 按原生规则处理。");
  }

  private async handleRuntimeFollow(message: ChannelMessage, arg: string, session: ManagedSession): Promise<void> {
    if (arg === "primary") {
      await this.reply(message.senderId, "当前终端接口没有结构化审批路由；请在 Herdr 中处理终端交互。跟随和绑定未改变。"); return;
    }
    if (!["", "on", "off", "sync", "sync --retry-delivery"].includes(arg)) {
      await this.reply(message.senderId, "用法：/follow [on|off|sync]。跟随只读取终端状态和画面，不提交或停止任务。"); return;
    }
    const retry = arg === "sync --retry-delivery";
    if (retry && (!/^\/follow\s+sync\s+--retry-delivery\s*$/i.test(message.text.trim())
      || !await this.requireRole(message.senderId, "controller"))) return;
    const guard = this.controlGuard(message.senderId, session, retry ? "controller" : arg ? "participant" : "viewer");
    guard();
    const scope = this.runtimeScope(message.senderId, session);
    if (arg === "off") {
      this.options.stateStore.setSessionFollow(session.id, false);
      await this.runtimeObserver.synchronize(scope);
      await this.reply(message.senderId, "终端持续跟随已关闭。已提交输入的回执恢复和结果投递保留，远端任务继续运行。"); return;
    }
    const enabled = session.follow !== false || arg === "on";
    if (arg && !enabled) {
      await this.reply(message.senderId, "持续跟随已关闭，未同步。可用 /follow on 开启；不会向终端发送输入。"); return;
    }
    if (arg) {
      const state = await this.runner.inspectThread(scope.threadId, scope.hostId); guard();
      if (!state.resource) throw new RuntimeError("changed", "运行资源类型已改变");
      this.runtimeObserver.follow(scope, state.resource);
      if (arg === "on") this.options.stateStore.setSessionFollow(session.id, true);
      await this.runtimeObserver.synchronize(scope, retry);
    }
    const status = this.runtimeObserver.followStatus(scope);
    await this.reply(message.senderId, `终端持续跟随：${enabled ? "开启" : "关闭"}。\n\n${status?.lastSyncedAt
      ? `最近成功读取：${new Date(status.lastSyncedAt).toLocaleString("zh-CN", { hour12: false })}。`
      : "尚未取得跟随快照，可用 /follow on 建立订阅。"}\n只读取当前终端；空闲不等于任务成功。/stream 控制过程展示。`);
  }

  private async runtimeScreen(senderId: string, session: ManagedSession, target: RuntimeResource, assertCurrent: () => void): Promise<void> {
    if (!this.runner.runtimeRead || !session.threadId) throw new RuntimeError("unsupported", "Connector 画面读取接口未就绪");
    const output = await this.runner.runtimeRead(session.threadId, this.sessionHostId(session)); assertCurrent();
    const after = await this.runner.inspectThread(session.threadId, this.sessionHostId(session)); assertCurrent();
    if (!after.resource) throw new RuntimeError("changed", "运行资源类型已改变");
    assertSameReadTarget(target, after.resource);
    if (output.ref.endpointId !== target.ref.endpointId || output.ref.id !== target.ref.id) throw new RuntimeError("changed", "画面来自其他终端");
    await this.reply(senderId, "这是当前终端画面，不是结构化对话历史。\n\n" + terminalScreenText(output));
  }

  /** Separate input semantic, shared source ACL/file transport/presentation.
   * No Codex turn, assistant final, approval answer or action block is inferred
   * from a terminal screen. The short handoff ends before observation starts. */
  async submitWebRuntimeInput(sessionId: string, text: string, items: PromptBufferItem[]): Promise<void> {
    const session = this.options.stateStore.getSession(sessionId);
    if (!session?.threadId) throw new RuntimeError("scope", "当前绑定没有运行资源");
    const scope: RuntimeObservationScope = { ...this.runtimeScope(session.senderId, session, "web-admin"), origin: "web" };
    const guard = () => {
      this.options.assertRuntimeWritable?.();
      if (!this.currentRuntimeObservation(scope)) throw new RuntimeError("scope", "Web 管理入口仅可操作当前绑定的托管 Connector；消息未提交。");
    };
    guard();
    await peerPrincipal.run(runtimeObservationPrincipal(scope), async () => {
      const state = await this.runner.inspectThread(scope.threadId, scope.hostId); guard();
      if (!state.resource) throw new RuntimeError("changed", "运行资源类型已改变");
      const id = this.options.inputReceipts?.capture()?.currentId();
      if (!id) throw new RuntimeError("scope", "Web 输入缺少持久化来源标识");
      await this.runRuntimeInput({ id, senderId: session.senderId, text, attachments: [], raw: {} }, text, items, session,
        state.resource, undefined, { scope, guard });
    });
  }

  private async runRuntimeInput(message: ChannelMessage, text: string, items: PromptBufferItem[], session: ManagedSession,
    target: RuntimeResource, buffered?: { submitting: () => void; accepted: () => void },
    administrative?: { scope: RuntimeObservationScope; guard: () => void }): Promise<void> {
    if (!session.threadId || !this.runner.runtimeSend) throw new RuntimeError("unsupported", "当前 Connector 未提供终端输入接口");
    const assertCurrent = administrative?.guard ?? this.controlGuard(message.senderId, session, "participant");
    assertCurrent();
    if (this.submittingSessions.has(session.id)) throw new ForwardingDeferredError("上一条输入尚在交接，当前消息暂缓转发。");
    const marker = {}; this.submittingSessions.set(session.id, marker);
    const source = this.options.inputReceipts?.capture();
    let observation: string | undefined, entered = false, confirmed = false;
    try {
      const hostId = this.sessionHostId(session) ?? "local";
      const staged = await stageTurnAttachments(this.runner, items, { accountId: this.options.accountId, conversationId: bindingRecipient(message.senderId),
        sessionId: session.id, threadId: session.threadId, hostId, maxBytes: this.options.config.maxInboundBytes });
      assertCurrent();
      const prompt = buildPromptParts(text, staged, administrative ? "Web" : channelPromptSource(this.channel.channel)).prompt;
      const origin = this.participantOrigin(session);
      const scope: RuntimeObservationScope = administrative?.scope ?? { sessionId: session.id, threadId: session.threadId, hostId,
        conversationId: message.senderId, actorId: this.actor.getStore() ?? message.senderId,
        accountId: this.options.accountId ?? "standalone", bindingStamp: sessionExecutionStamp(this.options.stateStore, session),
        ...(origin?.mention ? { mention: origin.mention } : {}) };
      const clientUserMessageId = source?.currentId() ?? message.id;
      if (!clientUserMessageId?.trim()) throw new RuntimeError("scope", "输入缺少可核验的消息来源标识");
      observation = this.runtimeObserver.begin(scope, target, clientUserMessageId, runtimeInputFingerprint(target, prompt));
      if (session.follow !== false) this.runtimeObserver.follow(scope, target);
      source?.submitting({ sessionId: session.id, hostId, threadId: session.threadId, runtimeInput: true });
      buffered?.submitting(); assertCurrent(); entered = true;
      const receipt = await this.runner.runtimeSend({ threadId: session.threadId, target, text: prompt, clientUserMessageId, assertCurrent }, hostId);
      confirmed = receipt.phase === "confirmed";
      this.runtimeObserver.handed(observation, receipt);
      if (receipt.phase === "confirmed") { source?.runtimeAccepted(session.threadId); buffered?.accepted(); }
      else if (receipt.phase !== "not-sent") {
        source?.runtimeUnconfirmed(); throw new RuntimeError("transport", "终端输入交接未确认，未自动重发；将继续核对原终端状态。", "unknown");
      } else throw new RuntimeError("not-ready", "输入未发送；终端当前不接受这条输入，请核对状态。");
    } catch (error) {
      const phase = !entered || error instanceof RuntimeError && error.submission === "not-sent" ? "not-sent" : "unknown";
      if (observation && !confirmed) this.runtimeObserver.uncertain(observation, phase);
      if (entered && phase === "unknown" && !confirmed) source?.runtimeUnconfirmed();
      throw error;
    } finally {
      if (this.submittingSessions.get(session.id) === marker) this.submittingSessions.delete(session.id);
      this.runtimeObserver.start();
    }
  }

  private controlGuard(conversationId: string, session: ManagedSession | undefined, required: SessionRole): () => void {
    const actorId = this.actor.getStore() ?? conversationId;
    const binding = session && sessionExecutionScope(this.options.stateStore, session, conversationId);
    return () => {
      this.options.assertRuntimeWritable?.();
      if (this.audienceSuspended || (binding ? !binding.current() : !!this.executionSession(conversationId))
        || !this.hasAccess(actorId, conversationId)
        || !roleAllows(this.role(conversationId, actorId), required))
        throw new CodexInterventionError("会话绑定、准入或角色权限已改变，控制操作未提交。");
    };
  }

  /** An asynchronous configuration/selection query cannot later retarget its
   * mutation to a newer binding, or revive a binding explicitly left meanwhile.
   * Source handoffs ignore the task/session panel projection: it keeps the
   * same native target. QA and real topology changes remain in the binding lease. */
  private conversationControlGuard(senderId: string, required: SessionRole, includeMode = true): () => void {
    const originalSession = this.executionSession(senderId);
    const assertCurrent = this.controlGuard(senderId, originalSession, required);
    const projectId = this.options.stateStore.getActiveProject(senderId)?.id;
    const mode = this.options.stateStore.getInteractionMode(senderId);
    // An unbound query has no session execution generation. Existing detach
    // and activity facts fence a later leave or bind/leave round trip without
    // invalidating bound controls for unrelated human activity.
    const detached = this.options.stateStore.isSessionDetached(senderId);
    const unboundGeneration = !originalSession ? this.options.stateStore.getBindingExpiry(senderId, 0)?.generation : undefined;
    return () => {
      assertCurrent();
      if (this.options.stateStore.getActiveProject(senderId)?.id !== projectId
        || includeMode && this.options.stateStore.getInteractionMode(senderId) !== mode
        || !originalSession && (this.options.stateStore.isSessionDetached(senderId) !== detached
          || this.options.stateStore.getBindingExpiry(senderId, 0)?.generation !== unboundGeneration))
        throw new CodexInterventionError("查询期间项目或模式已改变，旧控制操作未应用，请重新操作。");
    };
  }

  private async recoverSystemPreflight(senderId: string, session: ManagedSession, state: CodexThreadState): Promise<CodexThreadState> {
    if (state.runtimeStatus !== "systemError" || !state.lastTurnFailure || isSafetyFailure(state.lastTurnFailure.code) || state.lastTurnFailure.code === "model-capacity"
      || !this.options.requestSystemRecovery) return state;
    const recovered = await this.options.requestSystemRecovery({ hostId: this.sessionHostId(session), threadId: state.threadId,
      turnId: state.lastTurnFailure.turnId }, this.controlGuard(senderId, session, "participant"));
    if (recovered) return recovered;
    const progress = this.options.sessionFollow?.status(session).runtimeRecovery;
    throw new CodexThreadStateError("system-error", state.threadId,
      `${progress?.turnId === state.lastTurnFailure.turnId ? progress.message : "systemError 恢复检查尚未确认成功，请查看恢复进展。"}\n本条输入尚未提交到 Codex。`, state.lastTurnFailure,
      progress?.turnId === state.lastTurnFailure.turnId ? progress.phase : "recovering");
  }

  private assertSessionCapability(senderId: string, capability: "liveFollow" | "collaborationModes" | "goals" | "progress"): void {
    const session = this.executionSession(senderId);
    const info = this.runner.backendInfo?.(session ? this.sessionHostId(session) : undefined);
    if (capability === "progress" && info?.runtime?.operations.read.supported && info.runtime.operations.inspect.supported) return;
    if (info && !info.capabilities[capability]) throw new CodexBackendCapabilityError(capability, info.id);
  }

  private updateExecutionRuntime(
    senderId: string,
    overrides: { streamReplies?: boolean | null }
  ): void {
    let session = this.executionSession(senderId);
    const project = this.options.stateStore.getActiveProject(senderId);
    if (!session && project) {
      const knowledgeBase = this.options.stateStore.getInteractionMode(senderId) === "qa"
        ? this.resolveQaContext(project)
        : undefined;
      session = knowledgeBase
        ? this.ensureQaSession(senderId, project, knowledgeBase)
        : this.ensureConversationSession(senderId, project);
    }
    if (!session) throw new Error("No active session for current mode");
    this.options.stateStore.updateSessionRuntime(session.id, overrides);
  }

  /** Settings are explicit native controls, never saved overrides or fake turns. */
  private async applyNativeExecutionSettings(senderId: string, patch: import("../codex/backend.js").CodexThreadSettingsPatch,
    initialGuard: () => void): Promise<CodexRuntimeInfo | undefined> {
    let guard = initialGuard;
    guard();
    let session = this.executionSession(senderId);
    if (!session) throw new Error("请先通过 /new 创建或通过 /session 绑定会话，再修改设置。");
    if (!this.runner.updateThreadSettings) throw new Error("当前 Connector 不支持原生会话设置，请升级 Connector。");
    if (!session.threadId) {
      if (!this.runner.createThread) throw new Error("当前后端不支持原生会话创建。");
      const target = session;
      const project = target.projectId ? this.options.stateStore.getProject(target.projectId) : undefined;
      const created = await this.runner.createThread({ cwd: target.workspace, title: target.title, projectId: project?.sourceProjectId,
        projectBinding: target.projectBinding === "none" ? "none" : undefined, clientUserMessageId: randomUUID(),
        assertCurrent: () => guard(), onThreadCreated: async id => {
          guard(); this.options.stateStore.setSessionThread(target.id, id);
          guard = this.conversationControlGuard(senderId, "controller");
        } }, this.sessionHostId(target));
      guard();
      session = this.executionSession(senderId);
      if (!session?.threadId || session.threadId !== created.threadId) throw new Error("原生会话创建回执未确认，未修改设置，请核对会话。");
    }
    const result = await this.runner.updateThreadSettings(session.threadId, patch, this.sessionHostId(session), guard);
    // The native change may have succeeded while this chat changed binding.
    // Retire the old acknowledgement instead of showing it on the new target.
    try { guard(); } catch { return undefined; }
    return result;
  }

  private async handleSafetyCommand(message: ChannelMessage, ticket: string): Promise<void> {
    const sender = message.senderId;
    if (!await this.requireRole(sender, "controller")) return;
    const session = this.executionSession(sender);
    if (!session?.threadId || session.mode === "qa" || !this.runner.readThreadSnapshot)
      return this.reply(sender, "请在已绑定的 Codex 会话查询安全说明。");
    const threadId = session.threadId, hostId = this.sessionHostId(session) ?? "local";
    if (this.runner.backendInfo?.(hostId).runtime)
      return this.reply(sender, "该终端没有 Codex 原生安全建议接口，未发送输入。");
    const guard = this.controlGuard(sender, session, "controller");
    const snapshot = await this.runner.readThreadSnapshot(threadId, hostId);
    guard();
    const { state } = snapshot, failure = state.lastTurnFailure, tail = snapshot.turns.at(-1);
    if (state.threadId !== threadId || state.persistence !== "active" || state.internal || !failure
      || !isSafetyFailure(failure.code) || tail?.id !== failure.turnId || tail.status !== "failed")
      return this.reply(sender, "当前会话末轮没有已确认的安全拒绝。没有创建分支或提交消息。");
    const scope = { hostId, threadId, turnId: failure.turnId };
    const diagnostic = safetyDiagnostic(this.options.stateStore.controlJournalPath, scope, failure.safety);
    const audience = { ...scope, projectId: state.projectId, actor: this.actor.getStore() ?? sender, sender, session: session.id };
    const available = diagnostic && failure.code === "safety-blocked" && state.cwd && session.workspace === state.cwd
      && !state.activeTurnId && !state.pendingTurnWithoutId && !state.activeFlags.length
      && ["idle", "notLoaded", "systemError"].includes(state.runtimeStatus) && this.runner.createThread
      ? snapshot.safetyOptions : undefined;
    if (!ticket) {
      const choices = this.safetyTickets.issue(audience, available, guard);
      const summary = codexFailureSummary(failure.code, diagnostic, false);
      return this.reply(sender, choices.length
        ? copyableChoices(summary + "\n\n选择后会在同一目录创建分支，保留受影响轮次之前的历史，切换本对话绑定并发送所选的官方建议。原会话保留。", choices)
        : summary + "\n\n当前没有可用的官方建议。可在 Codex 原会话查看或反馈，未自动重发。");
    }
    const fork = this.safetyTickets.redeem(audience, ticket, available);
    if (!fork || !this.runner.createThread) return this.reply(sender, "建议已失效或与当前会话、操作者不匹配。未提交消息。");
    // Serialize only the catalog mutation. Commands and approvals must remain
    // responsive while the new native turn is running.
    const selected = await this.catalogControls.run(sender, async () => {
      guard();
      const child = await this.runner.createThread!({ cwd: session.workspace, projectId: state.projectId, sourceThreadId: threadId,
        safetyFork: fork, clientUserMessageId: message.id, assertCurrent: guard }, hostId);
      guard();
      if (!child.threadId || child.threadId === threadId || child.cwd !== state.cwd || child.projectId !== state.projectId
        || child.persistence !== "active" || child.internal) throw new CodexInterventionError("未能确认安全分支，保留原绑定，未发送建议。");
      await this.bindCatalogSession(sender, child.threadId, hostId, guard, child);
      const bound = this.executionSession(sender);
      if (bound?.threadId !== child.threadId || (this.sessionHostId(bound) ?? "local") !== hostId) return;
      return { choiceId: fork.choiceId, guard: this.controlGuard(sender, bound, "controller") };
    });
    if (selected) await this.runCodexTurn(message, "已选择 Codex 安全建议", [], undefined, undefined, selected);
  }

  private async handleSessionCommand(senderId: string, arg: string, sourceId?: string): Promise<void> {
    return this.catalogControls.run(senderId, () => this.handleSessionCatalog(senderId, arg, sourceId));
  }

  private async handleSessionCatalog(senderId: string, arg: string, sourceId?: string): Promise<void> {
    const actorId = this.actor.getStore() ?? senderId;
    const key = JSON.stringify([senderId, actorId]);
    let input = arg.trim();
    const principal = this.catalogPrincipal(senderId);
    const pairedHosts = this.options.peer?.hosts(principal) ?? [];
    let hostFilter = /^--host\s+(\S+)$/i.exec(input)?.[1];
    let assertCurrent = this.catalogGuard(senderId, this.conversationControlGuard(senderId, "viewer", false));
    let resized = false;
    let listing = this.sessionLists.get(key);
    if (/^size(?:\s|$)/i.test(input)) {
      const size = /^size\s+(\d+)$/i.exec(input);
      if (!size || !isSessionPageSize(Number(size[1]))) {
        await this.reply(senderId, `用法：/sessions size ${MIN_SESSION_PAGE_SIZE}-${MAX_SESSION_PAGE_SIZE}，例如 /sessions size 50；当前每页 ${this.options.stateStore.getSessionPageSize(senderId, actorId)} 条。`);
        return;
      }
      const pageSize = Number(size[1]);
      this.options.stateStore.setSessionPageSize(senderId, actorId, pageSize);
      if (listing && Date.now() - listing.createdAt <= 15 * 60_000) {
        // Retain the current anchor, filter, ordering and R identities without rediscovery.
        listing.page = Math.floor(listing.page * listing.pageSize / pageSize);
        listing.pageSize = pageSize;
        resized = true;
      }
      input = "";
    }
    const detail = /^detail\s+r([1-9]\d*)$/i.exec(input);
    if (/^detail(?:\s|$)/i.test(input) && !detail) {
      await this.reply(senderId, copyableChoices("请先获取当前会话列表，再使用列表提供的详情命令；查看详情不会切换会话。", [{ label: "获取当前会话编号", value: "/sessions" }])); return;
    }
    if (/^(search|page)$/i.test(input)) {
      await this.reply(senderId, "用法：/sessions search 关键词；/sessions page 页码；/sessions 查看全部会话。");
      return;
    }
    if (/^\d+$/.test(input)) { await this.reply(senderId, "请使用 R 开头的切换编号，例如 /session R1，或完整的会话 ID。"); return; }
    const numbered = /^r([1-9]\d*)$/i.exec(input);
    const navigation = /^(more|next|prev|page\s+\d+)$/i.test(input);
    if (numbered || navigation || detail || resized) {
      if (!listing || Date.now() - listing.createdAt > 15 * 60_000
        || listing.selectionRevision !== this.options.stateStore.getConnectorSelection(principal)?.revision) {
        await this.reply(senderId, copyableChoices("会话列表已过期，请刷新后重新选择。", [{ label: "刷新会话列表", value: "/sessions" }])); return;
      }
      for (const host of listing.hosts) this.connectorSelection.assertAuthorized(principal, host);
      if (detail) {
        const row = listing.rows[Number(detail[1]) - 1];
        if (!row) { await this.reply(senderId, copyableChoices("没有这个编号，请查看当前会话列表。", [{ label: "查看会话列表", value: "/sessions" }])); return; }
        const { state, hostId, group } = row;
        await this.reply(senderId, [
          `会话详情 · R${detail[1]}（列表快照，不切换会话）`,
          `标题：${compactTableCell(state.title ?? state.preview ?? "未命名", 400)}`,
          `归属：${group?.name ?? "无项目"}${state.workspaceProjectId && !state.projectId ? "（展示分组，非原生项目绑定）" : ""}`,
          `主机：${hostId}`, `目录：${state.cwd}`, `ID：${state.threadId}`,
          `状态：${projectSessionChoiceStateLabel({ title: state.title ?? "", updatedAt: state.updatedAt ?? "", candidate: codexThreadStateCandidate(state, state.cwd ?? "") })}`,
          `更新：${state.updatedAt ? formatSessionTime(state.updatedAt) : "时间未知"}`,
          `继续此会话：\n\n${copyBlock(`/session R${detail[1]}`)}`
        ].join("\n\n"));
        return;
      }
      if (numbered) {
        const row = listing.rows[Number(numbered[1]) - 1];
        if (!row) { await this.reply(senderId, copyableChoices("没有这个编号，请查看当前会话列表。", [{ label: "查看会话列表", value: "/sessions" }])); return; }
        await this.bindCatalogSession(senderId, row.state.threadId, row.hostId, assertCurrent); return;
      }
      const requested = /(?:^|\s)page\s+(\d+)$/i.exec(input);
      if (!resized) listing.page = requested ? Number(requested[1]) - 1 : listing.page + (/^prev$/i.test(input) ? -1 : 1);
      listing.page = Math.min(Math.max(0, Math.ceil(listing.items.length / listing.pageSize) - 1), Math.max(0, listing.page));
    } else if (input && !hostFilter && !/^(all|unbound|unassigned|project|search\s+.+)$/i.test(input)) {
      const direct = /^(\S+)(?:\s+--host\s+(\S+))?$/.exec(input);
      if (!direct) { await this.reply(senderId, "用法：/sessions [all|unbound|project|search 关键词|more|prev]；/session <会话ID> [--host 主机ID]"); return; }
      // A native button from a retired catalog cannot undo a later device
      // selection. Explicit typed IDs remain intentional host-qualified binds.
      if (this.cardInteraction.getStore() && this.options.stateStore.getConnectorSelection(principal)
        && (!listing || listing.selectionRevision !== this.options.stateStore.getConnectorSelection(principal)?.revision
          || Date.now() - listing.createdAt > 15 * 60_000
          || !listing.rows.some(row => row.state.threadId === direct[1] && row.hostId === direct[2])))
        throw new ConnectorSelectionError("这张会话卡片的目录已失效，请发送 /sessions 刷新后选择。");
      await this.bindCatalogSession(senderId, direct[1], direct[2], assertCurrent); return;
    } else {
      // Explicit queries do not change the default. Filters follow the saved
      // Connector, while pagination continues its exact previous snapshot.
      if (!hostFilter && input.toLowerCase() !== "all") hostFilter = this.catalogHost(senderId);
      if (hostFilter) this.connectorSelection.assertAvailable(principal, hostFilter);
      assertCurrent = this.catalogGuard(senderId, this.conversationControlGuard(senderId, "viewer", false));
      const activeProject = this.options.stateStore.getActiveProject(senderId);
      const projectOnly = input.toLowerCase() === "project";
      if (projectOnly && !activeProject) { await this.reply(senderId, copyableChoices("当前没有选择项目，可以选择已有会话或项目。", [{ label: "查看已有会话", value: "/sessions" }, { label: "选择项目", value: "/project" }])); return; }
      const selectedHosts = hostFilter ? this.options.peer?.catalogHosts?.(hostFilter) ?? [hostFilter] : undefined;
      if (projectOnly && selectedHosts && !selectedHosts.includes(activeProject?.hostId ?? "local"))
        throw new ConnectorSelectionError("当前项目属于另一台设备，请通过 /project 选择当前 Connector 的项目。");
      const query = /^search\s+(.+)$/i.exec(input)?.[1].toLocaleLowerCase();
      const unassigned = /^(unbound|unassigned)$/i.test(input);
      const resourceOnly = !this.access.requireAccess(actorId, senderId).allowed && Boolean(this.options.peer?.sharing?.admitted(this.peerIdentity(actorId, senderId)));
      const hosts = new Set(selectedHosts ? selectedHosts.filter(h => !h.startsWith("peer:") || pairedHosts.includes(h)) : resourceOnly ? pairedHosts : ["local", ...pairedHosts]);
      const warnings: string[] = [];
      const incompleteHosts = new Map<string, string>();
      let purposes = new SessionPurposeIndex();
      try { purposes = readSessionPurposes(this.options.stateStore.sessionPurposeRegistryPath); }
      catch { warnings.push("会话用途配置无法读取，本次未隐藏探活记录；请检查 session-purposes.json 后刷新。"); }
      const hiddenProbes = new Set<string>();
      const catalogInput = { persistence: "active" as const, ...(projectOnly ? { cwd: activeProject!.workspace, projectId: activeProject!.sourceProjectId } : {}), ...(unassigned ? { unassigned: true } : {}) };
      const firstHost = hostFilter ?? (resourceOnly ? pairedHosts[0] : projectOnly ? activeProject?.hostId ?? "local" : "local");
      // Resolve the catalog backend before optional project-name enrichment.
      // In auto mode a failed enrichment must not select a different backend.
      const firstCatalog = this.runner.listSessionCatalog?.(catalogInput, firstHost);
      if (firstCatalog) await firstCatalog.catch(() => undefined); // Report once in the host loop below.
      let projectCatalog: readonly CodexProjectCandidate[] = [];
      try {
        if (hostFilter && this.options.peer?.isRouted?.(hostFilter)) projectCatalog = await this.connectorProjectCandidates([...hosts]);
        else if (hostFilter?.startsWith("peer:")) projectCatalog = projectCandidatesFromBackendCatalog(await this.runner.listProjects(hostFilter), undefined, hostFilter);
        else if (!hostFilter) projectCatalog = await this.codexProjectCandidates("all");
        else projectCatalog = (await this.localCodexProjectCandidates()).filter(p => (p.hostId ?? "local") === hostFilter);
      }
      catch { warnings.push("项目目录暂不可用，项目名称及远程主机列表可能不完整；仍保留可读取的会话。"); }
      if (projectOnly) { hosts.clear(); hosts.add(activeProject?.hostId ?? "local"); }
      else if (!hostFilter && this.options.config.codexBackend !== "exec") {
        for (const p of projectCatalog) if (p.hostId && (!resourceOnly || pairedHosts.includes(p.hostId))
          && (!p.hostId.startsWith("peer:") || pairedHosts.includes(p.hostId))) hosts.add(p.hostId);
        if (!projectCatalog.length) for (const p of this.options.stateStore.listProjects()) if (p.hostId && (!resourceOnly || pairedHosts.includes(p.hostId))
          && (!p.hostId.startsWith("peer:") || pairedHosts.includes(p.hostId))) hosts.add(p.hostId);
      }
      const rows: NonNullable<typeof listing>["rows"] = [];
      const visitedHosts = new Set<string>();
      while ([...hosts].some(host => !visitedHosts.has(host))) {
      await Promise.all([...hosts].filter(host => !visitedHosts.has(host)).map(async (hostId) => {
        visitedHosts.add(hostId);
        try {
          // Kept only for legacy embedded integrations; both concrete backends
          // implement the catalog boundary and never take this compatibility path.
          const catalog = hostId === firstHost && firstCatalog ? await firstCatalog
            : this.runner.listSessionCatalog ? await this.runner.listSessionCatalog(catalogInput, hostId) : undefined;
          const states = catalog?.threads ?? await this.runner.listThreads(catalogInput, hostId);
          if (catalog) {
            warnings.push(...catalog.warnings);
            if (!catalog.complete) incompleteHosts.set(hostId, "会话目录尚未同步完整");
            if (!catalog.complete && !catalog.warnings.length) warnings.push(`${hostId} 的会话目录尚未同步完整，请稍后刷新。`);
            if (!hostFilter && !projectOnly && catalog.backend === "app-server") for (const host of catalog.hostIds)
              if ((!resourceOnly || pairedHosts.includes(host)) && (!host.startsWith("peer:") || pairedHosts.includes(host))) hosts.add(host);
          }
          for (const state of states) {
            if (state.persistence !== "active" || state.internal || (unassigned && state.projectId)) continue;
            if (query && !`${state.title ?? ""} ${state.preview ?? ""} ${state.threadId} ${state.cwd ?? ""}`.toLocaleLowerCase().includes(query)) continue;
            if (purposes.isProbe(state.threadId, hostId)) {
              hiddenProbes.add(JSON.stringify([hostId, state.threadId]));
              continue;
            }
            rows.push({ state, hostId });
          }
        } catch (error) {
          incompleteHosts.set(hostId, "会话列表暂不可用");
          console.warn(`[codex-im-gateway] session catalog unavailable for ${hostId}: ${String(error)}`);
          const hostLabel = this.options.peer?.label(hostId) ?? sessionHostLabel(hostId);
          const detail = error instanceof PeerError && ["native-setup", "native-request"].includes(error.code) ? error.message : "请检查该设备的 Connector 和 Codex 服务后刷新。";
          warnings.push(`${hostLabel} 的会话列表读取失败；当前仅显示其他可读取主机的结果。${detail}`);
        }
      }));
      }
      assertCurrent();
      for (const host of hosts) this.connectorSelection.assertAuthorized(principal, host);
      if (hiddenProbes.size) warnings.push(`已隐藏 ${hiddenProbes.size} 个已确认的探活会话（未删除、未归档）。`);
      const unique = [...new Map(rows.map(row => [JSON.stringify([row.hostId, row.state.threadId]), row])).values()];
      const ordered = orderSessionCatalog(unique, projectCatalog, this.options.stateStore.listProjects(), activeProject);
      const activeGroupId = activeProject?.sourceProjectId ? JSON.stringify([activeProject.hostId ?? "local", activeProject.sourceProjectId]) : undefined;
      const displayProjects = projectOnly ? projectCatalog.filter(p => JSON.stringify([p.hostId ?? "local", p.projectId]) === activeGroupId) : projectCatalog;
      const items = sessionCatalogItems(ordered, displayProjects, { includeEmpty: !query && !unassigned, incompleteHosts, activeGroupId });
      listing = { rows: ordered, items, page: 0, pageSize: this.options.stateStore.getSessionPageSize(senderId, actorId), createdAt: Date.now(), label: `${hostFilter ? this.options.peer?.label(hostFilter) ?? sessionHostLabel(hostFilter) : projectOnly ? `项目 ${activeProject!.name}` : unassigned ? "无项目" : query ? `搜索：${query}` : "全部"}`, warnings: [...new Set(warnings)], selectionRevision: this.options.stateStore.getConnectorSelection(principal)?.revision, hosts: [...hosts] };
      for (const [k,v] of this.sessionLists) if (Date.now() - v.createdAt > 15 * 60_000) this.sessionLists.delete(k);
      this.sessionLists.set(key, listing);
    }
    const start = listing.page * listing.pageSize;
    const pageItems = listing.items.slice(start, start + listing.pageSize);
    const pageRows = pageItems.filter((item): item is Extract<SessionCatalogItem, { kind: "session" }> => item.kind === "session");
    const active = this.options.stateStore.getActiveSession(senderId);
    const title = `可绑定会话 · ${compactTableCell(listing.label, 32)} · ${listing.rows.length} 个 · 第 ${listing.page + 1}/${Math.max(1, Math.ceil(listing.items.length / listing.pageSize))} 页`;
    const lines: string[] = [];
    let section = "", project = "";
    for (const item of pageItems) {
      const nextSection = item.kind === "project" ? "project" : item.section;
      if (section !== nextSection) { lines.push(`\n**${nextSection === "pinned" ? "📌 置顶" : nextSection === "project" ? "项目" : "其他会话"}**\n`); section = nextSection; }
      if (nextSection === "project" && item.group && project !== item.group.id) {
        lines.push(`\n📁 **${escapeTableMarkdown(item.group.label)}**${item.group.current ? " · 当前项目" : ""}`);
        project = item.group.id;
      }
      if (item.kind === "project") { lines.push(`　${item.notice}`); continue; }
      const { state, hostId } = item.row;
      const current = active?.threadId === state.threadId && this.sessionHostId(active) === hostId;
      const name = state.title || codexSessionCandidatePreview(codexThreadStateCandidate(state, state.cwd ?? "")) || "未命名";
      const status = projectSessionChoiceStateLabel({ title: name, updatedAt: state.updatedAt ?? "", candidate: codexThreadStateCandidate(state, state.cwd ?? "") });
      const attribution = hostId.startsWith("peer:") ? `${this.options.peer?.label(hostId) ?? hostId} · ${compactTableCell(state.cwd ?? "", 40)}` : nextSection === "pinned" ? item.group?.label ?? (hostId === "local" ? "无项目" : sessionHostLabel(hostId))
        : nextSection === "other" && hostId !== "local" ? sessionHostLabel(hostId) : "";
      const shortStatus = status.replace("Desktop 已打开", "已打开").replace("上次执行失败", "上次失败").replace("上次已停止", "已停止").replace("状态未知", "未知");
      lines.push(`　[R${item.number}] ${current ? "【当前】 " : ""}${escapeTableMarkdown(compactTableCell(name, 48))} · ${shortStatus}${attribution ? ` · ${escapeTableMarkdown(compactTableCell(attribution, 64))}` : ""}`);
    }
    const body = [pageItems.length ? lines.join("\n").trim() : "没有符合条件的未归档会话或项目。", ...listing.warnings.map(escapeTableMarkdown)].join("\n\n");
    const note = `当前目录来源：${listing.hosts.join("、")}\n置顶 → 项目目录顺序 → 其他会话；组内遵循 App 排序。每页 ${listing.pageSize} 项（会话或空项目）。\n查看详情：/sessions detail R编号。`;
    const text = [title, body, note].filter(Boolean).join("\n\n");
    await this.replyActionCard(senderId, createChoiceCard({ title, body, note, fallbackText: text,
      copyChoices: [
        ...(pageRows.length ? [{ label: "选择会话模板（将“编号”替换为列表数字）", value: "/session R编号" }] : []),
        ...(listing.page > 0 ? [{ label: "上一页", value: "/sessions prev" }] : []),
        ...(start + listing.pageSize < listing.items.length ? [{ label: "下一页", value: "/sessions more" }] : [])],
      choices: [...pageRows.map(({row: {state,hostId}, number}): ChannelChoice => ({ label: `R${number}`, command: "session", arg: `${state.threadId} --host ${hostId}`, copyValue: `/session R${number}` })),
        ...(listing.page > 0 ? [{ label: "上一页", command: "sessions" as const, arg: "prev" }] : []),
        ...(start + listing.pageSize < listing.items.length ? [{ label: "下一页", command: "sessions" as const, arg: "more" }] : [])] }));
  }

  private async bindCatalogSession(senderId: string, threadId: string, hostId?: string, sourceGuard?: () => void, fork?: CodexThreadState): Promise<void> {
    const principal = peerPrincipal.getStore(), shared = principal && this.options.peer?.sharing?.admitted(principal);
    const required = shared ? "viewer" : "participant";
    // Keep the initiating operation's generation across pairing/creation and
    // native reads. Capturing a new generation here would bless stale work.
    const bindingGuard = this.conversationControlGuard(senderId, required);
    const assertCurrent = () => {
      sourceGuard?.(); bindingGuard();
      if (principal && this.options.peer && hostId?.startsWith("peer:")) this.connectorSelection.assertAuthorized(principal, hostId);
    };
    if (!await this.requireRole(senderId, required)) return;
    assertCurrent();
    // An unqualified ID already known to this chat must retain its host; IDs
    // alone are not a globally unique routing key. Never probe/resume writers
    // on another backend to guess ownership.
    if (!hostId) {
      const knownHosts = new Set(this.options.stateStore.listSessions()
        .filter(session => session.senderId === senderId && session.threadId === threadId)
        .map(session => this.sessionHostId(session) ?? "local"));
      if (knownHosts.size > 1) {
        await this.reply(senderId, copyableChoices("这个会话 ID 对应多个主机，请明确选择要绑定的主机。", [...knownHosts].map(hostId => ({
          label: `绑定主机 ${hostId} 上的会话`, value: `/session ${threadId} --host ${hostId}`
        }))));
        return;
      }
      const grantedHosts = principal ? this.options.peer?.hosts(principal) ?? [] : [];
      hostId = knownHosts.values().next().value ?? (shared && grantedHosts.length === 1 ? grantedHosts[0] : "local");
    }
    if (principal && !this.access.requireAccess(principal.actorId, senderId).allowed && (!hostId.startsWith("peer:") || !this.options.peer?.hosts(principal).includes(hostId)))
      throw new Error("此入口仅能绑定已授权的远端会话。");
    let state: CodexThreadState;
    try { state = await this.runner.inspectThread(threadId, hostId); }
    catch (error) {
      if (!/thread not loaded:/i.test(String(error))) throw error;
      await this.reply(senderId, `主机 ${hostId} 尚未加载这个会话，未更改原绑定。若会话在远端，请使用 /session ${threadId} --host <主机ID>，或通过 /sessions 列表选择。绑定和查看历史不会启动任务。`);
      return;
    }
    if (fork && (state.threadId !== fork.threadId || state.cwd !== fork.cwd || state.projectId !== fork.projectId
      || state.activeTurnId || state.pendingTurnWithoutId || state.activeFlags.length || !["idle", "notLoaded"].includes(state.runtimeStatus)))
      throw new CodexInterventionError("安全分支状态已变，原绑定保留，未发送建议。");
    const reason = unavailableProjectSessionChoiceReason({ title: state.title ?? threadId, updatedAt: state.updatedAt ?? "", candidate: codexThreadStateCandidate(state, state.cwd ?? "") });
    if (state.persistence !== "active" || state.internal || reason) { await this.reply(senderId, reason ?? "此会话不可绑定，请选择未归档的普通会话。"); return; }
    const unknownWorkspace = !state.cwd || !path.isAbsolute(state.cwd);
    if (unknownWorkspace && !state.resource) { await this.reply(senderId, "该会话没有可确认的工作目录，未建立绑定。"); return; }
    const workspace = unknownWorkspace ? "" : state.cwd!;
    const store = this.options.stateStore;
    assertCurrent();
    const existing = store.listSessions().find(s => s.senderId === senderId && s.mode !== "qa" && s.threadId === threadId && this.sessionHostId(s) === hostId);
    let project = state.projectId && !unknownWorkspace ? managedProjectForNative({ projectId: state.projectId, hostId, workspace }, store.listProjects()) : undefined;
    if (!project && state.projectId && !unknownWorkspace) {
      project = store.createProject(path.basename(workspace), workspace, { sourceProjectId: state.projectId, hostId, projectKind: hostId === "local" ? "local" : "remote" });
    }
    if (existing) {
      // Explicit native membership supersedes old edges even with follow off.
      // Unknown membership preserves the edge; cwd itself is still observed.
      const observedProjectId = unknownWorkspace ? undefined : state.projectId || state.projectMembership === "none" ? project?.id : existing.projectId;
      if (state.resource || state.projectId || state.projectMembership === "none") store.reconcileThreadProject(threadId, hostId, observedProjectId, state.cwd, unknownWorkspace);
    }
    let session = existing ? store.activateSession(existing.id) : store.createSession(senderId, workspace, state.title || `会话 ${threadId.slice(0,8)}`, project?.id, "session", undefined, { standalone: !project, hostId, unknownWorkspace, membershipUnknown: !project && state.projectMembership !== "none" });
    if (!existing) session = store.setSessionThread(session.id, threadId);
    const backend = this.runner.backendInfo?.(hostId);
    const canFollow = backend?.runtime ? backend.runtime.operations.inspect.supported && backend.runtime.operations.read.supported
      : backend?.capabilities.liveFollow ?? this.options.config.codexBackend !== "exec";
    if (!canFollow) store.setSessionFollow(session.id, false);
    store.setInteractionMode(senderId, "session");
    // The old guard protected the binding mutation; that mutation invalidates
    // its old session generation. Subsequent presentation follows the new one.
    const boundGuard = this.controlGuard(senderId, session, "viewer");
    const screenGuard = () => {
      boundGuard();
      if (principal && this.options.peer && hostId?.startsWith("peer:")) this.connectorSelection.assertAuthorized(principal, hostId);
    };
    if (fork) {
      screenGuard();
      await this.reply(senderId, "已绑定所选安全分支 " + threadId.slice(0, 8) + "。原会话保留，正在核对建议提交条件。");
      screenGuard();
      return;
    }
    const location = hostId.startsWith("peer:") && this.options.peer ? `设备：${this.options.peer.label(hostId)}` : `主机：${hostId}`;
    await this.reply(senderId, `已绑定会话：${session.title}\n\n${location}\n\n工作目录：${unknownWorkspace ? "尚未确认；文件和 IDE 需待目录确认后使用" : workspace}\n\n下一条消息将继续这个会话；/history 查看历史，/leave 退出绑定。`);
    if (state.resource) {
      try { await this.runtimeScreen(senderId, session, state.resource, screenGuard); }
      catch (error) {
        // Binding is already committed. A process transition during this
        // optional first read must not turn creation into a failed command
        // that invites another create. Keep the strict screen identity check;
        // never publish its discarded output or bless a superseded binding.
        if (!(error instanceof RuntimeError) || error.code !== "changed") throw error;
        screenGuard();
        await this.reply(senderId, "会话绑定已完成。首次画面读取期间终端发生变化，暂未展示画面；可用 /history 重新读取。无需重复新建或绑定。");
      }
    } else await this.handleHistoryCommand(senderId, "6");
  }


  private async handleHistoryCommand(senderId: string, arg: string): Promise<void> {
    const session = this.executionSession(senderId);
    if (!session?.threadId) {
      await this.reply(senderId, copyableChoices("当前会话还没有 Codex 历史。先发送一条消息，或选择已有会话。", [{ label: "查看已有会话", value: "/sessions" }]));
      return;
    }
    const more = arg.trim().toLowerCase() === "more";
    const requested = more || !arg.trim() ? DEFAULT_HISTORY_SIZE : Number(arg.trim());
    if (!Number.isInteger(requested) || requested < 1 || requested > 20) {
      await this.reply(senderId, copyableChoices("历史条数支持 1–20；请选择可直接发送的查询命令。", [{ label: "最近 10 条", value: "/history 10" }, { label: "更早的对话", value: "/history more" }]));
      return;
    }
    const hostId = this.sessionHostId(session) ?? "local";
    if (this.runner.backendInfo?.(hostId).runtime) {
      const assertCurrent = this.controlGuard(senderId, session, "viewer");
      const state = await this.runner.inspectThread(session.threadId, hostId); assertCurrent();
      if (!state.resource) throw new RuntimeError("changed", "运行资源类型已改变");
      await this.runtimeScreen(senderId, session, state.resource, assertCurrent); return;
    }
    const token = Symbol("history");
    this.historyRequests.set(senderId, token);
    const assertCurrent = this.controlGuard(senderId, session, "viewer");
    const current = () => {
      if (this.historyRequests.get(senderId) !== token) return false;
      try { assertCurrent(); return true; } catch { return false; }
    };
    let page = this.historyPages.get(senderId);
    if (!more || !page || page.threadId !== session.threadId || page.hostId !== hostId) {
      page = { threadId: session.threadId, hostId, exhausted: false, pending: [] };
    } else page = structuredClone(page);
    for (let reads = 0; page.pending.length < requested && !page.exhausted && reads < 10; reads++) {
      if (typeof this.runner.getHistoryPage === "function") {
        try {
          const response = await this.runner.getHistoryPage(session.threadId, {
            cursor: page.cursor, limit: 10, sortDirection: "desc"
          }, hostId);
          if (!current()) return;
          page.pending.push(...visibleConversationHistory(response.messages).reverse());
          page.exhausted = !response.nextCursor || response.nextCursor === page.cursor;
          page.cursor = response.nextCursor;
          continue;
        } catch (error) {
          if (!/unsupported|method not found|unknown method|not implemented/i.test(String(error))) throw error;
        }
      }
      const messages = await this.runner.getHistory(session.threadId, hostId);
      if (!current()) return;
      page.pending.push(...visibleConversationHistory(messages).reverse());
      page.exhausted = true;
    }
    if (!current()) return;
    const visible = page.pending.splice(0, requested).reverse();
    this.historyPages.set(senderId, page);
    await this.reply(senderId, visible.length
      ? [`会话“${session.title}”${more ? "更早的" : "最近"} ${visible.length} 条对话：`,
          formatConversationHistory(visible),
          !page.exhausted || page.pending.length ? `查看更早的对话：\n\n${copyBlock("/history more")}` : "已到达最早的对话。"].join("\n\n")
      : "没有更早的可显示对话。");
  }

  private async handleSteerCommand(message: ChannelMessage, arg: string, expectedTurnId?: string): Promise<void> {
    const prompt = arg.trim();
    if (!prompt) {
      await this.reply(message.senderId, "用法：/steer <要补充或纠正的要求>");
      return;
    }
    const session = this.executionSession(message.senderId);
    if (!session?.threadId) {
      await this.reply(message.senderId, "当前会话还没有正在运行的 Codex 任务，直接发送消息即可开始。");
      return;
    }
    const hostId = this.sessionHostId(session);
    const binding = sessionExecutionScope(this.options.stateStore, session, message.senderId);
    const actorId = this.actor.getStore() ?? message.senderId;
    const assertCurrent = () => {
      this.options.assertRuntimeWritable?.();
      if (this.audienceSuspended || !binding.current() || !this.hasAccess(actorId, message.senderId)
        || !roleAllows(this.role(message.senderId, actorId), "participant")) throw new CodexInterventionError("会话或准入已改变，介入消息未提交。");
    };
    if (this.runner.backendInfo?.(hostId).capabilities.turnSteering === false) {
      await this.reply(message.senderId, "当前后端不支持介入正在执行的轮次，消息未提交。原生队列也需要后端支持；可在 Codex 中操作。");
      return;
    }
    let state: Awaited<ReturnType<NonNullable<CodexBridgeBackend["inspectThread"]>>>;
    try { state = await this.runner.inspectThread(session.threadId, hostId); }
    catch (error) { throw communicationError(error, { phase: "preflight", operation: "thread/read", threadId: session.threadId }); }
    assertCurrent();
    if (state.persistence !== "active" || state.runtimeStatus === "systemError") {
      const reason = unavailableProjectSessionChoiceReason({
        managed: session,
        title: session.title,
        updatedAt: session.updatedAt,
        candidate: codexThreadStateCandidate(state, session.workspace)
      });
      await this.reply(message.senderId, reason ?? "当前 Codex 会话不可介入，请重新选择会话。");
      return;
    }
    if (state.runtimeStatus !== "active" || !state.activeTurnId) {
      await this.replyActionCard(message.senderId, createChoiceCard({
        title: "当前没有运行中的任务",
        body: "这条补充无法介入已经结束的任务，可以作为下一轮消息发送。",
        fallbackText: `当前任务已经结束。可发送：/queue ${prompt}`,
        choices: [{ label: "作为下一轮发送", command: "queue", arg: prompt, style: "primary" }]
      }));
      return;
    }
    if (expectedTurnId && state.activeTurnId !== expectedTurnId) {
      await this.reply(message.senderId, copyableChoices("目标任务已结束或发生切换，未发送这条介入。核对历史后再发送新的要求。", [{ label: "核对当前会话历史", value: "/history" }]));
      return;
    }
    this.options.inputReceipts?.submitting({ sessionId: session.id, hostId: hostId ?? "local", threadId: session.threadId });
    const target = { hostId: hostId ?? "local", threadId: session.threadId, turnId: state.activeTurnId };
    const result = await this.observeControlAudience(session, target.turnId, () => this.controls.steer(
      target, JSON.stringify([session.id, message.senderId, this.actor.getStore(), message.id]),
      () => this.runner.steer({ threadId: target.threadId, expectedTurnId: target.turnId,
        prompt, cwd: session.workspace, clientUserMessageId: message.id, assertCurrent }, hostId),
      this.participantOrigin(session)));
    this.options.stateStore.setSessionPromptPreview(session.id, prompt);
    await this.reply(message.senderId, [
      "已介入当前正在执行的 Codex 任务。",
      `Turn：${result.turnId}`,
      `补充要求：${boundedProgressText(prompt, 800)}`
    ].join("\n"));
  }

  private async handleInterventionSetting(senderId: string, command: ChannelCommand, sourceText = ""): Promise<void> {
    const arg = command.arg.trim();
    if (command.name === "unbind" || command.name === "leave") {
      if (arg) { await this.reply(senderId, "用法：/unbind（兼容 /leave）；解绑并重置你在当前聊天的设备选择。"); return; }
      const principal = this.catalogPrincipal(senderId);
      this.options.stateStore.leaveConversation(senderId, principal);
      this.connectorSelection.invalidate(principal);
      this.invalidateCatalogs(senderId);
      this.clearConversationBindingState(senderId);
      const device = this.options.firstContact?.connector ? "已恢复账号的默认 Connector。" : "已清除你在当前聊天的设备选择。";
      const next = this.firstContactRoute(senderId) ? "下一条普通消息会在默认设备创建新会话。" : "解绑状态会在重启后保留。";
      await this.reply(senderId, copyableChoices("当前 IM 对话已解绑，停止本对话跟随；不会删除 session、停止原任务或取消原生队列，其他对话绑定不变。" + device + next, [{ label: "选择已有会话", value: "/sessions" }, { label: "新建会话", value: "/new" }]));
      return;
    }
    if (command.name === "role") {
      if (!arg) {
        await this.reply(senderId, [
          "你的权限：" + this.role(senderId),
          "viewer：查看；participant：续聊与介入；controller：另可停止、审批和管理权限。",
          "设置：/role <用户ID|*> <viewer|participant|controller>（* 表示群默认权限）"
        ].join("\n\n"));
        return;
      }
      const [target, role, extra] = arg.split(/\s+/);
      if (!target || extra || !["viewer", "participant", "controller"].includes(role)) {
        await this.reply(senderId, "用法：/role <用户ID|*> <viewer|participant|controller>");
        return;
      }
      this.options.stateStore.setRole(senderId, target, role as SessionRole, this.channel.channel);
      await this.reply(senderId, "已设置 " + target + " 的权限为 " + role + "。");
      return;
    }
    const session = this.executionSession(senderId);
    if (!session) { await this.reply(senderId, copyableChoices("请先选择会话。", [{ label: "查看可绑定会话", value: "/sessions" }])); return; }
    if (command.name === "follow") {
      if (arg === "primary") {
        if (!await this.requireRole(senderId, "controller")) return;
        if (!this.options.sessionInteractions) { await this.reply(senderId, "当前部署未接入交互路由；未修改绑定。"); return; }
        const route = this.options.sessionInteractions.setPrimary(session);
        await this.reply(senderId, `${formatInteractionRoute(route)}\n\n已保存，Gateway 重启后保留。仅更改新轮次的默认提问/审批目标；原交互仍归原轮次所有，其他跟随绑定未变。`);
        return;
      }
      const retryDelivery = arg === "sync --retry-delivery";
      const action = retryDelivery ? "sync" : arg;
      if (retryDelivery && !/^\/follow\s+sync\s+--retry-delivery\s*$/i.test(sourceText.trim())) {
        await this.reply(senderId, copyableChoices("未知投递可能重复通知，未尝试投递。仅在明确接受重复通知风险时，发送以下完整命令。", [{ label: "明确重试原实例的未知投递（可能重复通知）", value: "/follow sync --retry-delivery" }]));
        return;
      }
      if (action && !["on", "off", "sync"].includes(action)) {
        await this.reply(senderId, copyableChoices("请选择跟随操作。primary 需要控制者权限，会将当前对话设为主交互目标；普通同步不创建新任务。", [{ label: "查看同步状态", value: "/follow" }, { label: "开启并同步", value: "/follow on" }, { label: "关闭跟随", value: "/follow off" }, { label: "立即同步", value: "/follow sync" }, { label: "将本对话设为主交互目标", value: "/follow primary" }]));
        return;
      }
      if (retryDelivery && !await this.requireRole(senderId, "controller")) return;
      if (action === "on" || action === "sync") this.assertSessionCapability(senderId, "liveFollow");
      if (action === "on" || action === "off") this.options.stateStore.setSessionFollow(session.id, action === "on");
      const current = this.options.stateStore.getSession(session.id)!;
      const enabled = current.follow !== false;
      if (action === "sync" && !enabled) {
        await this.reply(senderId, copyableChoices("实时跟随已关闭，未执行同步。开启后才会同步；不会改变绑定。", [{ label: "开启实时跟随并同步", value: "/follow on" }]));
        return;
      }
      const supported = this.runner.backendInfo?.(this.sessionHostId(current)).capabilities.liveFollow !== false;
      const status = (action === "on" || action === "sync") && current.threadId && this.options.sessionFollow
        ? await this.options.sessionFollow.synchronize(current, retryDelivery ? { confirmUncertainDelivery: true } : undefined)
        : this.options.sessionFollow?.status(current);
      await this.reply(senderId, [
        `实时跟随：${enabled ? "已开启" : "已关闭"}${supported ? "" : "（当前后端不支持）"}。`,
        ...(this.options.sessionInteractions ? [formatInteractionRoute(this.options.sessionInteractions.status(current))] : []),
        ...(!current.threadId ? ["当前绑定尚未创建 Codex thread，暂时没有可同步的任务。"]
          : supported && status ? formatFollowStatus(status) : supported ? ["同步状态：当前部署未接入跟随协调器，未确认同步成功。"] : []),
        ...(action === "on" || action === "sync" ? ["未创建新任务、未介入或停止原任务。"] : [copyableChoices("可选择同步或开启过程进度。", [
          { label: "同步当前状态", value: "/follow sync" }, { label: "开启过程进度", value: "/stream on" }
        ])])
      ].join("\n\n"));
      return;
    }
    if (arg && !["ask", "steer", "queue"].includes(arg)) {
      await this.reply(senderId, copyableChoices("请选择运行中消息的处理方式；查看状态不会改变设置。", [
        { label: "查看当前策略", value: "/policy" }, { label: "插入当前轮次", value: "/policy steer" },
        { label: "排到下一轮", value: "/policy queue" }, { label: "每次询问", value: "/policy ask" }
      ]));
      return;
    }
    const assertPolicyCurrent = this.conversationControlGuard(senderId, requiredCommandRole("policy", arg));
    if (arg === "steer") {
      const hostId = this.sessionHostId(session);
      if (this.runner.backendInfo?.(hostId).capabilities.turnSteering === false) {
        await this.reply(senderId, "当前后端不支持安全介入，处理策略未改变。请在实际持有会话的 Codex 中操作，或等当前任务完成后发送。");
        return;
      }
    }
    if (arg === "queue") {
      const hostId = this.sessionHostId(session);
      if (this.runner.backendInfo?.(hostId).capabilities.nativeQueue === false
        || typeof this.runner.addQueuedSubmission !== "function") {
        await this.reply(senderId, "当前后端不支持可靠的原生队列，处理策略未改变。请在实际持有会话的 Codex 中排队。");
        return;
      }
    }
    if (arg) {
      assertPolicyCurrent();
      this.options.stateStore.setActiveMessagePolicy(session.id, arg as "ask" | "steer" | "queue");
    }
    await this.reply(senderId, "运行中消息处理方式：" + (arg || session.activeMessagePolicy || this.options.config.activeMessagePolicy || "steer") + "（ask 询问，steer 介入，queue 原生排队）。");
  }

  private async handleActiveMessage(message: ChannelMessage, items: PromptBufferItem[]): Promise<boolean> {
    const session = this.executionSession(message.senderId);
    if (!session?.threadId || session.mode === "qa") return false;
    if (typeof this.runner.inspectThread !== "function") return false;
    const hostId = this.sessionHostId(session);
    const assertCurrent = this.controlGuard(message.senderId, session, "participant");
    let state: Awaited<ReturnType<NonNullable<CodexBridgeBackend["inspectThread"]>>>;
    try { state = await this.runner.inspectThread(session.threadId, hostId); }
    catch (error) { throw communicationError(error, { phase: "preflight", operation: "thread/read", threadId: session.threadId }); }
    assertCurrent();
    if (state.resource) {
      await this.runRuntimeInput(message, "", items, session, state.resource);
      return true;
    }
    if (state.threadId !== session.threadId || state.persistence !== "active" || state.internal) {
      await this.reply(message.senderId, copyableChoices("绑定的会话当前不可接收消息，未提交；绑定未删除。", [{ label: "核对当前状态", value: "/status" }]));
      return true;
    }
    if (await this.recoverCapacityPreflight(message.senderId, session, state)) return true;
    state = await this.recoverSystemPreflight(message.senderId, session, state);
    assertCurrent();
    assertCodexThreadRunnable(state);
    if (state.pendingTurnWithoutId && state.runtimeStatus !== "active") {
      await this.reply(message.senderId, copyableChoices("Codex App 存在未确认轮次，实际任务已空闲，消息未提交。请重新加载 App 后核对状态。", [{ label: "核对状态", value: "/status" }]));
      return true;
    }
    if (state.runtimeStatus !== "active") {
      if (this.submittingSessions.has(session.id)) throw new ForwardingDeferredError("上一条输入尚在交接，当前消息暂缓转发。");
      return false;
    }
    const canSteer = Boolean(state.activeTurnId)
      && this.runner.backendInfo?.(hostId).capabilities.turnSteering !== false;
    const canQueue = this.runner.backendInfo?.(hostId).capabilities.nativeQueue !== false
      && typeof this.runner.addQueuedSubmission === "function";
    const policy = session.activeMessagePolicy ?? this.options.config.activeMessagePolicy ?? "steer";
    if (policy === "queue") {
      await this.enqueueNativeMessage(message, "", items);
      return true;
    }
    const prompt = buildPromptParts("", await this.stagePromptItems(items, session, message), channelPromptSource(this.channel.channel)).prompt;
    assertCurrent();
    if (policy === "steer") {
      if (this.runner.submitThreadMessage) {
        await this.submitActiveThreadMessage(message, session, prompt, state.activeTurnId);
        return true;
      }
      await this.handleSteerCommand(message, prompt, state.activeTurnId);
      return true;
    }
    if (!canSteer && !canQueue) {
      await this.reply(message.senderId, "当前后端不支持安全介入或可靠的原生队列，这条消息未提交。请在实际持有会话的 Codex 中操作，或等当前任务完成后发送。");
      return true;
    }
    const choice = this.controls.createChoice({
      actorId: this.actor.getStore() ?? message.senderId, conversationId: message.senderId,
      sessionId: session.id, threadId: session.threadId, hostId: hostId ?? "local",
      turnId: state.activeTurnId ?? "", prompt, items
    });
    await this.replyActionCard(message.senderId, createChoiceCard({
      title: "当前任务正在执行",
      body: "如何处理这条新消息？\n\n" + boundedProgressText(buildPromptPreview("", items) ?? "", 500),
      choices: [
        ...(canSteer ? [{ label: "介入当前任务", command: "intervene" as const, arg: choice.id + " steer", style: "primary" as const }] : []),
        ...(canQueue ? [{ label: "排到下一轮", command: "intervene" as const, arg: choice.id + " queue" }] : []),
        { label: "取消", command: "intervene", arg: choice.id + " cancel" }
      ],
      fallbackText: "发送 /intervene " + choice.id + " " + [
        ...(canSteer ? ["steer 介入"] : []), ...(canQueue ? ["queue 原生排队"] : []), "cancel 取消"
      ].join("，") + "。"
    }));
    return true;
  }

  private async recoverCapacityPreflight(senderId: string, session: ManagedSession, state: import("../codex/backend.js").CodexThreadState): Promise<boolean> {
    if (!session.threadId) return false;
    const hostId = this.sessionHostId(session) ?? "local", threadId = session.threadId;
    const scope = capacityFailureScope(state, threadId, hostId);
    if (!scope || !this.options.requestCapacityRecovery) return false;
    const assertCurrent = () => {
      const current = this.executionSession(senderId);
      if (current?.id !== session.id || current.threadId !== threadId || (this.sessionHostId(current) ?? "local") !== hostId) {
        throw Error("Capacity recovery binding changed");
      }
    };
    if (!await this.options.requestCapacityRecovery(scope, assertCurrent)) return false;
    await this.reply(senderId, "已接入容量恢复流程，正在核对并继续原轮次；这条新消息未提交。恢复进展会回到本对话，执行结果以原生回执为准。");
    return true;
  }

  private async submitActiveThreadMessage(message: ChannelMessage, session: ManagedSession, prompt: string, expectedTurnId?: string): Promise<void> {
    const hostId = this.sessionHostId(session);
    const actorId = this.actor.getStore() ?? message.senderId;
    const binding = sessionExecutionScope(this.options.stateStore, session, message.senderId);
    const assertCurrent = () => {
      this.options.assertRuntimeWritable?.();
      const current = this.executionSession(message.senderId);
      if (!binding.current() || current?.id !== session.id || current.threadId !== session.threadId
        || current.projectId !== session.projectId || current.projectBinding !== session.projectBinding || current.workspace !== session.workspace
        || (this.sessionHostId(current) ?? "local") !== (hostId ?? "local")) {
        throw new CodexInterventionError("绑定已切换，未向旧会话提交消息，请重新发送。");
      }
      if (this.audienceSuspended || !this.hasAccess(actorId, message.senderId)
        || !roleAllows(this.role(message.senderId, actorId), "participant"))
        throw new CodexInterventionError("当前准入或角色权限已改变，消息未提交。");
    };
    assertCurrent();
    this.options.inputReceipts?.submitting({ sessionId: session.id, hostId: hostId ?? "local", threadId: session.threadId });
    const result = await this.observeControlAudience(session, expectedTurnId, () => this.controls.submit(
      JSON.stringify([hostId ?? "local", session.threadId]),
      JSON.stringify([session.id, message.senderId, this.actor.getStore(), message.id]),
      async () => {
        assertCurrent();
        const receipt = await this.runner.submitThreadMessage!({ threadId: session.threadId!, prompt, cwd: session.workspace,
          clientUserMessageId: message.id, assertCurrent }, hostId);
        if (receipt.status !== "accepted" || receipt.threadId !== session.threadId || !receipt.turnId) {
          throw new CodexCommunicationError("submission", "thread/message", session.threadId, undefined,
            { code: "InvalidAcknowledgement" });
        }
        return receipt;
      }, hostId ?? "local", this.participantOrigin(session)));
    this.options.stateStore.setSessionPromptPreview(session.id, prompt);
    await this.reply(message.senderId, `消息已由原 Codex 会话接收。\nTurn：${result.turnId}\n继续跟随原会话；未新建任务或自动排队。`);
  }

  private async handleInterventionChoice(message: ChannelMessage, arg: string): Promise<void> {
    const [id, action, extra] = arg.trim().split(/\s+/);
    if (!id || extra || !["steer", "queue", "cancel"].includes(action)) {
      await this.reply(message.senderId, "用法：/intervene <编号> <steer|queue|cancel>");
      return;
    }
    const choice = this.controls.claimChoice(id, this.actor.getStore() ?? message.senderId, message.senderId, action === "cancel");
    if (action === "cancel") { await this.reply(message.senderId, "已取消这条消息。"); return; }
    const session = this.executionSession(message.senderId);
    if (session?.id !== choice.sessionId || session.threadId !== choice.threadId
      || (this.sessionHostId(session) ?? "local") !== choice.hostId) {
      await this.reply(message.senderId, "绑定的会话已切换，未发送旧卡片中的消息。请重新发送。");
      return;
    }
    if (action === "steer") await this.handleSteerCommand({ ...message, id: choice.id }, choice.prompt, choice.turnId);
    else await this.enqueueNativeMessage({ ...message, id: choice.id }, "", choice.items);
  }

  private async handleQueueCommand(message: ChannelMessage, arg: string): Promise<void> {
    const value = arg.trim();
    if (!value || value === "list") {
      let warning: string | undefined;
      const checked = await observeStatus(() => this.nativeQueue.reconcile(this.options.accountId ?? "standalone", this.runner, { conversationId: message.senderId }));
      if (!checked.available) warning = "后端未在查询预算内完成核对，以下为持久化回执，不代表已确认的当前状态。";
      const rows = this.nativeQueue.list(this.options.accountId ?? "standalone", message.senderId);
      const displayed = rows.slice(-DEFAULT_COMMAND_LIST_SIZE);
      const replies = displayed.filter(r => r.status === "queued" && (r.actorId === (this.actor.getStore() ?? message.senderId) || this.role(message.senderId) === "controller"))
        .map(r => ({ label: `请求取消待执行消息 ${r.queuedSubmissionId ?? r.clientUserMessageId}`, value: `/queue cancel ${r.queuedSubmissionId ?? r.clientUserMessageId}` }));
      await this.reply(message.senderId, copyableChoices(rows.length ? ["本聊天的原生队列回执（任务内容与顺序由 Codex 保存）：",
        ...(warning ? [warning] : []),
        ...displayed.map(r => `${r.queuedSubmissionId ?? r.clientUserMessageId} · ${r.status}${r.status === "completed" ? r.delivered ? " · 结果已处理" : " · 结果未确认投递" : ""}\nSession：${r.threadId}${r.reason ? "\n" + r.reason : ""}`),
        ...(rows.length > displayed.length ? [`显示最近 ${displayed.length} 条，共 ${rows.length} 条回执。`] : []),
        "下方只列出当前可请求取消的待执行项；是否取消以原生队列回执为准。发送新内容排队时，使用 /queue 加实际内容，不要发送占位符。"].join("\n\n")
        : "本聊天暂无原生队列回执。需要排队时，发送 /queue 加实际内容，不要发送占位符。", [{ label: "刷新队列回执", value: "/queue list" }, ...replies]));
      return;
    }
    if (/^cancel(?:\s|$)/.test(value)) {
      const [, id, extra] = value.split(/\s+/);
      if (!id || extra) { await this.reply(message.senderId, "用法：/queue cancel <队列ID>"); return; }
      const controller = this.role(message.senderId) === "controller";
      const assertCurrent = this.controlGuard(message.senderId, this.executionSession(message.senderId), controller ? "controller" : "participant");
      const cancelled = await this.nativeQueue.cancel(this.options.accountId ?? "standalone", message.senderId,
        this.actor.getStore() ?? message.senderId, id, this.runner, controller, assertCurrent);
      await this.reply(message.senderId, cancelled ? "已从 Codex 原生队列取消待执行消息。" : copyableChoices("队列项已不在待执行列表中，未停止任务、未重发消息。", [{ label: "核对队列回执", value: "/queue list" }]));
      return;
    }
    const assertCurrent = this.conversationControlGuard(message.senderId, "participant", false);
    assertCurrent();
    const items = await this.promptItemsFromMessageWithNotice({ ...message, text: "" });
    assertCurrent();
    if (items) await this.enqueueNativeMessage(message, value, items);
  }

  private async enqueueNativeMessage(message: ChannelMessage, text: string, items: PromptBufferItem[]): Promise<void> {
    const actorId = this.actor.getStore() ?? message.senderId;
    const session = this.executionSession(message.senderId);
    if (!session?.threadId || session.mode === "qa") {
      await this.reply(message.senderId, "原生队列需要已绑定且已创建的普通 session；请先绑定会话。QA 和首次创建不支持原生排队。");
      return;
    }
    const binding = sessionExecutionScope(this.options.stateStore, session, message.senderId);
    const hostId = this.sessionHostId(session) ?? "local";
    const state = await this.recoverSystemPreflight(message.senderId, session,
      await this.runner.inspectThread(session.threadId, hostId));
    assertCodexThreadRunnable(state);
    if (state.pendingTurnWithoutId && state.runtimeStatus !== "active") {
      await this.reply(message.senderId, "会话存在未确认轮次，消息未入队；请先重新加载 Codex App 并核对状态。"); return;
    }
    const preview = buildPromptPreview(text, items) ?? text;
    const prepared = await prepareTurnSubmission({ runner: this.runner, session,
      project: session.projectId ? this.options.stateStore.getProject(session.projectId) : undefined,
      config: this.options.config, accountId: this.options.accountId, conversationId: bindingRecipient(message.senderId),
      text, items, source: channelPromptSource(this.channel.channel) });
    // Native queue/add can consume immediately and has no additionalContext
    // field. Persist the same application rules with this one native item,
    // using the existing prompt format that parsePrompt removes from history.
    // Dispatch/recovery only observes that item; it cannot supply rules later.
    const prompt = [prepared.developerInstructions, prepared.prompt].filter(Boolean).join("\n\n").trim();
    const assertCurrent = () => {
      this.options.assertRuntimeWritable?.();
      const current = this.executionSession(message.senderId);
      if (this.audienceSuspended || !binding.current() || current?.id !== session.id || current.threadId !== session.threadId || (this.sessionHostId(current) ?? "local") !== hostId)
        throw new CodexInterventionError("渠道或会话绑定已改变，排队消息未提交。");
      if (!this.hasAccess(actorId, message.senderId) || !roleAllows(this.role(message.senderId, actorId), "participant"))
        throw new CodexInterventionError("当前准入或角色权限已改变，排队消息未提交。");
    };
    assertCurrent();
    this.options.inputReceipts?.submitting({ sessionId: session.id, hostId: this.sessionHostId(session) ?? "local", threadId: session.threadId });
    const receipt = await this.nativeQueue.enqueue({
      accountId: this.options.accountId ?? "standalone", conversationId: message.senderId,
      actorId, messageId: message.id,
      sessionId: session.id, hostId, backend: this.runner.backendInfo(hostId).id, threadId: session.threadId,
      ...(this.participant.getStore()?.mention ? { mention: this.participant.getStore()!.mention } : {})
    }, prompt, this.runner, {
      assertCurrent,
      onApproval: request => this.approvals.request(message.senderId, request),
      onApprovalResult: (request, result) => this.approvals.reportResult(message.senderId, request, result),
      onUserInput: request => this.requestUserInput(message.senderId, request, hostId),
      onUserInputResult: (request, result, reason) => this.reportUserInputResult(message.senderId, request, result, hostId, reason)
    });
    if ((receipt.status === "queued" || receipt.status === "running") && receipt.queuedSubmissionId)
      this.options.inputReceipts?.queued(receipt.threadId, receipt.queuedSubmissionId, receipt.turnId);
    this.options.stateStore.setSessionPromptPreview(session.id, preview);
    await this.reply(message.senderId, receipt.status === "queued" || receipt.status === "running"
      ? `已由 Codex 接收${receipt.status === "running" ? "，任务已开始" : "并加入原生队列"}。\n队列ID：${receipt.queuedSubmissionId}\nGateway 重启后只核对回执，不重发消息。任务继承该会话的原生执行设置。`
      : copyableChoices(`这条消息已有 ${receipt.status} 回执，未重复提交。`, [{ label: "核对队列回执", value: "/queue list" }]));
    void this.recoverNativeQueue().catch(() => {
      this.warnNativeQueueRecovery();
    });
  }

  /** Called by the shared account lifecycle, not by an IM-specific scheduler. */
  async recoverNativeQueue(): Promise<void> {
    if (this.recoveringQueue) return;
    this.options.assertRuntimeWritable?.();
    this.recoveringQueue = true;
    const accountId = this.options.accountId ?? "standalone";
    try {
      try {
        await this.nativeQueue.reconcile(accountId, this.runner);
      } catch {
        // An unavailable host/thread must not starve other reconciled receipts.
        this.warnNativeQueueRecovery();
      }
      this.options.assertRuntimeWritable?.();
      if (this.audienceSuspended) return;
      // Native acceptance may have survived a crash before queued() recorded
      // it in the IM journal. Reconcile that handoff before result delivery;
      // a queue task retains its own result obligation and must not be replayed.
      for (const receipt of this.nativeQueue.list(accountId)) {
        if (!receipt.queuedSubmissionId && !receipt.turnId || receipt.status === "rejected") continue;
        const expected = this.options.inputReceipts?.receipt(receipt.messageId);
        if (expected) this.options.inputReceipts?.recoverQueued(expected, receipt);
      }
      await this.nativeQueue.dispatch(accountId, this.runner, async (receipt, starting, started, item) => {
        return this.restartWork.run(async () => {
        if (!this.hasAccess(receipt.actorId, receipt.conversationId)) {
          throw new Error("Queued origin access was revoked; native item preserved");
        }
        const currentRole = this.options.stateStore.roleFor(receipt.conversationId, receipt.actorId, this.channel.channel)
          ?? (this.access.isAllowed(receipt.actorId) ? "controller" : this.options.stateStore.roleFor(receipt.conversationId, "*") ?? "participant");
        if (!roleAllows(currentRole, "participant")) {
          throw new Error("Queued origin role was revoked; native item preserved");
        }
        const session = this.options.stateStore.getSession(receipt.sessionId);
        if (!session || session.threadId !== receipt.threadId || (this.sessionHostId(session) ?? "local") !== receipt.hostId) {
          throw new Error("Queued session identity changed; native item was not started");
        }
        let delivered = false;
        await peerPrincipal.run({ accountId, conversationId: bindingRecipient(receipt.conversationId), actorId: receipt.actorId }, () => this.actor.run(receipt.actorId, () => this.runCodexTurn({
          id: receipt.messageId, senderId: receipt.conversationId, text: "", attachments: [], raw: {}
        }, item?.input.map(x => x.type === "text" ? x.text ?? "" : "").join("\n") ?? "", [], { receipt, starting, started,
          onResultDelivery: confirmed => { delivered = confirmed; } })));
        return delivered;
        });
      });
    } finally { this.recoveringQueue = false; }
  }

  private warnNativeQueueRecovery(): void {
    const now = Date.now();
    if (now - this.lastQueueWarningAt < 60_000) return;
    this.lastQueueWarningAt = now;
    console.warn("[codex-im-gateway] native queue recovery deferred; receipts preserved, no input replayed", {
      accountId: this.options.accountId ?? "standalone", category: "native_queue_recovery"
    });
  }


  private async sessionPromptPreview(session: ManagedSession): Promise<string> {
    if (session.lastPromptPreview) return session.lastPromptPreview;
    if (!session.threadId) return "尚未开始对话";
    try {
      const history = await this.runner.getHistory(session.threadId, this.sessionHostId(session));
      const lastUserMessage = [...history].reverse().find((message) => message.role === "user");
      if (!lastUserMessage) return "暂无内容摘要";
      const parsed = parsePrompt(lastUserMessage.text);
      const preview = buildPromptPreview(parsed.text, parsed.attachments);
      if (!preview) return "暂无内容摘要";
      this.options.stateStore.setSessionPromptPreview(session.id, preview);
      return preview;
    } catch (error) {
      console.warn(`Unable to read Codex history for session ${session.id}: ${error instanceof Error ? error.message : String(error)}`);
      return "历史摘要暂不可用";
    }
  }

  private promptBufferScope(senderId: string): string {
    const session = this.executionSession(senderId);
    const project = session?.projectId ? this.options.stateStore.getProject(session.projectId) : undefined;
    return JSON.stringify([session?.id, session?.threadId, session?.executionGeneration, session?.workspace,
      session?.projectId, session?.projectBinding, this.sessionHostId(session), [...project?.rootPaths ?? []].sort(),
      this.options.stateStore.getInteractionMode(senderId) === "qa" ? "qa" : "session"]);
  }

  private async handlePromptCommand(message: ChannelMessage, arg: string): Promise<void> {
    const senderId = message.senderId;
    this.conversationControlGuard(senderId, "participant")();
    const sub = arg.trim().toLowerCase();
    if (sub === "start" || sub === "s") {
      const result = this.buffers.start(senderId, this.promptBufferScope(senderId));
      await this.reply(senderId, result.status === "started" ? "Prompt buffer started." : "Prompt buffer is already active.");
      return;
    }
    if (sub === "cancel") {
      const removed = this.buffers.cancel(senderId);
      await this.reply(senderId, removed ? "已取消本地消息合并区；已经交给 Codex 的任务保持原状态。" : "当前没有消息合并区。");
      return;
    }
    if (sub === "done" || sub === "d") {
      const batch = this.buffers.begin(senderId, this.promptBufferScope(senderId));
      if (!batch) {
        await this.reply(senderId, "Prompt buffer is empty.");
        return;
      }
      let entered = false;
      try {
        await this.runCodexTurn({ ...message, text: "", attachments: [] }, "", batch.items, undefined, {
          submitting: () => { this.buffers.submitting(senderId, batch.id); entered = true; },
          accepted: () => this.buffers.settle(senderId, batch.id, true)
        });
        this.buffers.settle(senderId, batch.id, entered);
      } catch (error) {
        if (!entered || error instanceof CodexRunAdmissionError || error instanceof CodexBackendCapabilityError
          || error instanceof RuntimeError && error.submission === "not-sent"
          || error instanceof CodexCommunicationError && error.submission === "not-submitted")
          this.buffers.settle(senderId, batch.id, false);
        // A submitting intent without a native receipt remains held, including
        // across restart; neither a new done command nor a redelivery replays it.
        throw error;
      }
      return;
    }
    await this.replyActionCard(senderId, createChoiceCard({
      title: "消息合并",
      body: this.buffers.isActive(senderId)
        ? "消息合并已开启。可以继续发送内容，完成后点击提交。"
        : "开启后，可以连续发送多条文字或附件，再一次性提交给 Codex。",
      fallbackText: "Usage: /prompt start, /prompt done or /prompt cancel",
      choices: this.buffers.isActive(senderId)
        ? [{ label: "提交合并消息", command: "prompt", arg: "done", style: "primary" },
          { label: "取消本地合并区", command: "prompt", arg: "cancel", style: "danger", confirm: "只移除本地合并内容，已提交的 Codex 任务保持原状态。" }]
        : [{ label: "开始合并消息", command: "prompt", arg: "start", style: "primary" }]
    }));
  }

  private async handleModelCommand(senderId: string, arg: string): Promise<void> {
    if (this.cardInteraction.getStore() && /^\d+$/.test(arg.trim())) {
      await this.reply(senderId, "这张旧模型卡片只保留了序号，请发送 /model 刷新后重新选择。");
      return;
    }
    const assertCurrent = this.conversationControlGuard(senderId, requiredCommandRole("model", arg));
    const models = await this.listCodexModels(senderId);
    assertCurrent();
    const explicitId = arg.trim().startsWith("--id ");
    const input = explicitId ? arg.trim().slice(5).trim() : arg.trim();
    if (!input) {
      const runtime = await this.effectiveRuntime(senderId);
      assertCurrent();
      const session = this.executionSession(senderId);
      const lines = [
        `当前模型：${runtime.model ?? "Codex 默认"}（Codex 原生会话）`
      ];
      if (models.length) {
        lines.push("", "可用模型：", ...models.map((model, index) => `${index + 1}. ${model.displayName}（${model.model}）`));
        lines.push("", "发送 /model <序号或模型 ID> 切换；/model default 查看 Codex 当前设置。");
      } else {
        lines.push("", "暂时无法读取模型列表。仍可发送 /model <完整模型 ID> 切换。", "/model default 查看 Codex 当前设置。");
      }
      await this.replyActionCard(senderId, createCommandSelectionCard({
        title: "选择模型",
        body: models.length
          ? models.map((model) => `${model.model === runtime.model ? `**当前 · ${model.displayName}**` : `**${model.displayName}**`}\n${model.model}`).join("\n\n")
          : `当前模型：${runtime.model ?? "Codex 默认"}\n\n模型列表暂时不可用。`,
        command: "model",
        choices: models.map((model) => ({
          label: conciseButtonLabel(model.displayName),
          arg: /^(?:\d+|default)$/i.test(model.model) ? `--id ${model.model}` : model.model,
          active: model.model === runtime.model
        })),
        fallbackText: lines.join("\n")
      }));
      return;
    }
    if (!explicitId && input.toLowerCase() === "default") {
      assertCurrent();
      const runtime = await this.effectiveRuntime(senderId);
      // An obsolete audience must not receive another binding's settings.
      try { assertCurrent(); } catch { return; }
      await this.reply(senderId, `已统一使用 Codex 原生会话模型设置。\n当前模型：${runtime.model ?? "Codex 默认"}`);
      return;
    }

    const selected = explicitId ? models.find(model => model.model === input) : selectModel(models, input);
    if (!selected && (models.length || !isPlausibleModelId(input))) {
      const fallbackText = "模型不存在。发送 /model 查看可用模型，或使用 /model default 查看 Codex 当前设置。";
      await this.replyActionCard(senderId, createChoiceCard({
        title: "模型不存在",
        body: `没有找到“${input}”，请重新选择模型。`,
        fallbackText,
        choices: [{ label: "重新选择模型", command: "model", arg: "", style: "primary" }]
      }));
      return;
    }
    const currentRuntime = await this.effectiveRuntime(senderId);
    assertCurrent();
    const model = selected?.model ?? input;
    let adjustedEffort: string | undefined;
    if (currentRuntime.effort && selected?.supportedEfforts.length && !selected.supportedEfforts.some((option) => option.effort === currentRuntime.effort)) {
      adjustedEffort = selected.supportedEfforts.some((option) => option.effort === selected.defaultEffort)
        ? selected.defaultEffort
        : selected.supportedEfforts[0]?.effort;
    }
    if (!await this.applyNativeExecutionSettings(senderId, { model, ...(adjustedEffort ? { effort: adjustedEffort } : {}) }, assertCurrent)) return;
    await this.reply(senderId, [
      `本会话模型已切换为：${selected?.displayName ?? model}（${model}）`,
      ...(adjustedEffort ? [`原来的推理强度不受该模型支持，已自动调整为：${formatEffort(adjustedEffort)}`] : []),
      "下一条消息开始生效。"
    ].join("\n"));
  }

  private async handleEffortCommand(senderId: string, arg: string): Promise<void> {
    if (this.cardInteraction.getStore() && /^\d+$/.test(arg.trim())) {
      await this.reply(senderId, "这张旧推理强度卡片只保留了序号，请发送 /effort 刷新后重新选择。");
      return;
    }
    const assertCurrent = this.conversationControlGuard(senderId, requiredCommandRole("effort", arg));
    const models = await this.listCodexModels(senderId);
    assertCurrent();
    const runtime = await this.effectiveRuntime(senderId);
    assertCurrent();
    const model = models.find((option) => option.model === runtime.model);
    const efforts = availableEfforts(model, models);
    const input = arg.trim();
    if (!input) {
      const session = this.executionSession(senderId);
      const fallbackText = [
        `当前推理强度：${formatEffort(runtime.effort)}（Codex 原生会话）`,
        `当前模型：${runtime.model ?? "Codex 默认"}`,
        "",
        "可用推理强度：",
        ...efforts.map((effort, index) => `${index + 1}. ${formatEffort(effort)}`),
        "",
        "发送 /effort <序号或英文值> 切换；/effort default 查看 Codex 当前设置。"
      ].join("\n");
      await this.replyActionCard(senderId, createCommandSelectionCard({
        title: "选择推理强度",
        body: `当前模型：${runtime.model ?? "Codex 默认"}\n\n${efforts.map((effort) => effort === runtime.effort
          ? `**当前 · ${formatEffort(effort)}**`
          : formatEffort(effort)
        ).join("\n")}`,
        command: "effort",
        choices: efforts.map((effort) => ({
          label: conciseButtonLabel(formatEffort(effort)),
          arg: effort,
          active: effort === runtime.effort
        })),
        fallbackText
      }));
      return;
    }
    if (input.toLowerCase() === "default") {
      assertCurrent();
      const nextRuntime = await this.effectiveRuntime(senderId);
      try { assertCurrent(); } catch { return; }
      await this.reply(senderId, `已统一使用 Codex 原生会话推理强度设置。\n当前推理强度：${formatEffort(nextRuntime.effort)}`);
      return;
    }
    const effort = selectEffort(efforts, input);
    if (!effort) {
      const fallbackText = "该模型不支持这个推理强度。发送 /effort 查看可用选项。";
      await this.replyActionCard(senderId, createChoiceCard({
        title: "推理强度不可用",
        body: "当前模型不支持这个推理强度，请重新选择。",
        fallbackText,
        choices: [{ label: "重新选择", command: "effort", arg: "", style: "primary" }]
      }));
      return;
    }
    assertCurrent();
    if (!await this.applyNativeExecutionSettings(senderId, { effort }, assertCurrent)) return;
    await this.reply(senderId, `本会话推理强度已切换为：${formatEffort(effort)}\n下一条消息开始生效。`);
  }

  private async handleStreamCommand(senderId: string, arg: string): Promise<void> {
    const input = arg.trim().toLowerCase();
    if (input === "on") this.assertSessionCapability(senderId, "progress");
    const session = this.executionSession(senderId);
    const inherited = this.options.config.streamReplies;
    if (!input) {
      const effective = session?.streamReplies ?? inherited;
      const source = typeof session?.streamReplies === "boolean" ? "本会话设置" : "继承全局";
      const fallbackText = `当前过程进度：${effective ? "开启" : "关闭"}（${source}）\n发送 /stream on、/stream off 或 /stream default 切换。`;
      await this.replyActionCard(senderId, createCommandSelectionCard({
        title: "过程进度",
        body: `当前状态：**${effective ? "开启" : "关闭"}**（${source}）`,
        command: "stream",
        choices: [
          { label: "开启", arg: "on", active: effective },
          { label: "关闭", arg: "off", active: !effective }
        ],
        includeDefault: true,
        fallbackText
      }));
      return;
    }
    if (input === "default") {
      this.updateExecutionRuntime(senderId, { streamReplies: null });
      await this.reply(senderId, `已恢复继承全局设置。当前过程进度：${inherited ? "开启" : "关闭"}。`);
      return;
    }
    if (input !== "on" && input !== "off") {
      const fallbackText = "用法：/stream on、/stream off 或 /stream default";
      await this.replyActionCard(senderId, createCommandSelectionCard({
        title: "过程进度",
        body: "请选择本会话是否显示执行过程。",
        command: "stream",
        choices: [{ label: "开启", arg: "on" }, { label: "关闭", arg: "off" }],
        includeDefault: true,
        fallbackText
      }));
      return;
    }
    const enabled = input === "on";
    this.updateExecutionRuntime(senderId, { streamReplies: enabled });
    await this.reply(senderId, `本会话过程进度已${enabled ? "开启" : "关闭"}。`);
  }

  private async promptItemsFromMessage(message: ChannelMessage): Promise<PromptBufferItem[]> {
    const items: PromptBufferItem[] = [];
    if (message.text.trim()) {
      items.push({ kind: "text", text: message.text });
    }
    const context = referenceContext(message);
    if (context) items.push({ kind: "text", text: context });
    const attachments = [...(message.attachments ?? []), ...(message.references ?? []).flatMap(ref => ref.attachments)];
    if (!attachments.length) {
      this.options.onAttachmentsPrepared?.(message.id, [], message.references);
      this.options.inboundReferences?.remember(message, []);
      return items;
    }
    try {
      const rootDir = this.options.inboundDir ?? path.join(this.options.config.defaultCwd, ".codex-im-gateway-inbound");
      const downloaded = validateLocalAttachments(await this.channel.resolveAttachments(message), rootDir, this.options.config.maxInboundBytes);
      this.options.onAttachmentsPrepared?.(message.id, downloaded, message.references);
      this.options.inboundReferences?.remember(message, downloaded);
      for (const attachment of downloaded) {
        items.push({
          kind: attachment.kind,
          path: attachment.path,
          label: attachment.label
        });
      }
    } catch (error) {
      if (error instanceof ForwardingDeferredError) throw error;
      if (error instanceof InboundMediaTooLargeError) throw error;
      // Provider errors may contain a signed download URL or an account
      // credential. Keep the source correlation and bounded failure category.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const reason = code && ["ENOSPC", "EROFS", "EACCES", "ETIMEDOUT"].includes(code) ? code
        : error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? error.name : "unavailable";
      console.error(`[codex-im-gateway] inbound attachment download failed for message ${message.id} (${this.channel.channel}, ${reason})`);
      throw new InboundAttachmentDownloadError();
    }
    return items;
  }

  private async stagePromptItems(items: PromptBufferItem[], session: ManagedSession, message: ChannelMessage): Promise<PromptBufferItem[]> {
    return stageTurnAttachments(this.runner, items, { accountId: this.options.accountId,
      conversationId: bindingRecipient(message.senderId), sessionId: session.id, threadId: session.threadId,
      hostId: this.sessionHostId(session), maxBytes: this.options.config.maxInboundBytes });
  }

  private async promptItemsFromMessageWithNotice(message: ChannelMessage): Promise<PromptBufferItem[] | undefined> {
    try {
      return await this.promptItemsFromMessage(message);
    } catch (error) {
      if (error instanceof InboundMediaTooLargeError) {
        const maxMiB = Math.floor(error.maxBytes / (1024 * 1024));
        await this.reply(message.senderId, `附件超过 ${maxMiB} MiB 上限，请压缩或裁剪后重新发送。`);
        return undefined;
      }
      if (error instanceof InboundAttachmentDownloadError) {
        if (this.options.onAttachmentsPrepared) throw new ForwardingDeferredError("附件尚未转存成功，消息暂缓转发。", { cause: error });
        await this.reply(message.senderId, "收到附件，但当前渠道下载或读取失败。请重新发送；如果仍失败，请检查该渠道的文件权限和连接状态。");
        return message.text.trim() ? [{ kind: "text", text: message.text },
          { kind: "text", text: "本轮附件下载失败，未取得附件正文。不要声称已读取文件或图片；请用户直接重发。" }] : undefined;
      }
      throw error;
    }
  }

  private async runCodexTurn(message: ChannelMessage, text: string, attachments: PromptBufferItem[] = [], queued?: {
    receipt: QueueReceipt; starting: () => void; started: (turnId: string) => void; onResultDelivery: (confirmed: boolean) => void;
  }, buffered?: { submitting: () => void; accepted: () => void }, safety?: { choiceId: string; guard: () => void }): Promise<void> {
    safety?.guard();
    const currentSession = this.executionSession(message.senderId);
    if (!queued && !currentSession) {
      await this.replySessionRequired(message.senderId);
      return;
    }
    if (!queued && currentSession?.threadId && this.runner.backendInfo?.(this.sessionHostId(currentSession)).runtime) {
      const assertCurrent = this.controlGuard(message.senderId, currentSession, "participant");
      const state = await this.runner.inspectThread(currentSession.threadId, this.sessionHostId(currentSession));
      assertCurrent();
      if (!state.resource) throw new RuntimeError("changed", "绑定的运行资源类型已改变");
      return this.runRuntimeInput(message, text, attachments, currentSession, state.resource, buffered);
    }
    if (currentSession?.workspaceState === "unknown") throw new RuntimeError("scope", "终端工作目录未确认，不能转为原生会话执行");
    const pinned = queued ? this.options.stateStore.getSession(queued.receipt.sessionId) : undefined;
    const activeProject = queued ? this.options.stateStore.getProject(pinned?.projectId ?? "") : this.options.stateStore.getActiveProject(message.senderId);
    const activeSession = pinned ?? currentSession;
    const standalone = !activeProject && activeSession?.projectBinding ? activeSession : undefined;
    if (!activeProject && !standalone) throw new Error("请先发送 /sessions 选择会话，或 /project 选择项目。");
    // Turn execution must not wait for a fresh catalog request. Account start
    // and project/session selection already establish the execution context.
    const project = standalone ? undefined : activeProject;
    const mode = queued ? "session" : this.options.stateStore.getInteractionMode(message.senderId);
    const qaContext = mode === "qa" && project ? this.resolveQaContext(project) : undefined;
    if (mode === "qa" && !qaContext) throw new Error("Current project has no available llm-wiki knowledge base");
    const session = pinned ?? currentSession!;
    const origin = queued ? {
      bindingKey: JSON.stringify([queued.receipt.accountId, session.id]), conversationId: queued.receipt.conversationId,
      actorId: queued.receipt.actorId, ...(queued.receipt.mention ? { mention: queued.receipt.mention } : {})
    } : this.participantOrigin(session);
    const recordParticipant = (nativeThreadId: string, turnId: string) => {
      try {
        if (origin) this.turnAudience.record({ bindingKey: origin.bindingKey, conversationId: origin.conversationId,
          hostId: this.sessionHostId(session) ?? "local", threadId: nativeThreadId, turnId }, origin);
      } catch { console.warn("[codex-im-gateway] accepted turn audience journal unavailable"); }
    };
    // Protect only the pre-acceptance handoff. Waiting for a whole native turn
    // here would create an implicit Gateway execution queue and restart lock.
    if (this.submittingSessions.has(session.id)) throw new CodexRunAdmissionError("handoff", session.threadId);
    const submitting = {};
    this.submittingSessions.set(session.id, submitting);
    const submitted = () => { if (this.submittingSessions.get(session.id) === submitting) this.submittingSessions.delete(session.id); };
    try {
    // A previous accepted input may have created this session's first thread.
    const fresh = this.options.stateStore.listSessions().find((item) => item.id === session.id);
    if (!fresh) throw new Error("The queued session was removed");
    session.threadId = fresh.threadId;
    const promptPreview = buildPromptPreview(text, attachments);
    if (promptPreview) {
      this.options.stateStore.setSessionPromptPreview(session.id, promptPreview);
    }
    const workspace = session.workspace;
    const threadId = session.threadId || undefined;
    if (threadId && typeof this.runner.inspectThread === "function") {
      try {
        let state = await this.runner.inspectThread(threadId, this.sessionHostId(session));
        if (!queued && !safety && await this.recoverCapacityPreflight(message.senderId, session, state)) return;
        if (!queued && !safety) state = await this.recoverSystemPreflight(message.senderId, session, state);
        assertCodexThreadRunnable(state);
      }
      catch (error) { throw communicationError(error, { phase: "preflight", operation: "thread/read", threadId }); }
    }
    const progressEnabled = session.streamReplies ?? this.options.config.streamReplies;
    const preparedActorId = origin?.actorId ?? this.actor.getStore() ?? message.senderId;
    const binding = sessionExecutionScope(this.options.stateStore, session, message.senderId);
    const identityCurrent = binding.current;
    const stillBound = () => !this.audienceSuspended && this.executionSession(message.senderId)?.id === session.id && Boolean(identityCurrent());
    const saveNativeThread = (threadId: string) => {
      return binding.acceptThread(threadId);
    };
    const assertInputCurrent = () => {
      safety?.guard();
      this.options.assertRuntimeWritable?.();
      if (!stillBound()) throw new CodexInterventionError("绑定已改变，消息未提交。");
      if (!this.hasAccess(preparedActorId, message.senderId)
        || !roleAllows(this.role(message.senderId, preparedActorId), "participant"))
        throw new CodexInterventionError("当前准入或角色权限已改变，消息未提交。");
    };
    const wantsProgress = () => stillBound()
      && (this.options.stateStore.getSession(session.id)?.streamReplies ?? this.options.config.streamReplies);
    const sentProgress = new Set<string>();
    let replyStream: TurnReplyStream | undefined;
    const prepareReplyStream = async (acceptedTurnId?: string) => {
      if (!progressEnabled || replyStream || !stillBound()) return;
      replyStream = await this.options.createTextStream?.(session, acceptedTurnId) ?? new ChannelTurnPresentation(this.channel, message.senderId, {
        headingContext: this.cardSessionContext(session),
        save: () => undefined, contextToken: this.options.stateStore.getContextToken(message.senderId),
        decorateProgress: text => {
          let url: string | undefined;
          try {
            const current = this.options.stateStore.getSession(session.id);
            if (current && stillBound()) url = this.options.ideProgressEntry?.(current);
          } catch { /* IDE metadata must not interrupt progress delivery. */ }
          return withIDEEntry(text, url, { atEnd: true });
        },
        onTextDelivered: (part) => this.options.onOutboundMessage?.({ direction: "outbound", id: part.messageId,
          recipientId: message.senderId, text: part.text, attachments: [] })
      });
      if (!this.activePresentations.has(session.id)) this.activePresentations.set(session.id, {
        hostId: this.sessionHostId(session) ?? "local", threadId: session.threadId, stream: replyStream });
    };
    const inboxOwnsPreparation = !queued && this.options.ownsPendingInput?.(message.id) === true;
    if (!queued && !inboxOwnsPreparation) await prepareReplyStream();
    let streamedAnswer = "";
    let previewItemId: string | undefined;
    let acceptedQueueTurn = false;
    let backendEntered = false;
    const submission = new TurnSubmission(this.options.inputReceipts, session.id);
    let acceptedTurnId: string | undefined;
    let activeMarked = false;
    const markActive = () => {
      if (activeMarked) return;
      activeMarked = true;
      const count = this.runningSessions.get(session.id) ?? 0;
      this.runningSessions.set(session.id, count + 1);
      if (!count) this.options.onTurnStatus?.({ senderId: message.senderId, sessionId: session.id, active: true });
    };
    if (!queued && !inboxOwnsPreparation) markActive();
    try {
      await this.withTyping(message.senderId, async () => {
        console.log(`[codex-im-gateway] starting Codex turn for ${message.senderId} in ${workspace}`);
        if (!queued && replyStream?.supported) await replyStream.progress("🤔 正在理解任务并规划下一步…");
        const prepared = await prepareTurnSubmission({ runner: this.runner, session, project, config: this.options.config,
          accountId: this.options.accountId, conversationId: bindingRecipient(message.senderId), text, items: attachments,
          source: channelPromptSource(this.channel.channel) });
        const acceptedWork = this.restartWork.capture();
        const runInput: CodexRunnerInput = {
          ...prepared,
          ...(safety ? { safetyChoiceId: safety.choiceId, threadTitle: undefined } : {}),
          prompt: qaContext ? buildQaPrompt(prepared.prompt, project!, qaContext) : prepared.prompt,
          onRecovery: async recovery => {
            if (!stillBound() || recovery.threadId !== session.threadId || recovery.turnId !== acceptedTurnId) return;
            if (wantsProgress()) await replyStream?.waitForRecovery(codexRecoverySummary(recovery));
          },
          onThreadCreated: (createdThreadId) => {
            saveNativeThread(createdThreadId);
            return this.options.onSubscriptionsChanged?.();
          },
          onTurnStarted: async ({ threadId: startedThreadId, turnId, status }) => {
            acceptedTurnId = turnId;
            submitted();
            buffered?.accepted();
            if (queued) { queued.started(turnId); acceptedQueueTurn = true; }
            saveNativeThread(startedThreadId);
            recordParticipant(startedThreadId, turnId);
            const running = status === undefined || status === "inProgress";
            if (running) acceptedWork({ hostId: this.sessionHostId(session) ?? "local", threadId: startedThreadId, turnId });
            if ((queued || inboxOwnsPreparation) && running) { await prepareReplyStream(turnId); markActive(); }
            if (replyStream) this.activePresentations.set(session.id, { hostId: this.sessionHostId(session) ?? "local",
              threadId: startedThreadId, turnId, stream: replyStream });
            await this.options.onTurnStarted?.(session, turnId, status);
            if (queued && running && wantsProgress() && replyStream?.supported) await replyStream.progress("🤔 原生队列任务已开始…");
            else if (inboxOwnsPreparation && running && wantsProgress() && replyStream?.supported)
              await replyStream.progress("🤔 已由 Codex 接收，正在执行…");
          },
          ...(qaContext ? {
            dynamicTools: llmWikiDynamicTools(),
            onDynamicToolCall: (call: CodexDynamicToolCall) => this.handleKnowledgeToolCall(qaContext, call)
          } : {}),
          ...(progressEnabled ? {
            ...(replyStream?.supported || queued || inboxOwnsPreparation ? {
              onDelta: async (delta: string, itemId?: string) => {
                if (!wantsProgress() || queued && !acceptedQueueTurn || !replyStream?.supported) return;
                if (itemId && itemId !== previewItemId) streamedAnswer = "";
                previewItemId = itemId;
                streamedAnswer += delta;
                const visible = visibleStreamingAnswer(streamedAnswer);
                if (visible) await replyStream.answer(visible);
              }
            } : {}),
            onProgress: async (progress: string, promotedItemId?: string) => {
              if (!wantsProgress() || queued && !acceptedQueueTurn) return;
              const replacesPreview = Boolean(promotedItemId && promotedItemId === previewItemId);
              if (replacesPreview) { streamedAnswer = ""; previewItemId = undefined; }
              const progressText = promotedItemId ? visibleStreamingAnswer(progress) : progress.trim();
              // Compaction can occur repeatedly in one long turn. Closing one
              // phase permits its next cycle without weakening replay dedup.
              if (progressText === "🧹 正在整理长会话上下文") sentProgress.delete("✅ 上下文整理完成");
              if (progressText === "✅ 上下文整理完成") sentProgress.delete("🧹 正在整理长会话上下文");
              if (!progressText || !replacesPreview && sentProgress.has(progressText) && !replyStream?.checkpoint().recoveryNotice) return;
              sentProgress.add(progressText);
              if (sentProgress.size > 200) sentProgress.clear();
              await replyStream?.progress(progressText, replacesPreview);
            }
          } : {}),
          onApproval: (request: CodexApprovalRequest) => this.requestApproval(message.senderId, request),
          onApprovalResult: (request, result) => this.reportApprovalResult(message.senderId, request, result),
          onUserInput: (request: import("../codex/backend.js").CodexUserInputRequest) => this.requestUserInput(message.senderId, request, this.sessionHostId(session)),
          onUserInputResult: (request: import("../codex/backend.js").CodexUserInputRequest, result: import("../codex/backend.js").CodexUserInputResult, reason?: import("../codex/backend.js").CodexUserInputResultReason) =>
            this.reportUserInputResult(message.senderId, request, result, this.sessionHostId(session), reason)
        };
        // A web/IM detach during preparation must not submit a new native input.
        // Already accepted native queue items remain owned by Codex.
        if (!queued && !stillBound()) { await replyStream?.suspend(); return; }
        this.options.assertRuntimeWritable?.();
        if (this.audienceSuspended) throw new CodexInterventionError("渠道已停止，消息未提交。");
        if (buffered) { assertInputCurrent(); buffered.submitting(); }
        backendEntered = true;
        const result = queued
          ? await this.runner.runQueuedSubmission!({ ...runInput, assertCurrent: assertInputCurrent, threadId: queued.receipt.threadId,
            queuedSubmissionId: queued.receipt.queuedSubmissionId, onQueueStarting: queued.starting,
            clientUserMessageId: queued.receipt.clientUserMessageId, acceptedTurnId: queued.receipt.turnId,
            observeOnly: queued.receipt.status === "completed",
            // Native queue consumes only its stored input and inherits native
            // settings. Do not silently apply later Bridge setting changes.
            model: undefined, effort: undefined, collaborationMode: undefined,
            projectId: undefined, projectName: undefined, threadTitle: undefined })
          : await submission.run(this.runner, runInput, assertInputCurrent);
        console.log(`[codex-im-gateway] Codex turn completed for ${message.senderId}; text=${result.text.length} chars`);
        if (result.threadId) {
          saveNativeThread(result.threadId);
        }
        if (result.threadId && result.turnId) recordParticipant(result.threadId, result.turnId);
        const parsed = parseActionBlocks(result.text, { strict: false });
        const bound = stillBound();
        const journaled = bound && result.turnId && this.options.deliverTurnResult;
        let finalText = parsed.visibleText.trim() || "处理完成。";
        // The journal owns decoration when present; standalone delivery uses
        // the same presentation policy, never a second enrichment pass.
        if (!journaled) {
          let url: string | undefined;
          try { url = await (this.options.ideFinalEntry ?? this.options.ideEntry)?.(session); } catch { /* IDE is optional. */ }
          finalText = withIDEEntry(finalText, url);
        }
        const streamed = journaled
          ? await this.options.deliverTurnResult!(session, result.turnId!, result.text)
          : bound && replyStream ? await replyStream.finalize(finalText) : false;
        let resultDelivered = Boolean(streamed);
        if (!bound) {
          await replyStream?.finalize("已切换或退出绑定；原任务结果可用 /history 查看。", false, { outcome: "detached" });
          await replyStream?.suspend();
        } else if (journaled) {
          // Shared delivery owns pending results and error notices. An
          // unacknowledged card must not fall through to a duplicate reply.
        } else if (!streamed && replyStream && (replyStream.supported || replyStream.checkpoint().terminalPages?.length)) {
          await replyStream.reportTerminalFailure();
        } else if (parsed.visibleText.trim() && !streamed) {
          await this.reply(message.senderId, finalText);
          resultDelivered = true;
        }
        if (!journaled && bound && result.turnId && resultDelivered) {
          void this.notifyTurnParticipants(session, result.turnId, stillBound, replyStream?.checkpoint());
        }
        for (const action of journaled ? [] : parsed.actions.send) {
          if (!stillBound()) break;
          await this.sendLocalMedia(message.senderId, action, this.sessionHostId(session), stillBound, session.threadId);
        }
        queued?.onResultDelivery(resultDelivered);
        await this.options.onTurnCompleted?.({
          senderId: message.senderId,
          sessionId: session.id,
          text: parsed.visibleText.trim(),
          success: true,
          turnId: result.turnId
        });
      });
    } catch (error) {
      if (queued && !acceptedQueueTurn) throw error;
      if (error instanceof CodexTurnExecutionError && error.failureCode === "safety-blocked" && error.safety && acceptedTurnId && session.threadId)
        safetyDiagnostic(this.options.stateStore.controlJournalPath,
          { hostId: this.sessionHostId(session) ?? "local", threadId: session.threadId, turnId: acceptedTurnId }, error.safety);
      if (error instanceof CodexTurnExecutionError && error.status === "failed" && error.failureCode === "model-capacity"
        && acceptedTurnId && session.threadId && stillBound()
        && this.options.deferCapacityFailure?.({ hostId: this.sessionHostId(session) ?? "local", threadId: session.threadId, turnId: acceptedTurnId })) {
        await this.options.onSubscriptionsChanged?.();
        return; // Coordinator owns recovery; do not terminalize, notify, or replay input.
      }
      error = queued ? communicationError(error, { phase: acceptedTurnId ? "observation" : backendEntered ? "submission" : "preflight",
        operation: acceptedTurnId ? "turn/observe" : backendEntered ? "turn/submit" : "turn/prepare", threadId: session.threadId, turnId: acceptedTurnId }) : submission.error(error);
      if (error instanceof TurnDeliveryError) throw error;
      // No native turn exists for a definitely unsubmitted inbox-owned input.
      // Its durable owner rechecks the receipt and emits one preparation notice;
      // retries must not manufacture task-failure cards or stop controls.
      if (inboxOwnsPreparation && !acceptedTurnId && isRetryableForwardingError(error)) throw error;
      if (error instanceof CodexRunAdmissionError) {
        // This input has no native task outcome. Close only its preparation
        // presentation; the durable inbox rechecks the ordinary-message policy.
        await replyStream?.finalize(error.message, false, { outcome: "detached" });
        throw error;
      }
      if (error instanceof TurnApplicationError) {
        if (await replyStream?.waitForBackend(error.message)) markMessageHandlingErrorReported(error);
        await this.options.onSubscriptionsChanged?.(); throw error;
      }
      if (error instanceof CodexCommunicationError && error.submission !== "not-submitted") {
        if (this.options.isRuntimeDraining?.()) { markMessageHandlingErrorReported(error); throw error; }
        console.warn(`[codex-im-gateway] backend communication ${JSON.stringify({ timestamp: new Date().toISOString(),
          phase: error.phase, operation: error.operation, submission: error.submission, code: error.code,
          threadId: error.threadId, turnId: error.turnId })}`);
        // Preserve the same card. Following reconciles late acceptance/result
        // receipts without resending the prompt or emitting task completion.
        const reported = !stillBound() || (await replyStream?.waitForBackend(
          stripBridgeErrorPrefix(userFacingMessageHandlingError(error))) ?? false);
        if (reported) markMessageHandlingErrorReported(error);
        await this.options.onSubscriptionsChanged?.();
        throw error;
      }
      if (queued && error instanceof CodexTurnExecutionError && acceptedTurnId && this.options.deliverTurnResult) {
        // Failed/interrupted native turns use the same durable delivery receipt
        // as success, including already acknowledged results after restart.
        const text = stripBridgeErrorPrefix(userFacingMessageHandlingError(error));
        if (stillBound()) queued.onResultDelivery(await this.options.deliverTurnResult(session, acceptedTurnId, text, error.status));
        await this.options.onTurnCompleted?.({ senderId: message.senderId, sessionId: session.id, text, success: false, turnId: acceptedTurnId });
        return;
      }
      let failureWasReported = !stillBound() || (await replyStream?.fail(
        stripBridgeErrorPrefix(userFacingMessageHandlingError(error)),
        error instanceof CodexTurnExecutionError && error.status === "interrupted" ? "interrupted" : "failed"
      ) ?? false);
      if (queued && error instanceof CodexTurnExecutionError) queued.onResultDelivery(failureWasReported && stillBound());
      if (!failureWasReported && replyStream && (replyStream.supported || replyStream.checkpoint().terminalPages?.length)) {
        try { failureWasReported = await replyStream.reportTerminalFailure(); }
        catch { console.warn("[codex-im-gateway] terminal delivery-error notice failed"); }
      }
      if (failureWasReported) markMessageHandlingErrorReported(error);
      if (failureWasReported && error instanceof CodexTurnExecutionError && acceptedTurnId && stillBound()) {
        void this.notifyTurnParticipants(session, acceptedTurnId, stillBound, replyStream?.checkpoint());
      }
      if (error instanceof CodexTurnExecutionError) await this.options.onTurnCompleted?.({
        senderId: message.senderId,
        sessionId: session.id,
        text: stripBridgeErrorPrefix(userFacingMessageHandlingError(error)),
        success: false
      });
      if (queued && error instanceof CodexTurnExecutionError) return;
      throw error;
    } finally {
      submitted();
      if (this.activePresentations.get(session.id)?.stream === replyStream) this.activePresentations.delete(session.id);
      if (activeMarked) {
        const count = (this.runningSessions.get(session.id) ?? 1) - 1;
        if (count) this.runningSessions.set(session.id, count);
        else {
          this.runningSessions.delete(session.id);
          this.options.onTurnStatus?.({ senderId: message.senderId, sessionId: session.id, active: false });
        }
      }
    }
    } finally { submitted(); }
  }

  /** Explicit recovery finalization only, not arbitrary history replay. The
   * coordinator journals completion before invoking this once; ambiguous media
   * sends are not replayed after restart. */
  async applyRecoveredOutput(sessionId: string, text: string, native: { hostId: string; threadId: string }): Promise<void> {
    this.options.stateStore.refresh();
    const session = this.options.stateStore.getSession(sessionId);
    if (!session || session.threadId !== native.threadId || this.sessionHostId(session) !== native.hostId) return;
    const binding = sessionExecutionScope(this.options.stateStore, session);
    if (!binding.current()) return;
    const parsed = parseActionBlocks(text, { strict: false });
    for (const action of parsed.actions.send) {
      if (!binding.current()) break;
      await this.sendLocalMedia(session.senderId, action, native.hostId, binding.current, native.threadId);
    }
  }

  async applyRecoveredAction(sessionId: string, native: { hostId: string; threadId: string }, action: TurnResultAction): Promise<void> {
    this.options.stateStore.refresh();
    const session = this.options.stateStore.getSession(sessionId);
    if (!session || session.threadId !== native.threadId || this.sessionHostId(session) !== native.hostId)
      throw new CodexInterventionError("Result application binding changed");
    const binding = sessionExecutionScope(this.options.stateStore, session);
    if (!binding.current()) throw new CodexInterventionError("Result application binding changed");
    if (!await this.sendLocalMedia(session.senderId, action.value, native.hostId, binding.current, native.threadId))
      throw new Error("Result media delivery was not confirmed");
  }

  private async codexProjectCandidates(scope: "selected" | "all" = "selected"): Promise<readonly CodexProjectCandidate[]> {
    const principal = peerPrincipal.getStore(), paired = principal ? this.options.peer?.hosts(principal) ?? [] : [];
    const selected = scope === "selected" && principal ? this.catalogHost(principal.conversationId) : undefined;
    if (selected && this.options.peer?.isRouted?.(selected)) return this.connectorProjectCandidates((this.options.peer.catalogHosts?.(selected) ?? [selected]).filter(h => !h.startsWith("peer:") || paired.includes(h)));
    if (selected?.startsWith("peer:")) return projectCandidatesFromBackendCatalog(await this.runner.listProjects(selected), undefined, selected);
    const localCandidates = !principal || this.access.requireAccess(principal.actorId, principal.conversationId).allowed
      ? await this.localCodexProjectCandidates() : [];
    const local = localCandidates.filter(p => !this.options.peer?.isFirstContactOnly?.(p.hostId ?? "local") && (!p.hostId?.startsWith("peer:") || paired.includes(p.hostId)));
    if (scope === "selected") return selected ? local.filter(p => (p.hostId ?? "local") === selected) : local;
    const remote = await Promise.allSettled(paired.map(async host => projectCandidatesFromBackendCatalog(await this.runner.listProjects(host), undefined, host)));
    return [...local, ...remote.flatMap(result => result.status === "fulfilled" ? result.value : [])];
  }

  private async connectorProjectCandidates(hosts: readonly string[]): Promise<readonly CodexProjectCandidate[]> {
    const results = await Promise.allSettled(hosts.map(async host => projectCandidatesFromConnectorCatalog(await this.runner.listProjects(host), host)));
    if (results.length && results.every(r => r.status === "rejected")) throw (results[0] as PromiseRejectedResult).reason;
    return results.flatMap(result => result.status === "fulfilled" ? result.value : []);
  }

  private async localCodexProjectCandidates(): Promise<readonly CodexProjectCandidate[]> {
    return await this.options.listCodexProjects?.() ?? projectCandidatesFromBackendCatalog(await this.runner.listProjects());
  }

  private boundProjectForCandidate(
    candidate: CodexProjectCandidate,
    projects: readonly ManagedProject[] = this.options.stateStore.listProjects()
  ): ManagedProject | undefined {
    return managedProjectForNative(candidate, projects);
  }

  private synchronizeManagedProjects(candidates: readonly CodexProjectCandidate[]): void {
    for (const project of this.options.stateStore.listProjects()) {
      this.synchronizeManagedProject(project, candidates);
    }
  }

  private synchronizeManagedProject(
    project: ManagedProject,
    candidates: readonly CodexProjectCandidate[]
  ): ManagedProject {
    const candidate = nativeProjectForManaged(project, candidates, this.options.stateStore.listProjects());
    if (!candidate?.projectId) return project;
    if (
      project.sourceProjectId === candidate.projectId
      && project.projectKind === candidate.projectKind
      && project.hostId === candidate.hostId
      && JSON.stringify(project.rootPaths) === JSON.stringify(candidate.rootPaths)
    ) return project;
    return this.options.stateStore.updateProjectMetadata(project.id, {
      sourceProjectId: candidate.projectId,
      rootPaths: candidate.rootPaths,
      projectKind: candidate.projectKind,
      hostId: candidate.hostId
    });
  }

  private ensureConversationSession(senderId: string, project: ManagedProject): ManagedSession {
    const active = this.options.stateStore.getActiveSession(senderId);
    if (active?.projectId === project.id && active.mode !== "qa") return active;
    const existing = this.options.stateStore.listSessions()
      .filter((session) => session.senderId === senderId && session.projectId === project.id && session.mode !== "qa")
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    return existing
      ? this.options.stateStore.activateSession(existing.id)
      : this.options.stateStore.createSession(senderId, project.workspace, undefined, project.id);
  }

  private ensureQaSession(
    senderId: string,
    project: ManagedProject,
    knowledgeBase: ManagedKnowledgeBase
  ): ManagedSession {
    const active = this.options.stateStore.getActiveQaSession(senderId);
    if (
      active?.projectId === project.id
      && active.knowledgeBaseId === knowledgeBase.id
    ) {
      return active;
    }
    const existing = this.options.stateStore.listSessions()
      .filter((session) => (
        session.senderId === senderId
        && session.projectId === project.id
        && session.mode === "qa"
        && session.knowledgeBaseId === knowledgeBase.id
      ))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    return existing
      ? this.options.stateStore.activateSession(existing.id)
      : this.options.stateStore.createSession(
          senderId,
          project.workspace,
          `问答 · ${knowledgeBase.name}`,
          project.id,
          "qa",
          knowledgeBase.id
        );
  }

  private resolveQaContext(project: ManagedProject): ManagedKnowledgeBase | undefined {
    const knowledgeBaseId = project.knowledgeBaseId ?? this.modeSettings.qaKnowledgeBaseId;
    return knowledgeBaseId
      ? this.options.stateStore.listKnowledgeBases().find((item) => item.id === knowledgeBaseId)
      : undefined;
  }

  private async handleKnowledgeToolCall(
    knowledgeBase: ManagedKnowledgeBase,
    call: CodexDynamicToolCall
  ): Promise<string> {
    if (call.namespace !== "knowledge" || (call.tool !== "search" && call.tool !== "get_document")) {
      throw new Error(`不允许的知识库工具：${call.namespace ?? ""}.${call.tool}`);
    }
    if (!call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments)) {
      throw new Error("知识库工具参数必须是 JSON 对象");
    }
    return this.llmWiki.call(
      knowledgeBase,
      call.tool,
      call.arguments as Record<string, unknown>
    );
  }

  private async sendLocalMedia(senderId: string, action: { type: "image" | "file" | "video"; path: string }, hostId = "local",
    isCurrent: () => boolean = () => true, threadId?: string): Promise<boolean> {
    let lease: import("../codex/output-files.js").OutputFileLease | undefined;
    try {
      if (this.audienceSuspended || !isCurrent()) return false;
      if (this.channel.capabilities.outbound[action.type] !== "available") {
        await this.reply(senderId, `当前渠道暂不支持直接发送 ${action.type} 文件：${path.basename(action.path)}`);
        return false;
      }
      if (hostId !== "local" || this.options.peer?.isRouted?.(hostId)) {
        if (!this.runner.fetchOutputFile) {
          await this.reply(senderId, `远程执行器没有文件回传端口：${path.basename(action.path)}。请通过项目 Web IDE 下载。`);
          return false;
        }
        let binding: ReturnType<typeof sessionExecutionScope> | undefined;
        if (hostId.startsWith("peer:") || this.options.peer?.isRouted?.(hostId)) {
          const session = this.executionSession(senderId);
          if (!this.options.accountId || !threadId || session?.threadId !== threadId || this.sessionHostId(session) !== hostId)
            throw new Error("Remote output has no current session binding");
          binding = sessionExecutionScope(this.options.stateStore, session);
          if (!binding.current()) throw new Error("Remote output binding changed");
        }
        lease = await this.runner.fetchOutputFile(action.path, { hostId, maxBytes: this.options.config.maxInboundBytes,
          accountId: this.options.accountId, conversationId: bindingRecipient(senderId), threadId,
          ...(this.options.inboundDir ? { directory: this.options.inboundDir } : {}) });
        if (binding && !binding.current()) throw new Error("Remote output binding changed; file was not sent");
      }
      // The read-only download may outlive a detach/rebind. Never send its bytes
      // to the newly selected conversation/thread or fall back to a local path.
      if (this.audienceSuspended || !isCurrent()) return false;
      const sent = await this.channel.sendMedia({ toUserId: senderId, path: lease?.path ?? action.path, kind: action.type,
        contextToken: this.options.stateStore.getContextToken(senderId) });
      try {
        void Promise.resolve(this.options.onOutboundMessage?.({
          direction: "outbound",
          id: sent.messageId,
          recipientId: senderId,
          text: "",
          attachments: [{ kind: action.type, label: path.basename(action.path) }]
        })).catch(() => console.warn("Channel outbound observer failed after a confirmed media delivery"));
      } catch {
        console.warn("Channel outbound observer failed after a confirmed media delivery");
      }
      return true;
    } catch (error) {
      if (!this.audienceSuspended && isCurrent()) await this.reply(senderId, `[codex-im-gateway] Failed to send ${action.type}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    } finally {
      try { await lease?.dispose(); } catch { console.warn("Remote output temporary copy cleanup failed"); }
    }
  }

  private async withTyping(senderId: string, run: () => Promise<void>): Promise<void> {
    if (this.channel.capabilities.typing !== "available") {
      await run();
      return;
    }
    const sendTyping = async (typing: boolean) => {
      try {
        await this.channel.sendTyping?.({
          toUserId: senderId,
          contextToken: this.options.stateStore.getContextToken(senderId),
          typing
        });
      } catch (error) {
        console.warn(`Channel typing indicator failed for ${senderId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    await sendTyping(true);
    const timer = setInterval(() => {
      sendTyping(true).catch((error) => {
        console.warn(`WeChat typing refresh failed for ${senderId}: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, 5_000);
    try {
      await run();
    } finally {
      clearInterval(timer);
      await sendTyping(false);
    }
  }

  private async replyStatus(senderId: string): Promise<void> {
    const session = this.executionSession(senderId), host = this.sessionHostId(session);
    const scope = session && sessionExecutionScope(this.options.stateStore, session, senderId);
    const assertAccess = this.controlGuard(senderId, session, "viewer");
    const offline = session && offlineConnectorLabel(this.options.peer, host);
    // A restarted Gateway may have the binding before it has a backend descriptor.
    // Diagnostic reads must not depend on the device being discoverable.
    let unavailable = offline ? "离线" : undefined;
    let info: ReturnType<CodexBridgeBackend["backendInfo"]> | undefined;
    if (session && !offline) {
      try { info = this.runner.backendInfo?.(host); }
      catch { unavailable = "状态暂不可读取"; }
    }
    const runtime = info?.runtime, threadId = session?.threadId;
    let status: string;
    if (runtime && threadId) {
      const state = await observeStatus(() => this.runner.inspectThread(threadId, host,
        { includeTurns: false, timeoutMs: STATUS_RPC_BUDGET_MS, purpose: "status" }));
      const resource = state.available && state.value.threadId === threadId && state.value.resource;
      if (resource && scope?.current()) {
        const labels = { idle: "空闲", working: "运行中", blocked: "等待人工处理", done: "终端报告结束", error: "终端报告错误", exited: "进程已退出", unknown: "未确认" };
        assertAccess();
        await this.reply(senderId, `当前终端：${resource.title}\n\n运行接口：${runtime.kind}\n终端状态：${labels[resource.state]}\n状态依据：${resource.evidence}\n\n这不是原生任务成功回执。/history 查看当前画面；等待人工处理时请在 Herdr 中操作。`);
        return;
      }
      unavailable = "状态暂不可读取";
    }
    if (unavailable) {
      const device = offline ?? this.options.peer?.label(host) ?? sessionHostLabel(host);
      status = ["当前工作上下文", `会话：${session?.title ?? "未绑定任何 session"}`,
        `设备：${device}（${unavailable}）`, "运行状态：暂未确认",
        this.forwardingStatusLine(senderId)].filter(Boolean).join("\n\n");
    } else {
      status = await this.statusText(senderId, info?.capabilities.liveFollow);
    }
    if (scope ? !scope.current() : Boolean(this.executionSession(senderId)))
      status = "查询期间会话绑定已改变，未展示旧目标的状态。请再次使用 /status 查看当前会话。";
    else assertAccess();
    this.options.inputReceipts?.submitting();
    await this.replyActionCard(senderId, createChoiceCard({
      title: "当前工作上下文",
      body: status.replace(/^当前工作上下文\n/, ""),
      fallbackText: status,
      choices: [
        { label: "切换模式", command: "mode", arg: "", style: "primary" },
        { label: "任务面板", command: "task", arg: "list" },
        { label: "会话", command: "sessions", arg: "" },
        ...(this.options.forwardingInbox ? [{ label: "转发记录", command: "inbox" as const, arg: "" }] : []),
        { label: "目标", command: "goal", arg: "" }
      ]
    }));
  }

  private forwardingStatusLine(senderId: string): string | undefined {
    const forwarding = this.options.forwardingStatus?.(senderId);
    if (forwarding && forwarding.waiting + forwarding.held + forwarding.unconfirmed > 0)
      return `消息转发：${forwarding.waiting} 条已保存待转发；${forwarding.unconfirmed} 条提交结果未确认；${forwarding.held} 条需核对目标或处理状态。`;
  }

  private async statusText(senderId: string, liveFollow?: boolean): Promise<string> {
    const forwarding = this.forwardingStatusLine(senderId);
    const mode = this.options.stateStore.getInteractionMode(senderId);
    const project = this.options.stateStore.getActiveProject(senderId);
    const session = this.executionSession(senderId);
    const workspace = project?.workspace ?? session?.workspace ?? this.options.config.defaultCwd;
    const knowledgeBase = project ? this.resolveQaContext(project) : undefined;
    const observation = { includeTurns: false as const, timeoutMs: STATUS_RPC_BUDGET_MS, purpose: "status" as const };
    const [taskResult, runtimeResult, stateResult] = await Promise.all([
      observeStatus(async () => {
        if (!project || !session?.threadId || !this.options.taskboard
          || !localProjectsAtWorkspace(project.workspace, this.options.stateStore.listProjects()).some(item => item.id === project.id)) return;
        const target = await this.options.taskboard.projectForWorkspace(project.workspace);
        return target ? this.options.taskboard.issueForThread(target.id, session.threadId) : undefined;
      }),
      observeStatus(() => this.runner.getRuntimeInfo(workspace, session?.threadId, this.sessionHostId(session),
        { timeoutMs: observation.timeoutMs, purpose: observation.purpose })),
      observeStatus(async () => session?.threadId && typeof this.runner.inspectThread === "function"
        ? this.runner.inspectThread(session.threadId, this.sessionHostId(session), observation) : undefined)
    ]);
    const issue = taskResult.available ? taskResult.value : undefined;
    const runtime = runtimeResult.available ? runtimeResult.value : {};
    let execution = "尚未创建任务";
    let activeTurnId: string | undefined;
    if (session?.threadId) {
      const state = stateResult.available ? stateResult.value : undefined;
      if (state && state.threadId === session.threadId) {
        activeTurnId = state.activeTurnId;
        execution = state.pendingTurnWithoutId && state.runtimeStatus !== "active"
          ? "状态异常：App 有未确认的运行中消息，但实际后端空闲"
          : state.activeFlags.includes("waitingOnApproval") ? "等待审批"
          : state.activeFlags.includes("waitingOnUserInput") ? "等待用户确认"
          : ({ active: "正在执行", idle: "空闲", notLoaded: "未加载（不能据此断言任务已结束）",
            unknown: "未确认", systemError: "系统错误" } as const)[state.runtimeStatus];
        execution += "（只读快照）";
      } else execution = "暂未确认（状态读取超时或不可用，未按空闲处理）";
    }
    return [
      "当前工作上下文",
      `项目：${project?.name ?? "尚未选择"}`,
      `模式：${formatInteractionMode(mode)}`,
      `问答知识库：${knowledgeBase?.name ?? "未绑定"}`,
      `任务：${issue ? `${issue.identifier} · ${formatTaskboardStatus(issue.status)} · ${issue.title}` : taskResult.available ? "尚未绑定 Taskboard Issue" : "关联信息暂不可读取"}`,
      `会话：${session?.title ?? "未绑定任何 session"}`,
      ...(!session ? [this.firstContactRoute(senderId)
        ? "发送普通消息即可创建默认会话。"
        : "普通消息不会提交；使用 /sessions 查看，/session 绑定或 /new 新建。"] : []),
      `对话状态：${runtime.collaborationMode === "plan" ? "计划协作" : runtime.collaborationMode === "default" ? "普通对话" : "原生模式暂未同步"}`,
      `工作目录：${workspace}`,
      `thread：${session?.threadId || "尚未创建"}`,
      `运行状态：${execution}`,
      ...(forwarding ? [forwarding] : []),
      ...(activeTurnId ? [`运行轮次：${activeTurnId}`] : []),
      `实时跟随：${liveFollow === false
        ? "当前后端不支持" : session?.follow === false || !session ? "关闭" : "开启"}`,
      ...(session && this.options.sessionFollow ? formatFollowStatus(this.options.sessionFollow.status(session)) : []),
      `backend：${this.options.config.codexBackend}`,
      `app-server transport：${this.options.config.codexAppServerTransport}`,
      `exec sandbox：${this.options.config.codexExecSandbox ?? "Codex 默认"}`,
      `model: ${runtime.model ?? (runtimeResult.available ? "(Codex default)" : "(暂未读取)")}`,
      `effort: ${runtime.effort ?? (runtimeResult.available ? "(Codex default)" : "(暂未读取)")}`,
      ...(!taskResult.available || !runtimeResult.available || !stateResult.available
        ? ["部分状态未在查询预算内确认；原任务与绑定未改变。"] : []),
      `过程回复：${(session?.streamReplies ?? this.options.config.streamReplies) ? "开启" : "关闭"}${typeof session?.streamReplies === "boolean" ? "（当前会话）" : "（全局）"}`
    ].join("\n\n");
  }

  private async handleBalanceCommand(senderId: string): Promise<void> {
    const assertCurrent = this.conversationControlGuard(senderId, "viewer");
    const hostId = this.sessionHostId(this.executionSession(senderId));
    let balance: CodexAccountBalance;
    try {
      balance = await (this.options.getCodexBalance?.(hostId) ?? this.runner.getAccountRateLimits(hostId));
    } catch (error) {
      console.warn(`Codex account balance unavailable: ${error instanceof Error ? error.message : String(error)}`);
      assertCurrent();
      await this.reply(senderId, "暂时无法获取 Codex 当前账号用量，请稍后重试。");
      return;
    }
    assertCurrent();
    await this.reply(senderId, formatAccountBalance(balance));
  }

  private async listCodexModels(senderId: string): Promise<CodexModelOption[]> {
    const session = this.executionSession(senderId);
    const scope: CodexRuntimeQuery = { cwd: session?.workspace ?? this.options.config.defaultCwd,
      threadId: session?.threadId, hostId: this.sessionHostId(session) };
    try {
      return await (this.options.listCodexModels?.(scope) ?? this.runner.listModels(scope.hostId));
    } catch (error) {
      console.warn(`Codex model list unavailable: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  private async effectiveRuntime(senderId: string): Promise<CodexRuntimeInfo> {
    const session = this.executionSession(senderId);
    const workspace = session?.workspace ?? this.options.config.defaultCwd;
    let runtime: CodexRuntimeInfo = {};
    try {
      runtime = await this.runner.getRuntimeInfo(workspace, session?.threadId, this.sessionHostId(session));
    } catch (error) {
      console.warn(`Codex runtime info unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
    return runtime;
  }

  private projectHostId(projectId?: string): string | undefined {
    return projectId ? this.options.stateStore.getProject(projectId)?.hostId : undefined;
  }

  private sessionHostId(session?: ManagedSession): string {
    return session?.hostId ?? this.projectHostId(session?.projectId) ?? "local";
  }

  private async reply(senderId: string, text: string): Promise<void> {
    const contextToken = this.options.stateStore.getContextToken(senderId);
    try {
      console.log(`[codex-im-gateway] sending reply to ${senderId}; text=${text.length} chars`);
      const sent = await this.channel.sendText({ toUserId: senderId, text, contextToken });
      this.reportCardDelivery(senderId, sent, text);
      console.log(`[codex-im-gateway] sent reply to ${senderId}`);
    } catch (error) {
      if (error instanceof ChannelContextExpiredError) {
        console.warn(`Channel reply context expired for ${senderId}; a fresh message is required.`);
        return;
      }
      throw error;
    }
  }

  private async replyActionCard(senderId: string, card: ChannelActionCard): Promise<void> {
    const interaction = this.cardInteraction.getStore();
    if (interaction && this.channel.capabilities.cardUpdates === "available") {
      try {
        console.log(`[codex-im-gateway] updating action card "${card.title}" in ${interaction.messageId}`);
        await this.channel.updateActionCard({ messageId: interaction.messageId, card });
        this.options.onOutboundMessage?.({
          direction: "outbound",
          id: interaction.messageId,
          recipientId: senderId,
          text: card.fallbackText,
          attachments: []
        });
        console.log(`[codex-im-gateway] updated action card "${card.title}"`);
        return;
      } catch (error) {
        // The platform may have applied the update before losing its receipt.
        // Keep the original surface; an exception never authorizes a new card.
        throw error;
      }
    }
    try {
      console.log(`[codex-im-gateway] sending action card "${card.title}" to ${senderId}`);
      const sent = await this.channel.sendActionCard({ toUserId: senderId, card,
        contextToken: this.options.stateStore.getContextToken(senderId) });
      this.reportCardDelivery(senderId, sent, card.fallbackText);
      console.log(`[codex-im-gateway] sent action card "${card.title}" to ${senderId}`);
    } catch (error) {
      if (error instanceof ChannelPartialDeliveryError) {
        this.reportCardDelivery(senderId, { messageId: "", parts: error.delivered }, "");
        throw error;
      }
      console.warn(`Action card delivery failed for ${senderId}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  private async replyTaskCard(message: ChannelMessage, card: ChannelTaskCard): Promise<void> {
    card = copyableTaskCard(card);
    const senderId = message.senderId;
    if (message.interaction && this.channel.capabilities.cardUpdates === "available") {
      try {
        console.log(`[codex-im-gateway] updating Taskboard card ${card.identifier} in ${message.interaction.messageId}`);
        await this.channel.updateTaskCard({ messageId: message.interaction.messageId, card });
        this.options.onOutboundMessage?.({
          direction: "outbound",
          id: message.interaction.messageId,
          recipientId: senderId,
          text: card.fallbackText,
          attachments: []
        });
        console.log(`[codex-im-gateway] updated Taskboard card ${card.identifier}`);
        return;
      } catch (error) {
        throw error;
      }
    }
    try {
      console.log(`[codex-im-gateway] sending Taskboard card ${card.identifier} to ${senderId}`);
      const sent = await this.channel.sendTaskCard({ toUserId: senderId, card,
        contextToken: this.options.stateStore.getContextToken(senderId) });
      this.reportCardDelivery(senderId, sent, card.fallbackText);
      console.log(`[codex-im-gateway] sent Taskboard card ${card.identifier} to ${senderId}`);
    } catch (error) {
      if (error instanceof ChannelPartialDeliveryError) {
        this.reportCardDelivery(senderId, { messageId: "", parts: error.delivered }, "");
        throw error;
      }
      console.warn(`Taskboard card delivery failed for ${senderId}: ${error instanceof Error ? error.message : String(error)}`);
      // Text-only capability fallback is selected by ChannelClient before its
      // first write. Do not send the body again after an uncertain card write.
      throw error;
    }
  }

  private reportCardDelivery(senderId: string, sent: ChannelReceipt, text: string): void {
    for (const part of sent.parts ?? [{ messageId: sent.messageId, text }]) {
      this.options.onOutboundMessage?.({ direction: "outbound", id: part.messageId,
        recipientId: senderId, text: part.text, attachments: [] });
    }
  }

  allowSender(senderId: string): void {
    const access = this.access;
    access.allow(senderId);
    this.options.stateStore.setPairedSenderIds(access.listPairedSenderIds());
  }

  removeSender(senderId: string): void {
    const access = this.access;
    if (access.isConfigured(senderId)) throw new Error("此身份还在固定准入配置 allowedSenderIds 中；请先从该配置移除，再撤销个人准入。");
    access.remove(senderId);
    this.options.stateStore.setPairedSenderIds(access.listPairedSenderIds());
  }

  listAllowedSenders(): string[] {
    return this.access.listPairedSenderIds();
  }

  async requestApproval(senderId: string, request: CodexApprovalRequest): Promise<CodexApprovalDecision | undefined> {
    const session = this.executionSession(senderId);
    // Project notification routes may legitimately have no matching session.
    // A bound task's question, however, cannot outlive its source binding while
    // an optional progress-card update is awaiting its provider.
    const hostId = request.hostId ?? "local";
    const binding = session?.threadId === request.threadId && this.sessionHostId(session) === hostId
      ? sessionExecutionScope(this.options.stateStore, session, senderId) : undefined;
    const active = session && this.activePresentations.get(session.id);
    if (active?.hostId === hostId && active.threadId === request.threadId && active.turnId === request.turnId) {
      try { await active.stream.setActivity("waiting-approval"); } catch { /* Presentation cannot block approval. */ }
    }
    if (this.audienceSuspended || binding && !binding.current()) {
      throw new CodexCommunicationError("observation", "interaction/unavailable", request.threadId, request.turnId);
    }
    return this.approvals.request(senderId, request);
  }

  reportApprovalResult(senderId: string, request: CodexApprovalRequest, result: ApprovalDeliveryResult): Promise<void> {
    return this.approvals.reportResult(senderId, request, result);
  }

  listApprovals() { return this.approvals.list(); }
  decideApproval(senderId: string, id: string, choice: string, version: string) {
    return this.approvals.decideCurrent(senderId, id, choice, version);
  }

  async requestUserInput(senderId: string, request: import("../codex/backend.js").CodexUserInputRequest, hostId?: string): Promise<import("../codex/backend.js").CodexUserInputAnswer | undefined> {
    const native = { ...request, hostId: hostId ?? request.hostId ?? "local" };
    const session = this.executionSession(senderId);
    if (session?.threadId !== native.threadId || (this.sessionHostId(session) ?? "local") !== native.hostId) return Promise.resolve(undefined);
    const active = this.activePresentations.get(session.id);
    // Async questions allow execution to continue; they are not a blocked turn.
    if (native.kind !== "async" && active?.hostId === native.hostId && active.threadId === native.threadId && active.turnId === native.turnId) {
      try { await active.stream.setActivity("waiting-input"); } catch { /* Preserve native question delivery. */ }
    }
    return this.userInputs.request(senderId, native);
  }

  acceptedPresentationInputs(): AcceptedPresentationInput[] {
    return [...this.userInputs.acceptedPresentationInputs(), ...this.approvals.acceptedPresentationInputs()];
  }
  private participantOrigin(session?: ManagedSession): TurnParticipantOrigin | undefined {
    const source = this.participant.getStore();
    if (!source || !session || source.conversationId !== session.senderId) return undefined;
    return { ...source, bindingKey: JSON.stringify([this.options.accountId ?? "standalone", session.id]) };
  }
  private async observeControlAudience(session: ManagedSession, turnId: string | undefined, submit: () => Promise<CodexInputReceipt>): Promise<CodexInputReceipt> {
    const origin = this.participantOrigin(session);
    const release = origin && turnId && session.threadId ? this.turnAudience.hold({ bindingKey: origin.bindingKey,
      conversationId: origin.conversationId, hostId: this.sessionHostId(session) ?? "local", threadId: session.threadId, turnId }) : () => {};
    try {
      const receipt = await submit();
      if (receipt.status !== "accepted" || receipt.threadId !== session.threadId || !receipt.turnId)
        throw new CodexCommunicationError("submission", "turn/steer", session.threadId, undefined, { code: "InvalidAcknowledgement" });
      this.options.inputReceipts?.accepted(receipt.threadId, receipt.turnId);
      await this.presentControlReceipt(session, receipt.turnId);
      return receipt;
    } finally { release(); }
  }
  private async notifyTurnParticipants(session: ManagedSession, turnId: string, isCurrent: () => boolean,
    checkpoint?: ReturnType<TurnReplyStream["checkpoint"]>): Promise<void> {
    if (!session.threadId) return;
    try { await this.turnAudience.notify({ bindingKey: JSON.stringify([this.options.accountId ?? "standalone", session.id]),
      conversationId: session.senderId, hostId: this.sessionHostId(session) ?? "local", threadId: session.threadId, turnId }, this.channel,
    { isCurrent: () => !this.audienceSuspended && isCurrent(), contextToken: this.options.stateStore.getContextToken(session.senderId),
      completedCard: completedCardForMentions(checkpoint) }); }
    catch { console.warn("[codex-im-gateway] turn mention journal unavailable; result delivery preserved"); }
  }
  private async presentControlReceipt(session: ManagedSession, turnId: string): Promise<void> {
    const inputs = this.controls.acceptedPresentationInputs().filter(input => input.hostId === (this.sessionHostId(session) ?? "local")
      && input.threadId === session.threadId && input.turnId === turnId);
    for (const input of inputs) await this.presentAcceptedInput(input);
  }
  private async presentAcceptedInput(input: AcceptedPresentationInput): Promise<void> {
    // Presentation failure cannot turn a successful native submission into an
    // execution failure. Polling recovers this exact fact from its own receipt.
    try {
      if (input.origin) this.turnAudience.record({ bindingKey: input.origin.bindingKey,
        conversationId: input.origin.conversationId, hostId: input.hostId, threadId: input.threadId, turnId: input.turnId }, input.origin, input.acceptedAt);
      if (this.options.onAcceptedInput) await this.options.onAcceptedInput(input);
      else for (const active of this.activePresentations.values()) if (active.hostId === input.hostId
        && active.threadId === input.threadId && active.turnId === input.turnId && active.stream instanceof ChannelTurnPresentation) {
        await active.stream.startSegment(input);
      }
    } catch { console.warn("[codex-im-gateway] accepted input presentation pending"); }
  }

  hasUserInput(senderId: string, request: import("../codex/backend.js").CodexUserInputRequest): boolean {
    return this.userInputs.hasRequest(senderId, request);
  }

  suspendUserInputs(): void { this.audienceSuspended = true; this.runtimeObserver.close(); this.userInputs.close(); this.approvals.close(); }
  hasBindingWork(senderId: string): boolean {
    return this.conversationWork.has(senderId) || this.approvals.hasPending(senderId) || this.userInputs.hasUnsettled(senderId);
  }

  reconcileUserInputs(): void { this.userInputs.suspendInvalidBindings(); }

  observeNativeUserInputAnswers(receipts: readonly import("../codex/async-user-input.js").NativeAsyncAnswerReceipt[]): Promise<void> {
    return this.userInputs.observeNativeAnswers(receipts);
  }

  reportUserInputResult(senderId: string, request: import("../codex/backend.js").CodexUserInputRequest,
    result: import("../codex/backend.js").CodexUserInputResult, hostId?: string,
    reason?: import("../codex/backend.js").CodexUserInputResultReason): Promise<void> {
    return this.userInputs.reportResult(senderId, { ...request, hostId: hostId ?? request.hostId ?? "local" }, result, reason);
  }
}

function channelPromptSource(channel: ChannelClient["channel"]): "WeChat" | "DingTalk" | "Feishu" | "WeCom" | "IM" {
  return { weixin: "WeChat", dingtalk: "DingTalk", feishu: "Feishu", wecom: "WeCom", generic: "IM" }[channel] as ReturnType<typeof channelPromptSource>;
}

function taskboardSkillPrompt(instruction: string): string {
  return `使用 manage-taskboard Skill 完成以下操作。遵守其线程归属、状态迁移、评论证据和验收门禁；Taskboard 是任务状态唯一事实源。\n\n${instruction}`;
}

function normalizeMode(input: string): ProjectInteractionMode | undefined {
  const value = input.trim().toLowerCase();
  if (["session", "chat", "conversation", "会话", "聊天"].includes(value)) return "session";
  if (["task", "taskboard", "任务", "面板"].includes(value)) return "task";
  if (["qa", "question", "knowledge", "问答", "知识库"].includes(value)) return "qa";
  return undefined;
}

function formatInteractionMode(mode: ProjectInteractionMode): string {
  return ({ session: "会话模式", task: "任务模式", qa: "问答模式" } as const)[mode];
}

function assertNeverMode(mode: never): never {
  throw new Error(`Unsupported project interaction mode: ${mode}`);
}

function formatGoalStatus(status: CodexThreadGoalStatus): string {
  return ({
    active: "进行中",
    paused: "已暂停",
    blocked: "受阻",
    usageLimited: "用量受限",
    budgetLimited: "预算用尽",
    complete: "已完成"
  } as const)[status];
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

function buildQaPrompt(
  prompt: string,
  project: ManagedProject,
  knowledgeBase: ManagedKnowledgeBase
): string {
  return [
    prompt,
    "",
    "[codex-channel-qa-mode]",
    `当前工作项目：${project.name}（${project.workspace}）。所有文件读取、命令和修改仍以该项目目录为 cwd。`,
    `只读知识库：${knowledgeBase.name}。它不是工作目录，不能把知识库路径当作 cwd，也不能修改知识库。`,
    "当问题需要知识库事实时，由你自主决定检索步骤：先调用 knowledge.search，必要时继续调用 knowledge.get_document 核对完整上下文。",
    "不要假装已经检索；基于知识库作答时，在相关结论附近保留搜索结果中的 anchor 引用。若没有检索到证据，明确说明。",
    "[/codex-channel-qa-mode]"
  ].join("\n");
}

function formatSessionTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function visibleConversationHistory(messages: readonly CodexHistoryMessage[]): CodexHistoryMessage[] {
  return messages.flatMap((message) => {
    if (message.kind === "progress") return [];
    const text = message.role === "user"
      ? visibleHistoryUserText(message.text)
      : visibleHistoryAssistantText(message.text);
    if (!text) return [];
    return [{ ...message, text: boundedProgressText(text, 1_600) }];
  });
}

function visibleHistoryUserText(value: string): string {
  const parsed = parsePrompt(value);
  const labels: Record<string, string> = {
    file: "文件",
    image: "图片",
    video: "视频",
    audio: "音频"
  };
  return [
    parsed.text,
    ...parsed.attachments.map((attachment) => `[${labels[attachment.kind] ?? "附件"}：${attachment.label}]`)
  ].filter(Boolean).join("\n").trim();
}

function visibleHistoryAssistantText(value: string): string {
  try {
    return parseActionBlocks(value, { strict: false }).visibleText.trim();
  } catch {
    // A malformed action block in old history must not make the whole history
    // command fail. Hide the block and retain the user-visible answer around it.
    return value.replace(
      /```(?:codex-im-gateway|codex-channel-bridge|codex-weixin(?:-server)?)-actions\s*[\s\S]*?```/gi,
      ""
    ).trim();
  }
}

function formatConversationHistory(messages: readonly CodexHistoryMessage[]): string {
  return messages.map((message) => {
    const role = message.role === "user" ? "👤 用户" : "🤖 Codex";
    const time = message.createdAt ? ` · ${formatSessionTime(message.createdAt)}` : "";
    return `${role}${time}\n${message.text}`;
  }).join("\n\n");
}

function codexSessionCandidatePreview(candidate: CodexSessionCandidate): string | undefined {
  if (!candidate.lastUserMessage) return undefined;
  const parsed = parsePrompt(candidate.lastUserMessage);
  return buildPromptPreview(parsed.text, parsed.attachments);
}

function codexThreadStateCandidate(state: CodexThreadState, fallbackWorkspace: string): CodexSessionCandidate {
  return {
    threadId: state.threadId,
    workspace: state.cwd ?? fallbackWorkspace,
    lastUsedAt: state.updatedAt ?? new Date(0).toISOString(),
    persistence: state.persistence,
    runtimeStatus: state.runtimeStatus,
    activeFlags: state.activeFlags,
    ...(state.latestTurnStatus ? { latestTurnStatus: state.latestTurnStatus } : {}),
    ...(state.title ? { title: state.title } : {}),
    ...(state.preview ? { lastUserMessage: state.preview } : {})
  };
}

function projectSessionChoiceStateLabel(choice: ProjectSessionChoice): string {
  const candidate = choice.candidate;
  if (!candidate) return choice.managed?.threadId ? "状态未知" : "尚未开始";
  if (candidate.persistence === "archived") return "已归档";
  if (candidate.persistence === "missing") return "已失效";
  if (candidate.runtimeStatus === "systemError") return "系统错误";
  if (candidate.desktopOwned) return "Desktop 已打开";
  if (candidate.runtimeStatus === "active") {
    if (candidate.activeFlags?.includes("waitingOnApproval")) return "等待审批";
    if (candidate.activeFlags?.includes("waitingOnUserInput")) return "等待输入";
    return "执行中";
  }
  if (candidate.latestTurnStatus === "failed") return "上次执行失败";
  if (candidate.latestTurnStatus === "interrupted") return "上次已停止";
  if (candidate.runtimeStatus === "notLoaded") return "未加载";
  if (candidate.runtimeStatus === "idle") return candidate.persistence === "ephemeral" ? "临时会话" : "空闲";
  return candidate.persistence === "ephemeral" ? "临时会话" : "状态未知";
}

function unavailableProjectSessionChoiceReason(choice: ProjectSessionChoice): string | undefined {
  const candidate = choice.candidate;
  if (candidate?.persistence === "archived") {
    return "这个 Codex session 已归档。Bridge 不会静默恢复它；请先在 Codex App 中取消归档，再重新选择。";
  }
  if (candidate?.persistence === "missing") {
    return "这个 Codex session 已不存在或被删除，原绑定已经失效。请重新选择其他 session，或新建一个 session。";
  }
  if (candidate?.runtimeStatus === "systemError") {
    return "这个 Codex session 当前处于系统错误状态。请先在 Codex App 中打开并处理错误，再重新选择。";
  }
  return undefined;
}

function stripBridgeErrorPrefix(message: string): string {
  return message.replace(/^\[(?:codex-im-gateway|codex-channel-bridge)]\s*/i, "");
}


const fallbackEfforts = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

function selectModel(models: CodexModelOption[], input: string): CodexModelOption | undefined {
  if (/^\d+$/.test(input)) {
    return models[Number(input) - 1];
  }
  const normalized = input.toLowerCase();
  return models.find((model) => model.model.toLowerCase() === normalized);
}

function isPlausibleModelId(input: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(input);
}

function availableEfforts(model: CodexModelOption | undefined, models: CodexModelOption[]): string[] {
  const advertised = model?.supportedEfforts.length
    ? model.supportedEfforts.map((option) => option.effort)
    : models.flatMap((option) => option.supportedEfforts.map((effort) => effort.effort));
  return advertised.length ? [...new Set(advertised)] : fallbackEfforts;
}

function selectEffort(efforts: string[], input: string): string | undefined {
  if (/^\d+$/.test(input)) {
    return efforts[Number(input) - 1];
  }
  const normalized = input.toLowerCase();
  return efforts.find((effort) => effort.toLowerCase() === normalized);
}

function formatEffort(effort?: string): string {
  if (!effort) return "Codex 默认";
  const labels: Record<string, string> = {
    minimal: "最小",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "超高",
    max: "最大",
    ultra: "极高"
  };
  return labels[effort] ? `${labels[effort]}（${effort}）` : effort;
}

function visibleStreamingAnswer(text: string): string {
  const actionFence = text.search(/```codex-(?:im-gateway|channel-bridge|weixin)-actions\b/i);
  return (actionFence >= 0 ? text.slice(0, actionFence) : text).trim();
}

function boundedProgressText(value: string, max: number): string {
  const text = value.trim();
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}
