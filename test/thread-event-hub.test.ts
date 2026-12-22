import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ThreadEventHub, type ThreadSubscription } from "../src/server/thread-event-hub.js";
import type { CodexThreadSnapshot } from "../src/codex/backend.js";

test("a warm scan checkpoints health once and does not re-enumerate bindings", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "follow-health-batch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, "follow.json");
  const rows: ThreadSubscription[] = Array.from({ length: 16 }, (_, i) => ({
    key: String(i), threadId: String(i), hostId: "local", recipientId: "room", managed: false,
    client: { async sendText() { throw Error("unexpected delivery"); } }
  }));
  const current = new Map(rows.map(s => [s.key, s]));
  let scans = 0, fail = false;
  const hub = new ThreadEventHub({ filePath, subscriptions: () => { scans++; return rows; },
    subscription: key => current.get(key), backend: () => ({
      async readThreadSnapshot(threadId): Promise<CodexThreadSnapshot> {
        if (fail && threadId === "1") throw Error("unavailable");
        return { state: { threadId, persistence: "active", runtimeStatus: "idle", activeFlags: [] },
          turns: [{ id: "old", status: "completed", messages: [] }] };
      }
    }) });
  t.after(() => hub.stop());
  await hub.refresh();
  const saves = t.mock.method(fs, "renameSync");
  scans = 0; fail = true;
  await hub.refresh();
  assert.equal(scans, 1);
  assert.equal(saves.mock.calls.filter(c => c.arguments[1] === filePath).length, 1);
  const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.equal(saved["0"].syncStatus, "synced");
  assert.equal(saved["1"].syncStatus, "failed");
  assert.equal(saved["2"].historyBoundary.turnId, "old");
  current.delete("2");
  assert.equal(hub.status("2").status, "disabled");
  assert.equal((await hub.synchronize("2")).status, "disabled");
  assert.equal(scans, 1, "a missing binding must not use stale list data");
});

test("a keyed binding rechecks client ownership after the snapshot await", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "follow-keyed-rebind-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const makeClient = () => ({ async sendText(): Promise<never> { throw Error("unexpected delivery"); } });
  const original: ThreadSubscription = { key: "k", hostId: "local", threadId: "thread",
    recipientId: "room", managed: false, client: makeClient() };
  let current = original;
  const hub = new ThreadEventHub({ filePath: path.join(root,"follow.json"), subscriptions: () => [original],
    subscription: () => current, backend: () => ({
      async readThreadSnapshot(threadId): Promise<CodexThreadSnapshot> {
        current = { ...original, client: makeClient() };
        return { state: { threadId, persistence: "active", runtimeStatus: "idle", activeFlags: [] }, turns: [] };
      }
    }) });
  t.after(() => hub.stop());
  assert.equal((await hub.synchronize("k")).failure?.code, "binding-changed");
});

test("a follow scan isolates native reads across member authorities even for the same thread", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-follow-members-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const members: ThreadSubscription[] = ["a","b"].map(key => ({ key, readScope:key, hostId:"local",threadId:"thread",
    recipientId:key, managed:false, client:{async sendText() { return {messageId:"fixture"}; }} }));
  const calls: string[] = [];
  const hub = new ThreadEventHub({filePath:path.join(root,"follow.json"),subscriptions:() => members,backend:sub => ({
    async readThreadSnapshot(): Promise<CodexThreadSnapshot> {
      calls.push(sub.key);
      if (sub.key === "b") throw Error("member access unavailable");
      return {state:{threadId:"thread",persistence:"active",runtimeStatus:"idle",activeFlags:[]},turns:[]};
    }
  })});
  t.after(() => hub.stop());
  await hub.refresh();
  assert.deepEqual(calls.sort(),["a","b"]);
  assert.equal(hub.status("a").status,"synced");
  assert.equal(hub.status("b").status,"failed");
});

test("systemError follow reports the real normalized reason without synthesizing a task completion or new card", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-follow-system-error-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let writes = 0;
  const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
    client: { async sendText() { writes++; return { messageId: "notice" }; } } };
  const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub], backend: () => ({
    async readThreadSnapshot(): Promise<CodexThreadSnapshot> { return { state: { threadId: "thread", persistence: "active", runtimeStatus: "systemError",
      activeFlags: [], lastTurnFailure: { turnId: "failed", code: "unintended-activity" } }, turns: [] }; }
  }) });
  t.after(() => hub.stop());
  const status = await hub.synchronize("binding");
  assert.equal(status.failure?.code, "unavailable"); assert.match(status.failure?.message ?? "", /systemError/);
  assert.match(status.failure?.message ?? "", /Potentially unintended activity/);
  assert.equal(writes, 0); assert.equal(status.resultDelivery?.pending, 0);
});

