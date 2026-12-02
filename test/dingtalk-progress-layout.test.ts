import assert from "node:assert/strict";
import test from "node:test";
import { Lexer } from "marked";
import { DingTalkHttpsAICardClient, DingTalkSdkAICardClient } from "../src/channels/dingtalk.js";
import { createChannelClient, TEXT_CAPABILITIES } from "../src/channels/client.js";
import { ChannelTurnPresentation } from "../src/channels/turn-presentation.js";
import { withIDEEntry } from "../src/ide/completion.js";
import type { ChannelStreamCheckpoint } from "../src/channels/progress.js";

const first = "https://203.0.113.1/workspace/project", second = "https://203.0.113.2/workspace/project";

for (const mode of ["https", "sdk"] as const) for (const legacy of [false, true]) test(`DEL-09.3: ${mode}${legacy ? "" : " with session context"} repeated task projection keeps one control region, retained summary and bounded whitespace through restart/wait/final`, async t => {
  const calls: Array<{ kind: string; body: any }> = [];
  // A component-state model verifies region selection/ownership, not native
  // rendering. Only a real DingTalk client can verify its cursor and widgets.
  const values: Record<string, string> = {};
  const record = (kind: string, body: any) => {
    calls.push({ kind, body });
    if (body.cardData) Object.assign(values, body.cardData.cardParamMap);
    if (kind === "stream") values[body.key] = body.content;
  };
  const transport = mode === "https" ? new DingTalkHttpsAICardClient(async (url, init) => {
    const kind = String(url).endsWith("/streaming") ? "stream" : String(url).endsWith("/deliver") ? "deliver" : init?.method === "POST" ? "create" : "state";
    record(kind, JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ success: true, result: kind === "create" ? "instance" : kind === "deliver" ? [{ success: true }] : true }), { status: 200 });
  }, [0], async () => {}) : new DingTalkSdkAICardClient({
    async createCardWithOptions(body) { record("create", body); return { statusCode: 200, body: { success: true, result: "instance" } }; },
    async deliverCardWithOptions(body) { record("deliver", body); return { statusCode: 200, body: { success: true, result: [{ success: true }] } }; },
    async updateCardWithOptions(body) { record("state", body); return { statusCode: 200, body: { success: true, result: true } }; },
    async streamingUpdateWithOptions(body) { record("stream", body); return { statusCode: 200, body: { success: true, result: true } }; }
  } as never, [0], async () => {});
  const base = { accessToken: "fixture", contentKey: "msgContent", error: false };
  let url: string | undefined = first;
  const client = createChannelClient("dingtalk", { ...TEXT_CAPABILITIES, progress: "available", turnStatusHeader: "available",
    progressFooter: "available", resumableProgress: true }, {
    async sendText() { throw Error("no replacement notification"); },
    async startTextStream(input) {
      await transport.create({ ...base, ...input, outTrackId: input.streamId!, cardTemplateId: "template", robotCode: "fixture", target: { type: "group", conversationId: "room" } });
      await transport.update({ ...base, ...input, outTrackId: input.streamId!, finalize: false });
      return { messageId: input.streamId! };
    },
    async updateTextStream(input) { await transport.update({ ...base, ...input, outTrackId: input.messageId, finalize: input.finalize ?? false }); }
  });
  const make = (restore?: ChannelStreamCheckpoint) => new ChannelTurnPresentation(client, "room", { restore, headingContext: restore ? "另一会话 · 另一机器" : "绑定会话 测试 · Mac mini", save() {},
    decorateProgress: text => withIDEEntry(text, url, { atEnd: true }) });
  let stream = make(); t.after(() => stream.suspend());
  const view = () => JSON.parse(values.sys_full_json_obj).order.map((key: string) => values[key]).join("\n\n");
  const running = (expected?: string, hasHeader = true) => {
    if (hasHeader) assert.match(values.staticMsgContent, /绑定会话 测试 · Mac mini/);
    else assert.doesNotMatch(values.staticMsgContent, /Mac mini|另一机器/);
    assert.deepEqual(JSON.parse(values.sys_full_json_obj).order, ["staticMsgContent", "msgContent"]);
    assert.doesNotMatch(values.staticMsgContent, /当前进展|公开摘要|任务仍在执行/);
    assert.deepEqual(Lexer.lex(values.staticMsgContent).map(token => token.type), ["paragraph"], "rewrites never replace native block widgets");
    assert.doesNotMatch(values.staticMsgContent, /(?:<br>\s*){2,}|\n/, "active snapshots have no empty display rows");
    assert.match(values.staticMsgContent, /正在检查选项定义/);
    assert.ok(calls.filter(call => call.kind === "stream").every(call => Buffer.byteLength(call.body.content) <= 1024));
    assert.doesNotMatch(values.staticMsgContent, /\/stop|打开项目 Web IDE|203\.0\.113/);
    assert.deepEqual(Lexer.lex(values.msgContent).filter(token => token.type === "code").map(token => ({ lang: token.lang, text: token.text })), [{ lang: "text", text: "/stop" }]);
    assert.equal(view().split("/stop").length - 1, 1);
    assert.equal(view().split("[打开项目 Web IDE]").length - 1, expected ? 1 : 0);
    if (expected) assert.ok(values.msgContent.includes(`(${expected})\n\n`), "IDE link ends before the native task cursor row");
    assert.equal(Lexer.lex(values.msgContent).at(-1)?.raw.trim(), "任务仍在执行");
  };
  await stream.progress("正在检查选项定义"); running(first);
  assert.equal(values.flowStatus, "2", "new card has a known displayed prefix");
  for (let i = 0; i < 30; i++) {
    await stream.answer(`分段答案 ${i}\n\n\n\n\n\n\n\n\n\n末行`); await stream.flush(); running(first);
    assert.ok(!/\n{3,}|(?:<br>\s*){3,}/.test(view()), "wire projection has a bounded blank-line run");
    assert.equal((view().match(/```text/g) ?? []).length, 1);
  }
  assert.equal(values.flowStatus, "3", "replacing earlier preview rows uses full snapshots on the same active card");
  // Reproduce the reported public-summary layout through the real projection
  // and both transports, not just a manually assembled Markdown string.
  await stream.progress("🤔 **Locating work item ID**\n\n**Setting up isolated worktree**");
  await stream.progress("🔎 正在执行命令：git status"); await stream.flush(); running(first);
  assert.match(values.staticMsgContent, /Locating work item ID/);
  assert.match(values.staticMsgContent, /Setting up isolated worktree/);
  assert.match(values.staticMsgContent, /正在执行Git 操作/);
  await stream.progress("🤔 正在核对三类 property 规则"); await stream.flush();
  assert.match(values.staticMsgContent, /💭.*核对三类/);
  const id = stream.checkpoint().messageId;
  const states = calls.filter(call => call.kind === "state").length;
  // The screenshot's failing transition: partial table + unclosed inline code,
  // followed by a stop copy box and changing project link.
  for (const preview of ["新增 **SnapshotTableOptionsConfig**。\n\n| Option | 值 |\n|---|---|\n| `expiration",
    "新增 **SnapshotTableOptionsConfig**。\n\n| Option | 值 |\n|---|---|\n| `expiration_timestamp` | Timestamp |\n\n```java\nclass Config {"]) {
    await stream.answer(preview); await stream.flush(); running(first);
    assert.match(values.staticMsgContent, /核对三类 property 规则/);
    assert.doesNotMatch(values.staticMsgContent, /正在组织最终回复/);
    assert.equal(Lexer.lex(values.staticMsgContent).filter(token => ["code", "table"].includes(token.type)).length, 0);
    assert.match(values.staticMsgContent, /Option.*expiration/);
    assert.match(values.staticMsgContent, /\*\*SnapshotTableOptionsConfig\*\*/);
    assert.doesNotMatch(values.staticMsgContent, /表格将在最终答复中完整显示/);
  }
  assert.equal(calls.filter(call => call.kind === "state").length, states + 2, "changed previews publish one complete static snapshot each");
  const beforeHeartbeat = calls.filter(call => call.kind === "state").length;
  await stream.setActivity("running"); await stream.flush();
  assert.equal(calls.filter(call => call.kind === "state").length, beforeHeartbeat, "unchanged snapshots are not rewritten by heartbeat/status frames");
  for (const activity of ["waiting-input", "waiting-approval", "unconfirmed"] as const) {
    await stream.setActivity(activity); await stream.flush();
    assert.equal(values.flowStatus, "3"); assert.deepEqual(JSON.parse(values.sys_full_json_obj).order, ["staticMsgContent"]);
    assert.deepEqual(Lexer.lex(values.staticMsgContent).filter(token => token.type === "code").map(token => ({ lang: token.lang, text: token.text })), activity === "unconfirmed" ? [] : [{ lang: "text", text: "/stop" }]);
    assert.equal(view().split("/stop").length - 1, activity === "unconfirmed" ? 0 : 1);
    assert.equal(calls.at(-1)!.kind, "state", "waiting never finalizes the task stream");
  }
  await stream.setActivity("running"); await stream.flush(); running(first);
  url = second; await stream.synchronize(); running(second); assert.ok(!view().includes(first));
  const { statusHeader: _legacyHeader, ...saved } = stream.checkpoint(); await stream.suspend();
  stream = make({ ...saved, statusHeader: legacy ? undefined : true, headingContext: legacy ? undefined : saved.headingContext, resultPageBytes: 6000, resultPresentation: "card" });
  url = undefined; await stream.synchronize(); running(undefined, !legacy);
  assert.equal(values.flowStatus, "3", "restoring an active card replaces its unknown visible history");
  assert.equal(stream.checkpoint().messageId, id); assert.equal(calls.filter(call => call.kind === "create").length, 1);
  assert.doesNotMatch(JSON.stringify(stream.checkpoint()), /203\.0\.113|progressLayout/);
  const final = withIDEEntry("| Option | 值 |\n|---|---|\n| `expiration_timestamp` | Timestamp |\n\n```java\nclass Config {}\n```", second);
  await stream.finalize(final);
  assert.equal(values.flowStatus, "3");
  if (!legacy) assert.match(view(), /已完成\*\* · 绑定会话 测试 · Mac mini/);
  assert.match(view(), /expiration_timestamp/);
  assert.equal(Lexer.lex(view()).filter(token => token.type === "code")[0].text, "class Config {}");
  assert.equal(view().split("[打开项目 Web IDE]").length - 1, 1); assert.doesNotMatch(view(), /\/stop/);
  assert.equal(calls.filter(call => call.kind === "stream").at(-1)!.body.content, "回复已整理。");
  assert.ok(calls.filter(call => call.kind === "stream").every(call => !call.body.content.includes("正在检查选项定义")), "phase body never enters the streaming widget");
  assert.equal(calls.filter(call => call.kind === "deliver").length, 1);
});
