import assert from "node:assert/strict";
import test from "node:test";
import { CodexAppServerGateway } from "../src/codex/app-server-gateway.js";
import { CodexTurnExecutionError } from "../src/codex/backend.js";
// @ts-expect-error local model and isolated Codex home owned by the JS fixture
import { sharedNativeCore, message } from "./fixtures/shared-native-core.mjs";

for (const [project, firstBlocked] of [[false,false],[true,false],[true,true]]) test("isolated native moderation notification, failed tail, verified fork and safe follow-up, project="+project+", firstBlocked="+firstBlocked, {
  skip: !process.env.CODEX_NATIVE_QUEUE_TEST_BIN, timeout: 40000
}, async t => {
  const metadata = { safety_recourse: { schema_version: 1, domain: "cyber", source: "user_request",
    topic: "risky_cybersecurity_activities", source_message: { id: "synthetic", kind: "ordinary_message", role: "user" },
    suggestions: ["Overview", "Advice", "Examples"].map(label => ({ label, prompt_text: "Explain backups. " + label })) } };
  const rejectedCall = firstBlocked ? 1 : 2;
  const core = await sharedNativeCore(t, (_: unknown, n: number) =>
    n === rejectedCall ? { type: "fixture_policy_rejection", metadata } : message("ok " + n, n));
  const server = new CodexAppServerGateway({ appServerBackend: core.runner() });
  const cwd = core.root, assertCurrent = () => {};
  const projectId = project ? (await (await core.rpc("project")).request("project/create",
    { name: "Test project", roots: [{path:cwd}], idempotencyKey:"test-project" })).project.id : undefined;
  const source = await server.createThread(projectId ? { cwd, projectId } : { cwd, projectBinding: "none" });
  const threadId = source.threadId;
  const first = firstBlocked ? undefined : await server.run({ threadId, cwd, prompt: "Show the time", assertCurrent });
  await assert.rejects(server.run({ threadId, cwd, prompt: "placeholder unique second", assertCurrent }), e => {
    assert.ok(e instanceof CodexTurnExecutionError);
    assert.equal(e.failureCode, "safety-blocked");
    assert.equal(e.safety?.domain, "cyber");
    return true;
  });
  const before = await server.readThreadSnapshot(threadId);
  assert.equal(before.state.lastTurnFailure?.code, "safety-blocked");
  assert.equal(before.safetyOptions?.length, 3);
  assert.equal(core.calls.length, rejectedCall);
  const choiceId = before.safetyOptions![0].id;
  const fork = await server.createThread({ cwd, projectId: before.state.projectId, assertCurrent, sourceThreadId: threadId,
    safetyFork: { threadId, turnId: before.state.lastTurnFailure!.turnId, choiceId } });
  assert.notEqual(fork.threadId, threadId);
  assert.equal(fork.projectId,source.projectId);
  assert.equal(Boolean(fork.projectId),project);
  assert.equal((await server.readThreadSnapshot(fork.threadId)).turns.at(-1)?.id, first?.turnId);
  const result = await server.run({ cwd, threadId: fork.threadId, prompt: "unused placeholder", safetyChoiceId: choiceId, assertCurrent });
  assert.equal(result.text, "ok " + (rejectedCall + 1));
  assert.equal(core.calls.length, rejectedCall + 1);
  assert.match(JSON.stringify(core.calls[rejectedCall].input), /Explain backups\. Overview/);
  assert.doesNotMatch(JSON.stringify(core.calls[rejectedCall].input), /placeholder unique second|unused placeholder/);
  assert.deepEqual((await server.readThreadSnapshot(threadId)).turns, before.turns);
});