test("background and forced follow retain five unsent historical results without creating a notification burst", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-unsent-route-recovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, "follow.json");
  const pendingTerminals = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`old-turn-${index}`, {
    text: `old-result-${index}`, checkpoint: {
      streamId: `logical-${index}`, creationAttempted: true, startedAt: Date.now(),
      progressEntries: [], thought: "", answerPreview: "", finished: false,
      terminal: { text: `old-result-${index}`, error: false },
      bootstrap: { version: 1, instanceId: `logical-${index}`, recipientId: "chat", stage: "create-rejected",
        failure: { operation: "create", code: "RouteUnconfirmed", uncertain: false } }
    }
  }]));
  fs.writeFileSync(filePath, JSON.stringify({ binding: {
    eventVersion: 2, deliveryVersion: 1, hostId: "local", threadId: "thread", initialized: true,
    sequence: 0, delivered: [], completed: [], baseline: [], pendingTerminals: { ...pendingTerminals,
      "visible-old-turn": { text: "原卡真实答案", checkpoint: { streamId: "visible-card", messageId: "visible-card", startedAt: Date.now(),
        progressEntries: [], thought: "", answerPreview: "", finished: false } } }
  } }));
  const starts: string[] = [], notices: string[] = [], updates: string[] = [];
  const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
    client: { resumableTextStream: true,
      async sendText(input) { notices.push(input.text); return { messageId: "notice" }; },
      async startTextStream(input) { starts.push(input.streamId!); return { messageId: input.streamId! }; },
      async updateTextStream(input) { assert.equal(input.messageId, "visible-card"); updates.push(input.text); }
    }
  };
  const hub = new ThreadEventHub({ filePath, subscriptions: () => [sub], backend: () => ({
    async readThreadSnapshot() { return { state: { threadId: "thread", persistence: "active", runtimeStatus: "idle", activeFlags: [] }, turns: [] }; }
  }) });
  t.after(() => hub.stop());
  await hub.refresh();
  await hub.synchronize("binding");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(starts, []);
  assert.deepEqual(notices, []);
  assert.deepEqual(updates, ["原卡真实答案"]);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(filePath, "utf8")).binding.pendingTerminals).length, 5);
  assert.equal(hub.status("binding").resultDelivery?.deferred, 5);
  await hub.refresh(); assert.equal(starts.length, 0);
});

for (const unavailable of ["archived", "missing", "systemError", "absent-history"] as const) {
  test(`${unavailable} observations never become a synthetic final result`, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-observation-not-final-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const writes: Array<{ text: string; finalize?: boolean }> = [];
    const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
      client: { resumableTextStream: true,
        async sendText(input) { writes.push(input); return { messageId: "notice" }; },
        async startTextStream(input) { writes.push(input); return { messageId: "original" }; },
        async updateTextStream(input) { writes.push(input); } } };
    const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub], backend: () => ({
      async readThreadSnapshot(): Promise<CodexThreadSnapshot> { return { state: { threadId: "thread",
        persistence: unavailable === "archived" || unavailable === "missing" ? unavailable : "active",
        runtimeStatus: unavailable === "systemError" ? "systemError" : "idle", activeFlags: [] }, turns: [] }; }
    }) });
    t.after(() => hub.stop());
    await hub.started("local", "thread", "turn", new Date().toISOString());
    await hub.activity("local", "thread", "turn", "正常进展");
    const count = writes.length;
    await hub.refresh(); await hub.synchronize("binding");
    if (unavailable === "archived") assert.equal(hub.status("binding").status,"suspended");
    assert.equal(writes.length, count);
    assert.equal(hub.status("binding").resultDelivery?.pending, 0);
    assert.equal(hub.status("binding").resultDelivery?.lastDeliveredTurnId, undefined);
    assert.equal(hub.status("binding").failure?.code, unavailable === "absent-history" ? "unconfirmed" : "unavailable");
    await hub.completion("local", "thread", "turn", "实际最终结果");
    assert.equal(writes.at(-1)?.text, "实际最终结果");
    assert.equal(writes.at(-1)?.finalize, true);
  });
}

