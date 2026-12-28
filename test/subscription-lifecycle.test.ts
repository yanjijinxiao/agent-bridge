import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { AppServerCodexRunner } from "../src/codex/app-server-runner.js";
import { CodexCommunicationError } from "../src/codex/communication-error.js";
// @ts-expect-error isolated app-server with a temporary home and localhost model
import { sharedNativeCore } from "./fixtures/shared-native-core.mjs";

const threadId = "restore-test", cwd = "/tmp/restore-test";
const input = { threadId, cwd, prompt: "one new message" };

// Drive production notifications, observation and execution. Only the wire and
// permission reader are fake. Native ownership can change without any event.
async function fixture(t: TestContext) {
  let cold = false, archived = false, capacity = false, reads = 0, unloadAt = 0, permissionReads = 0;
  const calls: string[] = [];
  const runner = new AppServerCodexRunner({ transport: { mode: "remote-daemon", command: "unused", args: [],
    readNativePermissions: async () => { permissionReads++; return { sandbox: "read-only", approvalPolicy: "on-request" }; } } });
  const rpc = runner as any;
  rpc.ensureConnected = async () => {};
  rpc.initialized = true;
  rpc.child = { exitCode: null };
  t.after(async () => { rpc.child = undefined; await runner.close(); });
  const notify = (method: string, target = threadId, status: unknown = { type: "notLoaded" }) =>
    rpc.handleMessage(JSON.stringify({ method, params: { threadId: target, status } }));
  rpc.request = async (method: string, params: any) => {
    calls.push(method);
    assert.equal(params.threadId, threadId);
    if (method === "thread/turns/list") return { data: [] };
    if (method === "thread/archive" || method === "thread/delete") return {};
    if (method === "thread/read" && ++reads === unloadAt) cold = true;
    if (method === "thread/resume") {
      assert.equal(params.excludeTurns, true);
      assert.ok(!("includeTurns" in params));
      if (cold) assert.equal(params.sandbox, "read-only");
      else assert.ok(!("sandbox" in params));
      cold = false;
    }
    if (method === "turn/start") {
      assert.equal(cold, false, "turn/start on an unloaded thread");
      if (capacity) assert.equal(params.turnTrigger, "capacity_retry_automatic");
      throw new CodexCommunicationError("submission", method, threadId);
    }
    if (!["thread/read", "thread/resume", "thread/unarchive"].includes(method)) throw Error("unexpected " + method);
    return { thread: { id: threadId, cwd, status: { type: cold ? "notLoaded" : capacity ? "systemError" : "idle" },
      path: "/tmp/" + (archived ? "archived_sessions" : "sessions") + "/" + threadId + ".jsonl" } };
  };
  const observer = {} as Parameters<typeof runner.observeThreadInteractions>[1];
  await runner.observeThreadInteractions(threadId, observer);
  assert.equal(runner.interactionSubscriptionReady(threadId), true);
  calls.length = reads = 0;
  return { runner, observer, calls, notify, permissions: () => permissionReads,
    unload: (at: number) => { unloadAt = at; }, archive: () => { archived = true; },
    capacityFailure: () => {
      capacity = true;
      rpc.readThreadSnapshot = async () => ({
        state: { threadId, cwd, persistence: "active", runtimeStatus: "systemError", activeFlags: [],
          lastTurnFailure: { turnId: "failed", code: "model-capacity" } },
        turns: [{ id: "failed", status: "failed" }]
      });
      rpc.listQueuedSubmissions = async () => ({ data: [] });
    } };
}

test("NATIVE-02.11: cached capacity recovery keeps its dedicated admission check", async t => {
  const f = await fixture(t);
  f.capacityFailure();
  await assert.rejects(f.runner.resumeAfterCapacity({ threadId, failedTurnId: "failed",
    clientUserMessageId: "capacity", assertCurrent() {}, onTurnStarted() {} }),
    e => e instanceof CodexCommunicationError && e.submission === "unconfirmed");
  assert.deepEqual(f.calls, ["thread/read", "turn/start"]);
});