test("legacy synthetic observation receipts are quarantined and the same card receives only the real final", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-legacy-observation-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, "follow.json");
  const notice = "会话已归档、不可用或发生系统错误；请在 Codex 中检查。";
  const checkpoint = { streamId: "original", messageId: "original", startedAt: Date.now(), progressEntries: [],
    thought: "", answerPreview: notice, finished: true, terminal: { text: notice, error: false } };
  fs.writeFileSync(filePath, JSON.stringify({ binding: { eventVersion: 2, deliveryVersion: 1, hostId: "local", threadId: "thread",
    turnId: "turn", checkpointTurnId: "turn", sequence: 0, initialized: true, delivered: [], completed: ["turn"], baseline: [], checkpoint,
    pendingTerminals: { old: { text: notice, checkpoint } } } }));
  const updates: string[] = [];
  const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
    client: { resumableTextStream: true,
      async sendText() { throw new Error("must not send notices"); }, async startTextStream() { throw new Error("must not create"); },
      async updateTextStream(input) { assert.equal(input.messageId, "original"); updates.push(input.text); } } };
  const hub = new ThreadEventHub({ filePath, subscriptions: () => [sub], backend: () => ({ async readThreadSnapshot() {
    return { state: { threadId: "thread", persistence: "active", runtimeStatus: "idle", activeFlags: [] },
      turns: [{ id: "turn", status: "completed", messages: [{ id: "answer", role: "assistant", text: "真实结果" }] }] } as CodexThreadSnapshot;
  } }) });
  t.after(() => hub.stop());
  await hub.refresh(); await hub.refresh();
  assert.deepEqual(updates, ["真实结果"]);
  const saved = JSON.parse(fs.readFileSync(filePath, "utf8")).binding;
  assert.equal(saved.observationNotices.old.text, notice);
  assert.equal(saved.observationNotices.turn.text, notice);
  assert.deepEqual(saved.pendingTerminals, {});
  assert.equal(saved.completed.at(-1), "turn");
});

test("an active owner conflicting with acknowledged completion is not blamed on IM permissions", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-follow-owner-conflict-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, "follow.json");
  fs.writeFileSync(filePath, JSON.stringify({ binding: {
    eventVersion: 2, deliveryVersion: 1, hostId: "local", threadId: "thread", turnId: "turn",
    checkpointTurnId: "turn", initialized: true, sequence: 0, delivered: [], completed: ["turn"], baseline: [],
    checkpoint: { streamId: "original", messageId: "original", startedAt: Date.now(), progressEntries: [],
      thought: "", answerPreview: "", terminal: { text: "already delivered", error: false }, finished: true }
  } }));
  const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
    client: { resumableTextStream: true, async sendText() { throw new Error("must not resend"); },
      async startTextStream() { throw new Error("must not replace"); }, async updateTextStream() { throw new Error("must not reopen"); } } };
  const hub = new ThreadEventHub({ filePath, subscriptions: () => [sub], backend: () => ({
    async readThreadSnapshot() { return { state: { threadId: "thread", persistence: "active", runtimeStatus: "active",
      activeFlags: [], activeTurnId: "turn" }, turns: [{ id: "turn", status: "inProgress", messages: [] }] }; }
  }) });
  t.after(() => hub.stop());
  const result = await hub.synchronize("binding");
  assert.equal(result.status, "unconfirmed");
  assert.equal(result.failure?.code, "unconfirmed");
  assert.match(result.failure?.message ?? "", /完成回执.*状态相互冲突/);
  assert.doesNotMatch(result.failure?.message ?? "", /权限/);
  assert.equal(JSON.parse(fs.readFileSync(filePath, "utf8")).binding.checkpoint.messageId, "original");
});

test("/stream off suppresses followed progress but sends the final result exactly once", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-follow-stream-off-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const texts: string[] = [];
  let starts = 0;
  const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "thread", recipientId: "chat",
    managed: false, progressEnabled: false, client: {
      async sendText(x) { texts.push(x.text); return { messageId: "text" }; },
      async startTextStream() { starts++; return { messageId: "card" }; }, async updateTextStream() {}
    }
  };
  const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot() { return { state: { threadId: "thread", persistence: "active", runtimeStatus: "notLoaded", activeFlags: [] }, turns: [] }; } }) });
  t.after(() => hub.stop());
  await hub.started("local", "thread", "turn", new Date().toISOString());
  await hub.activity("local", "thread", "turn", "MUST_NOT_SEND_PROGRESS");
  await hub.completion("local", "thread", "turn", "最终结果");
  await hub.completion("local", "thread", "turn", "最终结果");
  assert.equal(starts, 0);
  assert.deepEqual(texts, ["最终结果"]);
});

test("a snapshot read before switching bindings cannot open the old session card", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-follow-switch-read-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const texts: string[] = [];
  let sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "old", recipientId: "chat", managed: false,
    client: { async sendText(x) { texts.push(x.text); return { messageId: "text" }; } } };
  let release!: (snapshot: CodexThreadSnapshot) => void;
  const reading = new Promise<CodexThreadSnapshot>(resolve => { release = resolve; });
  const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ readThreadSnapshot: () => reading }) });
  t.after(() => hub.stop());
  const refresh = hub.refresh();
  sub = { ...sub, threadId: "new" };
  release({ state: { threadId: "old", persistence: "active", runtimeStatus: "active", activeFlags: [], activeTurnId: "old-turn" },
    turns: [{ id: "old-turn", status: "inProgress", messages: [{ id: "progress", role: "assistant", kind: "progress", text: "OLD_PROGRESS" }] }] });
  await refresh;
  assert.deepEqual(texts, []);
});

test("switching binding during an active stream closes the old card and follows only the new task", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-follow-switch-card-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writes: Array<{ text: string; finalize?: boolean }> = [];
  let starts = 0;
  let sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "old", recipientId: "chat", managed: false,
    client: {
      async sendText(x) { writes.push(x); return { messageId: "text" }; },
      async startTextStream(x) { starts++; writes.push(x); return { messageId: `card-${starts}` }; },
      async updateTextStream(x) { writes.push(x); }
    } };
  const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot(threadId) { return { state: { threadId, persistence: "active", runtimeStatus: "active", activeFlags: [], activeTurnId: threadId + "-turn" },
      turns: [{ id: threadId + "-turn", status: "inProgress", messages: [] }] }; } }) });
  t.after(() => hub.stop());
  await hub.refresh();
  sub = { ...sub, threadId: "new" };
  await hub.refresh();
  const count = writes.length;
  await hub.activity("local", "old", "old-turn", "OLD_PROGRESS");
  await hub.completion("local", "old", "old-turn", "OLD_RESULT");
  assert.equal(writes.length, count);
  assert.equal(starts, 2);
  assert.ok(writes.some(x => x.finalize && x.text.includes("已切换绑定")));
  await hub.completion("local", "new", "new-turn", "新结果");
  assert.equal(writes.at(-1)?.text, "新结果");
});

test("session following recovers one card after an outage without replaying a burst of reasoning titles", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-follow-progress-recovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let offline = false, starts = 0;
  const frames: Array<{ messageId: string; text: string; finalize?: boolean }> = [];
  const texts: string[] = [];
  const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
    client: {
      async sendText() { throw new Error("must not create one-shot cards"); },
      async sendProgressText(input) { texts.push(input.text); return { messageId: "plain" }; },
      async startTextStream() { starts++; return { messageId: "original" }; },
      async updateTextStream(input) {
        frames.push(input);
        if (offline) throw Object.assign(new Error("DNS unavailable"), { code: "ENOTFOUND" });
      }
    }
  };
  const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub], backend: () => ({
    async readThreadSnapshot() { return { state: { threadId: "thread", persistence: "active", runtimeStatus: "notLoaded", activeFlags: [] }, turns: [] }; }
  }) });
  t.after(() => hub.stop());
  await hub.started("local", "thread", "turn", new Date().toISOString());
  await hub.activity("local", "thread", "turn", "开始执行");
  offline = true;
  await hub.activity("local", "thread", "turn", "🤔 Waiting on session");
  t.mock.timers.tick(500);
  await new Promise<void>((resolve) => setImmediate(resolve));
  for (let i = 0; i < 20; i++) await hub.activity("local", "thread", "turn", `🤔 Heading ${i}`);
  await hub.activity("local", "thread", "turn", "最新公开进展");
  offline = false;
  t.mock.timers.tick(5_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(starts, 1);
  assert.equal(frames.length, 2);
  assert.equal(frames[1].messageId, "original");
  assert.match(frames[1].text, /最新公开进展/);
  assert.ok(texts.every((text) => !text.includes("Heading")));
  await hub.completion("local", "thread", "turn", "最终结果");
  const count = frames.length;
  await hub.activity("local", "thread", "turn", "迟到进度");
  t.mock.timers.tick(60_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(frames.length, count);
  assert.equal(frames.at(-1)?.finalize, true);
});

test("a loaded snapshot can deliver a short next turn completed between polling ticks", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-short-turn-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writes: string[] = [];
  const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "main", recipientId: "chat", managed: false,
    client: { async sendText(x) { writes.push(x.text); return { messageId: "text" }; } }
  };
  let turns: CodexThreadSnapshot["turns"] = [];
  const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot() {
      return { state: { threadId: "main", persistence: "active", runtimeStatus: "idle", activeFlags: [] }, turns };
    } })
  });
  await hub.refresh();
  await hub.started("local", "main", "first", "2026-09-10T00:00:00Z");
  await hub.completion("local", "main", "first", "第一轮完成");
  turns = [{ id: "second", status: "completed", startedAt: "2026-09-10T00:01:00Z",
    messages: [{ id: "answer", role: "assistant", text: "快速第二轮完成" }] }];
  await hub.refresh();
  await hub.refresh();
  assert.deepEqual(writes, ["第一轮完成", "快速第二轮完成"]);
  await hub.stop();
});