for (const event of ["thread/archived", "thread/closed", "thread/deleted", "thread/unarchived", "thread/status/changed"])
  test("NATIVE-02.11: scoped invalidation and fresh observer after " + event, async t => {
    const f = await fixture(t);
    f.notify(event, "other");
    f.notify("thread/status/changed", threadId, { type: "idle" });
    assert.ok(f.runner.interactionSubscriptionReady(threadId));
    f.notify(event);
    assert.equal(f.runner.interactionSubscriptionReady(threadId), false);
    f.unload(1);
    await f.runner.observeThreadInteractions(threadId, f.observer);
    assert.equal(f.permissions(), 1);
    assert.ok(f.runner.interactionSubscriptionReady(threadId));
  });

for (const at of [0, 1, 2]) test("NATIVE-02.11: cached continuation, unload at read " + at, async t => {
  const f = await fixture(t);
  f.unload(at);
  await assert.rejects(f.runner.run(input), e => e instanceof CodexCommunicationError && e.submission === "unconfirmed");
  assert.equal(f.permissions(), at ? 1 : 0);
  assert.deepEqual(f.calls.filter(m => m === "thread/resume" || m === "turn/start"),
    at ? ["thread/resume", "turn/start"] : ["turn/start"]);
});

test("NATIVE-02.11: archive stays archived and no input is replayed", async t => {
  const f = await fixture(t);
  f.archive();
  await assert.rejects(f.runner.run(input), /已归档/);
  assert.equal(f.runner.interactionSubscriptionReady(threadId), false);
  assert.ok(!f.calls.some(m => m === "thread/resume" || m === "turn/start"));
});

test("NATIVE-02.11: close during final authorization stops before submission", async t => {
  const f = await fixture(t);
  const assertCurrent = Object.assign(() => {}, { beforeWrite: async () => {
    if (f.calls.filter(m => m === "thread/read").length === 2) f.notify("thread/closed");
  } });
  await assert.rejects(f.runner.run({ ...input, assertCurrent }),
    e => e instanceof CodexCommunicationError && e.submission === "not-submitted");
  assert.ok(!f.calls.includes("turn/start"));
});

for (const action of ["archiveThread", "unarchiveThread", "deleteThread"] as const)
  test("NATIVE-02.11: lifecycle acknowledgement without broadcast " + action, async t => {
    const f = await fixture(t);
    await f.runner[action](threadId);
    assert.equal(f.runner.interactionSubscriptionReady(threadId), false);
  });

test("NATIVE-02.11: binding revoked during permission restore stops before resume", async t => {
  const f = await fixture(t);
  f.unload(1);
  await assert.rejects(f.runner.run({ ...input, assertCurrent: () => {
    if (f.permissions()) throw Error("binding changed");
  } }), /binding changed/);
  assert.ok(!f.calls.includes("thread/resume") && !f.calls.includes("turn/start"));
});

for (const mode of ["daemon-proxy", "remote-daemon"])
test("NATIVE-02.11: real second client archives and restores a subscribed session " + mode, {
  skip: !process.env.CODEX_NATIVE_QUEUE_TEST_BIN, timeout: 45000
}, async t => {
  const core = await sharedNativeCore(t);
  const runner = core.runner({ transport: core.transport(mode) }), other = await core.rpc("desktop");
  const first = await runner.run({ cwd: core.root, prompt: "first" });
  const threadId = first.threadId;
  await runner.observeThreadInteractions(threadId, {});
  assert.ok(runner.interactionSubscriptionReady(threadId));
  await other.request("thread/archive", { threadId });
  await other.request("thread/unarchive", { threadId });
  const second = await runner.run({ threadId, cwd: core.root, prompt: "second" });
  assert.equal(second.threadId, threadId);
  assert.notEqual(first.turnId, second.turnId);
  assert.equal(core.calls.length, 2);
  assert.equal((await runner.readThreadSnapshot(threadId)).turns.length, 2);
});