test("foreign and delayed turn events cannot replace an active card or emit internal results", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-turn-guard-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writes: Array<{ text: string; finalize?: boolean }> = [];
  let starts = 0;
  const sub: ThreadSubscription = {
    key: "binding", hostId: "local", threadId: "main", recipientId: "chat", managed: false,
    client: {
      async sendText(input) { writes.push(input); return { messageId: "text" }; },
      async startTextStream(input) { starts++; writes.push(input); return { messageId: `card-${starts}` }; },
      async updateTextStream(input) { writes.push(input); }
    }
  };
  const options = { filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot(): Promise<CodexThreadSnapshot> {
      return { state: { threadId: "main", persistence: "active", runtimeStatus: "notLoaded", activeFlags: [] }, turns: [] };
    } })
  };
  const hub = new ThreadEventHub(options);
  await hub.started("local", "main", "user-turn", "2026-09-10T01:00:00Z");
  await hub.activity("local", "main", "user-turn", "正常进展");
  const count = writes.length;
  for (let i = 0; i < 20; i++) {
    await hub.activity("local", "main", `review-${i}`, "INTERNAL_PROGRESS");
    await hub.completion("local", "main", `review-${i}`, '{"outcome":"allow"}');
  }
  assert.equal(writes.length, count);
  assert.equal(starts, 1);
  await hub.completion("local", "main", "user-turn", "真实结论");
  await hub.started("local", "main", "next-turn", "2026-09-10T01:01:00Z");
  await hub.activity("local", "main", "next-turn", "下一轮进展");
  const nextCount = writes.length;
  await hub.started("local", "main", "unknown-old-turn", "2026-09-10T00:59:00Z");
  await hub.activity("local", "main", "user-turn", "旧进展");
  await hub.completion("local", "main", "user-turn", "旧结论");
  assert.equal(writes.length, nextCount);
  assert.equal(starts, 2);
  assert.equal(writes.filter((x) => x.finalize).length, 1);
  assert.equal(writes.find((x) => x.finalize)?.text, "真实结论");
  await hub.stop();
  const restarted = new ThreadEventHub(options);
  await restarted.activity("local", "main", "user-turn", "重启后的旧进展");
  assert.equal(writes.length, nextCount);
  await restarted.stop();
});

test("legacy polluted checkpoints are not replayed after upgrading the event boundary", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-legacy-checkpoint-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, "follow.json");
  const leaked = "INTERNAL_REVIEW_MUST_NOT_REPLAY";
  fs.writeFileSync(filePath, JSON.stringify({ binding: {
    hostId: "local", threadId: "main", turnId: "review-turn", sequence: 1, initialized: true,
    completed: [], baseline: [], delivered: [],
    terminalPending: { turnId: "review-turn", text: leaked, fallbackSent: false },
    checkpoint: { messageId: "old-card", startedAt: Date.now(), progressEntries: [leaked],
      thought: leaked, answerPreview: leaked, finished: false }
  } }));
  const writes: string[] = [];
  const sub: ThreadSubscription = { key: "binding", hostId: "local", threadId: "main", recipientId: "chat", managed: false,
    client: { resumableTextStream: true,
      async sendText(x) { writes.push(x.text); return { messageId: "text" }; },
      async startTextStream(x) { writes.push(x.text); return { messageId: "new-card" }; },
      async updateTextStream(x) { writes.push(x.text); }
    }
  };
  const hub = new ThreadEventHub({ filePath, subscriptions: () => [sub], backend: () => ({
    async readThreadSnapshot() { return { state: { threadId: "main", persistence: "active", runtimeStatus: "notLoaded", activeFlags: [] }, turns: [] }; }
  }) });
  await hub.refresh();
  assert.equal(writes.length, 0);
  await hub.started("local", "main", "real-turn", new Date().toISOString());
  await hub.activity("local", "main", "real-turn", "正常进度");
  assert.ok(writes.some((x) => x.includes("正常进度")));
  assert.ok(writes.every((x) => !x.includes(leaked)));
  assert.ok(!fs.readFileSync(filePath, "utf8").includes(leaked));
  await hub.stop();
});

test("recovers a managed turn that completed offline before the first snapshot", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-managed-recovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let starts = 0;
  const finalized: string[] = [];
  const sub: ThreadSubscription = {
    key: "binding", hostId: "local", threadId: "", recipientId: "chat", managed: true,
    client: {
      resumableTextStream: true,
      async startTextStream() { starts++; return { messageId: "original" }; },
      async updateTextStream(input) {
        if (input.finalize) { assert.equal(input.messageId, "original"); finalized.push(input.text); }
      },
      async sendText() { throw new Error("must reuse original card"); }
    }
  };
  const options = { filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot(): Promise<CodexThreadSnapshot> {
      return {
        state: { threadId: "created-thread", persistence: "active", runtimeStatus: "idle", activeFlags: [] },
        turns: [{ id: "new-turn", status: "completed", messages: [{ id: "final", role: "assistant", text: "离线完成的结果" }] }]
      };
    } })
  };
  const first = new ThreadEventHub(options);
  await first.managedStream(sub).progress("任务已提交");
  sub.threadId = "created-thread";
  first.managedStarted(sub, "new-turn");
  await first.stop();
  sub.managed = false;
  const restarted = new ThreadEventHub(options);
  await restarted.refresh();
  await restarted.refresh();
  assert.equal(starts, 1);
  assert.deepEqual(finalized, ["离线完成的结果"]);
  await restarted.stop();
});

test("an idle owner recovers the exact managed answer on its original card before the live callback", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-managed-idle-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const finals: string[] = [], effects: string[] = [];
  let cards = 0, authorized = true, receiptScanFailed = false;
  const sub: ThreadSubscription = { key: "binding", hostId: "remote", threadId: "thread", recipientId: "chat", managed: true,
    client: { resumableTextStream: true, async sendText() { throw Error("expected original card"); },
      async startTextStream() { cards++; return { messageId: "original" }; },
      async updateTextStream(frame) { assert.equal(frame.messageId, "original"); if (frame.finalize) finals.push(frame.text); } } };
  const snapshot: CodexThreadSnapshot = { state: { threadId: "thread", persistence: "active", runtimeStatus: "idle", activeFlags: [] },
    turns: [{ id: "previous", status: "completed", messages: [{ role: "assistant", id: "p", text: "previous answer" }] }] };
  const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot() { return structuredClone(snapshot); } }),
    onInputObservation: async () => { if (receiptScanFailed) throw Error("historical receipt unavailable"); },
    resultReady: () => authorized,
    applyResult: async (_sub, _turn, text) => { effects.push(text); return undefined; } });
  t.after(() => hub.stop());
  await hub.managedStream(sub).progress("正在查询");
  await hub.managedTurnStarted(sub, "accepted");
  await hub.synchronize(sub.key);
  const turn: CodexThreadSnapshot["turns"][number] = { id: "accepted", status: "completed",
    messages: [{ id: "progress", role: "assistant", kind: "progress", text: "阶段成果" }] };
  snapshot.turns.push(turn);
  receiptScanFailed = true;
  await hub.synchronize(sub.key);
  turn.messages.push({ id: "final", role: "assistant", text: "完整的最终答复" });
  snapshot.state.runtimeStatus = "notLoaded"; await hub.synchronize(sub.key);
  snapshot.state.runtimeStatus = "active"; snapshot.state.activeTurnId = turn.id; await hub.synchronize(sub.key);
  assert.deepEqual(finals, []); assert.deepEqual(effects, []);
  snapshot.state.runtimeStatus = "idle"; delete snapshot.state.activeTurnId;
  snapshot.state.pendingTurnWithoutId = true; await hub.synchronize(sub.key);
  delete snapshot.state.pendingTurnWithoutId;
  authorized = false; await hub.synchronize(sub.key);
  receiptScanFailed = false; await hub.synchronize(sub.key);
  assert.deepEqual(finals, []); assert.deepEqual(effects, []);
  authorized = true;
  await hub.synchronize(sub.key);
  assert.deepEqual(finals, ["完整的最终答复"]);
  assert.equal(await hub.managedCompletion(sub, "accepted", "完整的最终答复"), true);
  await hub.synchronize(sub.key);
  assert.deepEqual(effects, finals); assert.equal(cards, 1);
  assert.equal(hub.status(sub.key).resultDelivery?.lastDeliveredTurnId, "accepted");
});

test("notLoaded snapshots never finalize a Desktop-owned turn and late progress cannot reopen it", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-not-loaded-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writes: Array<{ text: string; finalize?: boolean }> = [];
  let starts = 0;
  const sub: ThreadSubscription = {
    key: "binding", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
    client: {
      resumableTextStream: true,
      async sendText(input) { writes.push(input); return { messageId: "text" }; },
      async startTextStream(input) { starts++; writes.push(input); return { messageId: "card" }; },
      async updateTextStream(input) { writes.push(input); }
    }
  };
  const hub = new ThreadEventHub({
    filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot() {
      return { state: { threadId: "thread", persistence: "active", runtimeStatus: "notLoaded", activeFlags: [] },
        turns: [{ id: "turn", status: "interrupted", messages: [] }] };
    } })
  });
  await hub.refresh();
  await hub.activity("local", "thread", "turn", "检查实际进展");
  await hub.refresh();
  assert.equal(writes.filter((write) => write.finalize).length, 0);
  await hub.completion("local", "thread", "turn", "最终结果");
  const count = writes.length;
  await hub.activity("local", "thread", "turn", "延迟到达的旧进展");
  await hub.refresh();
  assert.equal(writes.length, count);
  assert.equal(starts, 1);
  assert.equal(writes.at(-1)?.text, "最终结果");
  await hub.stop();
});

test("recovers the original card after a turn completes offline and suppresses repeated final events", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-follow-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writes: Array<{ messageId?: string; text: string; finalize?: boolean }> = [];
  let starts = 0;
  const sub: ThreadSubscription = {
    key: "account/chat", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
    client: {
      resumableTextStream: true,
      async sendText(input) { writes.push(input); return { messageId: "text" }; },
      async startTextStream(input) { starts++; writes.push(input); return { messageId: "card-original" }; },
      async updateTextStream(input) { writes.push(input); }
    }
  };
  let snapshot: CodexThreadSnapshot = {
    state: { threadId: "thread", persistence: "active", runtimeStatus: "active", activeFlags: [], activeTurnId: "turn" },
    turns: [
      { id: "old", status: "completed", messages: [{ id: "old-answer", role: "assistant", text: "OLD_HISTORY" }] },
      { id: "turn", status: "inProgress", messages: [{ id: "p", role: "assistant", kind: "progress", text: "检查测试结果" }] }
    ]
  };
  const options = { filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot() { return snapshot; } }) };
  const first = new ThreadEventHub(options);
  await first.refresh();
  assert.equal(starts, 1);
  assert.ok(writes.some((write) => write.text.includes("检查测试结果")));
  assert.ok(writes.every((write) => !write.text.includes("OLD_HISTORY")));
  await first.stop();
  snapshot = {
    state: { ...snapshot.state, runtimeStatus: "idle", activeTurnId: undefined },
    turns: [{ id: "turn", status: "completed", messages: [{ id: "answer", role: "assistant", text: "真实结论" }] }]
  };
  const restarted = new ThreadEventHub(options);
  await restarted.refresh();
  assert.equal(starts, 1, "restart must reuse the original persisted card");
  assert.deepEqual(writes.at(-1), { toUserId: "chat", messageId: "card-original", text: "真实结论", finalize: true });
  const count = writes.length;
  await restarted.refresh();
  await restarted.completion("local", "thread", "turn", "真实结论");
  assert.equal(writes.length, count);
  await restarted.stop();
});

test("isolates identical thread ids by host and closes a card when follow is disabled", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-host-follow-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputs: string[] = [];
  const sub: ThreadSubscription = {
    key: "remote-binding", hostId: "ssh:one", threadId: "same-id", recipientId: "chat", managed: false,
    client: {
      resumableTextStream: true,
      async sendText(input) { outputs.push(input.text); return { messageId: "plain" }; },
      async startTextStream(input) { outputs.push(input.text); return { messageId: "card" }; },
      async updateTextStream(input) { outputs.push(input.text); }
    }
  };
  let subscriptions = [sub];
  const hub = new ThreadEventHub({
    filePath: path.join(root, "follow.json"), subscriptions: () => subscriptions,
    backend: () => ({ async readThreadSnapshot() {
      return { state: { threadId: "same-id", persistence: "active", runtimeStatus: "active", activeFlags: [] }, turns: [] };
    } })
  });
  await hub.activity("local", "same-id", "t", "WRONG_HOST");
  assert.equal(outputs.length, 0);
  await hub.activity("ssh:one", "same-id", "t", "远程进展");
  assert.equal(outputs.length, 1);
  subscriptions = [];
  await hub.refresh();
  assert.match(outputs.at(-1)!, /已停止跟随/);
  const count = outputs.length;
  await hub.activity("ssh:one", "same-id", "t", "不再投递");
  assert.equal(outputs.length, count);
  await hub.stop();
});

test("retries the original terminal card after restart without resending its answer or error notice", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-terminal-retry-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let fail = true, starts = 0, finalized = 0;
  const notices: string[] = [];
  const sub: ThreadSubscription = {
    key: "binding", hostId: "local", threadId: "thread", recipientId: "chat", managed: false,
    client: {
      resumableTextStream: true,
      async startTextStream() { starts++; return { messageId: "original" }; },
      async sendText() { throw new Error("must not resend an answer as a one-shot card"); },
      async sendProgressText(input) { notices.push(input.text); return { messageId: "notice" }; },
      async updateTextStream(input) {
        if (input.finalize && fail) throw new Error("temporary failure");
        if (input.finalize) { assert.equal(input.messageId, "original"); finalized++; }
      }
    }
  };
  const options = { filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ async readThreadSnapshot(): Promise<CodexThreadSnapshot> {
      return {
        state: { threadId: "thread", persistence: "active", runtimeStatus: "idle", activeFlags: [] },
        turns: [{ id: "turn", status: "completed", messages: [{ id: "final", role: "assistant", text: "结果" }] }]
      };
    } })
  };
  const first = new ThreadEventHub(options);
  await first.activity("local", "thread", "turn", "正在运行");
  await first.completion("local", "thread", "turn", "结果");
  assert.equal(notices.length, 1);
  assert.match(notices[0], /最终答复未能更新原 AI Card/);
  assert.ok(!notices[0].includes("【进展】"));
  await first.stop();
  fail = false;
  const restarted = new ThreadEventHub(options);
  await restarted.refresh();
  await restarted.refresh();
  assert.equal(finalized, 1);
  assert.equal(starts, 1);
  assert.equal(notices.length, 1);
  await restarted.stop();
});

test("a thousand historical turns and newly visible older IDs stay silent across restart and forced sync", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-large-follow-history-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputs: Array<{ text: string; finalize?: boolean }> = [];
  const sub: ThreadSubscription = {
    key: "group", hostId: "local", threadId: "thread", recipientId: "group", managed: false,
    client: { resumableTextStream: true, async sendText(x) { outputs.push(x); return { messageId: "text" }; },
      async startTextStream(x) { outputs.push(x); return { messageId: "active-card" }; },
      async updateTextStream(x) { outputs.push(x); } }
  };
  const history = (index: number): CodexThreadSnapshot["turns"][number] => ({
    id: "history-" + index, status: "completed", startedAt: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    messages: [{ role: "assistant", id: "answer-" + index, text: "archived answer " + index }]
  });
  let snapshot: CodexThreadSnapshot = { state: { threadId: "thread", runtimeStatus: "idle", persistence: "active", activeFlags: [] },
    turns: Array.from({ length: 1000 }, (_, i) => history(i + 1)) };
  const make = () => new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
    backend: () => ({ readThreadSnapshot: async () => snapshot }) });
  let hub = make(); t.after(() => hub.stop());
  await hub.refresh(); await hub.synchronize(sub.key); await hub.stop();
  assert.equal(outputs.length, 0);
  hub = make();
  // The next window overlaps only one saved ID and reveals previously unseen older IDs.
  snapshot.turns = [...Array.from({ length: 1000 }, (_, i) => history(i - 999)), history(1000)];
  await hub.synchronize(sub.key); await hub.refresh();
  assert.equal(outputs.length, 0);
  snapshot = { state: { ...snapshot.state, runtimeStatus: "active", activeTurnId: "live" },
    turns: [history(1000), { id: "live", status: "inProgress", messages: [] }] };
  await hub.refresh();
  await hub.completion("local", "thread", "live", "唯一新结果");
  snapshot = { state: { threadId: "thread", runtimeStatus: "idle", persistence: "active", activeFlags: [] },
    turns: [history(0), { id: "live", status: "completed", messages: [{ role: "assistant", text: "唯一新结果", id: "answer" }] }] };
  await hub.stop(); hub = make();
  await hub.synchronize(sub.key); await hub.completion("local", "thread", "live", "唯一新结果");
  assert.deepEqual(outputs.filter(x => x.finalize).map(x => x.text), ["唯一新结果"]);
  assert.ok(outputs.every(x => !x.text.includes("archived answer")));
});

for (const order of ["rollout-first", "completion-first"] as const) {
  test(`an interrupted rollout and confirmed native completion finalize the original card once (${order})`, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-rollout-order-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const finals: string[] = [], starts: string[] = [];
    const sub: ThreadSubscription = { key: "group", hostId: "local", threadId: "thread", recipientId: "group", managed: false,
      client: { resumableTextStream: true, async sendText() { assert.fail("unexpected separate message"); },
        async startTextStream(x) { starts.push(x.text); return { messageId: "original" }; },
        async updateTextStream(x) { assert.equal(x.messageId, "original"); if (x.finalize) finals.push(x.text); } } };
    let snapshot: CodexThreadSnapshot = { state: { threadId: "thread", persistence: "active", runtimeStatus: "active",
      activeFlags: [], activeTurnId: "turn" }, turns: [{ id: "turn", status: "inProgress", messages: [] }] };
    const hub = new ThreadEventHub({ filePath: path.join(root, "follow.json"), subscriptions: () => [sub],
      backend: () => ({ readThreadSnapshot: async () => snapshot }) });
    t.after(() => hub.stop());
    await hub.refresh(); await hub.activity("local", "thread", "turn", "正在执行");
    snapshot = { state: { threadId: "thread", persistence: "active", runtimeStatus: "notLoaded", activeFlags: [] },
      turns: [{ id: "turn", status: "interrupted", messages: [{ role: "assistant", id: "stale", text: "旁路旧文本" }] }] };
    if (order === "rollout-first") {
      await hub.synchronize(sub.key); assert.deepEqual(finals, []);
      snapshot.state = { ...snapshot.state, runtimeStatus: "active", activeTurnId: "turn" };
      assert.equal((await hub.synchronize(sub.key)).status, "unconfirmed");
      assert.deepEqual(finals, []);
    }
    await hub.completion("local", "thread", "turn", "原生结果");
    await hub.synchronize(sub.key);
    await hub.completion("local", "thread", "turn", "原生结果");
    assert.equal(starts.length, 1); assert.deepEqual(finals, ["原生结果"]);
  });
}
