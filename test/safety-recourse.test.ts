import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { SafetyRecourse, safeDiagnostic } from "../src/codex/safety-recourse.js";
import { AppServerCodexRunner } from "../src/codex/app-server-runner.js";
import { canRecoverSystemError, CodexTurnExecutionError, type CodexThreadSnapshot } from "../src/codex/backend.js";
import { codexFailureCode } from "../src/codex/turn-failure.js";
import { codexRecoverySummary } from "../src/codex/turn-recovery.js";
import { SystemErrorRecoveryCoordinator } from "../src/server/system-error-recovery.js";
import { SafetyTickets, safetyDiagnostic } from "../src/bridge/safety-diagnostics.js";
import { BridgeService } from "../src/bridge/service.js";
import { requiredCommandRole } from "../src/bridge/access.js";
import { userFacingMessageHandlingError } from "../src/bridge/errors.js";
import { RuntimeStateStore } from "../src/state/runtime-state.js";
import { resolveStatePaths } from "../src/state/paths.js";
import { defaultConfig } from "../src/state/config.js";
import { createChannelClient, TEXT_CAPABILITIES } from "../src/channels/client.js";
import { peerFixture } from "./peer-fixture.js";

const scope = { hostId: "local", threadId: "original", turnId: "blocked" };
const diagnostic = { domain: "cyber", topic: "risky_cybersecurity_activities", source: "file_content" } as const;
const failure = { codexErrorInfo: "cyberPolicy", message: "PRIVATE upstream", additionalDetails: "PRIVATE details" };
function event() {
  return { safety_recourse: { schema_version: 1, ...diagnostic,
    source_message: { kind: "file_tool_result", role: "tool", id: "PRIVATE-id" },
    suggestions: ["查看概览","检查配置","查看帮助"].map((label,i) => ({ label, prompt_text: "PRIVATE suggested overview " + i })) } };
}
function snapshot(): CodexThreadSnapshot {
  return { state: { threadId: "original", persistence: "active", runtimeStatus: "systemError",
    activeFlags: [], cwd: "/tmp", lastTurnFailure: { turnId: "blocked", code: "safety-blocked" } },
    turns: [{ id: "blocked", status: "failed", messages: [] }] };
}
function temporary(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-recourse-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test("only confirmed, scoped native v1 metadata becomes a public explanation", () => {
  const r = new SafetyRecourse(), s = snapshot();
  r.observe("original","blocked",{safety_block:{schema_version:1,domain:"cyber",status:"loading"}});
  r.observe("original","blocked",event());
  r.decorate(s); assert.equal(s.safetyOptions, undefined);
  assert.equal(r.finish("original","wrong",failure), undefined);
  assert.deepEqual(r.finish("original","blocked",failure), diagnostic);
  r.decorate(s);
  assert.deepEqual(s.state.lastTurnFailure?.safety, diagnostic);
  assert.equal(s.safetyOptions?.length, 3);
  assert.doesNotMatch(JSON.stringify(s), /PRIVATE/);
  const other = snapshot(); other.state.threadId = "wrong"; r.decorate(other);
  assert.equal(other.safetyOptions, undefined);
  const description = userFacingMessageHandlingError(new CodexTurnExecutionError("failed", "PRIVATE", "safety-blocked", diagnostic));
  assert.match(description, /文件内容.*网络安全风险/); assert.doesNotMatch(description, /PRIVATE|会话已恢复/);
  r.started("original","later"); const again = snapshot(); r.decorate(again); assert.equal(again.safetyOptions, undefined);
  assert.equal(codexFailureCode({codex_error_info:"BioPolicy"}), "safety-blocked");
  assert.doesNotMatch(codexRecoverySummary({ ...scope, code:"safety-blocked",willRetry:true }), /正在自动重试|已恢复/);
});
test("bad schemas, mismatched role, unknown topics, foreign domains and non-terminal errors have no privilege", () => {
  for (const edit of [(v:any)=>v.schema_version++, (v:any)=>v.source_message.role="assistant", (v:any)=>v.domain="bio",
    (v:any)=>v.additionalDetails="PRIVATE", (v:any)=>v.suggestions.pop(), (v:any)=>v.topic="unknown",
    (v:any)=>v.suggestions[0].prompt_text=v.suggestions[1].prompt_text]) {
    const r = new SafetyRecourse(), e = event(); edit(e.safety_recourse);
    r.observe("original","blocked",e); assert.equal(r.finish("original","blocked",failure), undefined);
  }
  for (const error of [undefined, {codexErrorInfo:"bioPolicy"}, {codexErrorInfo:"rateLimitExceeded"}]) {
    const r = new SafetyRecourse(); r.observe("original","blocked",event());
    assert.equal(r.finish("original","blocked",error), undefined);
  }
  assert.equal(safeDiagnostic({...diagnostic,raw:"PRIVATE"}), undefined);
});
test("filtered options, expiry, disconnection and one-time consumption fail closed", () => {
  let now = 1;
  const r = new SafetyRecourse(() => now), s = snapshot(), e = event();
  e.safety_recourse.suggestions[0].label = "[bad](url)";
  e.safety_recourse.suggestions[1].prompt_text = "/stop";
  r.observe("original","blocked",e); r.finish("original","blocked",failure); r.decorate(s);
  assert.equal(s.safetyOptions!.length, 1);
  const fork = {...scope, choiceId:s.safetyOptions![0].id};
  assert.throws(()=>r.consume({...fork,threadId:"wrong"}));
  const chosen = r.consume(fork); assert.throws(()=>r.consume(fork));
  r.attach("new",chosen,"previous");
  assert.throws(()=>r.take("new",chosen.id,"wrong"));
  assert.equal(r.take("new",chosen.id,"previous"), "PRIVATE suggested overview 2");
  assert.throws(()=>r.take("new",chosen.id,"previous"));
  r.clear(); r.observe("original","blocked",event()); r.finish("original","blocked",failure);
  const fresh = snapshot(); r.decorate(fresh); now += 900001;
  assert.throws(()=>r.consume({...scope,choiceId:fresh.safetyOptions![0].id}));
  const stale = snapshot(); r.decorate(stale); assert.equal(stale.safetyOptions, undefined);
  assert.deepEqual(stale.state.lastTurnFailure?.safety, diagnostic);
  r.clear(); assert.equal(r.finish("original","blocked",failure), undefined);
});
test("IM tickets bind actor, chat, project binding generation, host and turn, and consume all siblings", () => {
  const tickets = new SafetyTickets(), owner = { ...scope, sender:"group",actor:"me",session:"s" };
  const list = [{id:randomUUID(),label:"查看帮助"},{id:randomUUID(),label:"查看概览"}];
  const keys = tickets.issue(owner,list,()=>{}).map(x=>x.value.split(" ")[2]);
  assert.equal(requiredCommandRole("session","safety"),"controller");
  for(const field of Object.keys(owner))
    assert.equal(tickets.redeem({...owner,[field]:"wrong"},keys[0],list),undefined);
  assert.equal(tickets.redeem(owner,keys[0],[]) ,undefined);
  assert.equal(tickets.redeem(owner,keys[0],list)?.choiceId,list[0].id);
  assert.equal(tickets.redeem(owner,keys[1],list),undefined);
  const stale = tickets.issue(owner,list,()=>{throw Error("changed");})[0].value.split(" ")[2];
  assert.throws(()=>tickets.redeem(owner,stale,list),/changed/);
});
test("durable public scope survives restart without storing provider text or recovery capabilities", t => {
  const file = path.join(temporary(t),"control.json");
  assert.equal(safetyDiagnostic(file,scope,{...diagnostic,secret:"PRIVATE"}),undefined);
  safetyDiagnostic(file,scope,diagnostic);
  assert.deepEqual(safetyDiagnostic(file,scope),diagnostic);
  assert.equal(safetyDiagnostic(file,{...scope,hostId:"other"}),undefined);
  assert.doesNotMatch(fs.readFileSync(path.join(path.dirname(file),"safety-diagnostics.json"),"utf8"), /PRIVATE|prompt|suggest|choice/);
});
test("safety failures never cause native reload, even on direct preflight or restart reconciliation", async t => {
  const s = snapshot(), filePath = path.join(temporary(t), "journal.json");
  assert.equal(canRecoverSystemError(s,"blocked"),false);
  let writes = 0;
  fs.writeFileSync(filePath,JSON.stringify({[JSON.stringify(["local","original","blocked"])]:
    {...scope,phase:"recovering",attempts:1,updatedAt:1,nextAt:1,message:"legacy"}}));
  const coordinator = new SystemErrorRecoveryCoordinator({ filePath, lease:()=>()=>{}, notice:async()=>{writes++;},
    backend:()=>({readThreadSnapshot:async()=>s, recoverSystemError:async()=>{writes++;}} as never) });
  t.after(()=>coordinator.stop());
  coordinator.offer(s,"local");
  s.state.runtimeStatus="idle";
  assert.equal(await coordinator.request(scope),undefined);
  assert.equal(coordinator.status(scope)?.phase,"cancelled");
  assert.equal(writes,0);
});

test("an idle failed tail retires the matching legacy recovered ledger row across restart without touching other turns", async t => {
  const s = snapshot(), filePath = path.join(temporary(t), "journal.json");
  s.state.runtimeStatus = "idle";
  const others = [{ ...scope, turnId: "earlier" }, { ...scope, hostId: "elsewhere" }];
  fs.writeFileSync(filePath, JSON.stringify(Object.fromEntries([scope, ...others].map(owner => [
    JSON.stringify([owner.hostId, owner.threadId, owner.turnId]),
    { ...owner, phase: "recovered", attempts: 1, updatedAt: 1, nextAt: 1, message: "legacy",
      archiveConfirmed: false, restoreActive: false }
  ]))));
  let calls = 0;
  const init = () => new SystemErrorRecoveryCoordinator({ filePath, lease: () => { calls++; return undefined; },
    notice: async () => { calls++; }, backend: () => { calls++; throw Error("unexpected native write"); } });
  const first = init();
  first.offer(s, scope.hostId);
  await first.stop();
  const second = init();
  t.after(() => second.stop());
  assert.equal(second.status(scope)?.phase, "cancelled");
  for (const other of others) assert.equal(second.status(other)?.phase, "recovered");
  assert.equal(calls, 0);
});

function nativeFixture() {
  const runner = new AppServerCodexRunner() as any, calls: any[] = [];
  const notify = (method:string, params:any) => runner.handleNotification(method,params,JSON.stringify(params));
  const previous = {id:"previous",status:"completed"};
  const original = [{id:"blocked",status:"failed",error:failure}, previous];
  const child = [{...previous}];
  const state = (threadId:string)=>({threadId,persistence:"active",runtimeStatus:threadId==="original"?"systemError":"idle",activeFlags:[],cwd:"/tmp"});
  runner.ensureConnected = async()=>{};
  runner.inspectThread = async(id:string)=>state(id);
  runner.getGoal = async()=>undefined;
  runner.listQueuedSubmissions = async()=>({data:[]});
  runner.request = async(method:string, params:any)=>{
    calls.push({method,params});
    if (method==="thread/turns/list") return {data:params.threadId==="original"?original:child};
    if (method==="thread/fork") return {thread:{id:"child",forkedFromId:"original"}};
    if (method==="thread/read") return {thread:{id:params.threadId,cwd:"/tmp",status:{type:"idle"}}};
    if (method==="turn/start") {
      notify("turn/started",{threadId:"child",turn:{id:"new"}});
      notify("turn/completed",{threadId:"child",turn:{id:"new",status:"completed",items:[]}});
      return {turn:{id:"new"}};
    }
    if (method==="thread/unsubscribe") return {};
    throw Error(method);
  };
  const meta = {threadId:"original", turnId:"blocked",metadata:event()};
  notify("turn/moderationMetadata",meta);
  notify("turn/started",{threadId:"original",turn:{id:"blocked"}});
  notify("turn/moderationMetadata",{...meta,turnId:"wrong"});
  notify("turn/moderationMetadata",meta);
  notify("turn/completed",{threadId:"original",turn:original[0]});
  const s = snapshot(); runner.decorateSafety(s);
  const choiceId = s.safetyOptions![0].id;
  const create = {cwd:"/tmp",sourceThreadId:"original",assertCurrent(){},safetyFork:{threadId:"original",turnId:"blocked",choiceId}};
  return {runner,calls,original,child,create,choiceId,s};
}

test("native fork excludes the blocked turn and starts only the selected official text exactly once", async()=>{
  const {runner,calls,create,choiceId}=nativeFixture();
  assert.deepEqual(runner.threadStates.get("original").lastTurnFailure.safety,diagnostic);
  const fork = await runner.createThread(create);
  assert.equal(fork.threadId,"child");
  assert.deepEqual(calls.find(x=>x.method==="thread/fork").params,
    {threadId:"original",beforeTurnId:"blocked",ephemeral:false,excludeTurns:true});
  const run = {threadId:"child",cwd:"/tmp",prompt:"untrusted placeholder",safetyChoiceId:choiceId,assertCurrent(){}};
  await runner.run(run);
  const start = calls.find(x=>x.method==="turn/start").params;
  assert.equal(start.turnTrigger,"safety_recourse_follow_up");
  assert.deepEqual(start.input,[{type:"text",text:"PRIVATE suggested overview 0",text_elements:[]}]);
  await assert.rejects(runner.run(run)); await assert.rejects(runner.createThread(create));
  assert.equal(calls.filter(x=>x.method==="turn/start").length,1);
  assert.equal(calls.filter(x=>x.method==="thread/fork").length,1);
});
for (const which of ["queue","goal","moved","cutoff","guard","changed-after-fork"]) test("reject "+which+" without submitting a safety continuation", async()=>{
  const {runner,calls,create,original,child}=nativeFixture();
  if (which==="queue") runner.listQueuedSubmissions=async()=>({data:[],nextCursor:"more"});
  if (which==="goal") runner.getGoal=async()=>({status:"active"});
  if (which==="moved") original[0].id="later";
  if (which==="cutoff") child[0].id="blocked";
  if (which==="guard") create.assertCurrent=()=>{throw Error("changed");};
  if (which==="changed-after-fork") {
    const request=runner.request;
    runner.request=async(method:string,p:any)=>{if(method==="thread/fork") original[0].id="later"; return request(method,p);};
  }
  await assert.rejects(runner.createThread(create));
  assert.equal(calls.filter(x=>x.method==="turn/start").length,0);
  assert.equal(calls.filter(x=>x.method==="thread/fork").length,["cutoff","changed-after-fork"].includes(which)?1:0);
});

test("DingTalk query is inert. Only selecting an issued command changes the binding and runs the official follow-up", async t=>{
  const root=temporary(t), store=new RuntimeStateStore(resolveStatePaths(path.join(root,"state")));
  const session=store.createSession("actor","/tmp","Task",undefined,"session",undefined,{standalone:true,hostId:"local"});
  store.setSessionThread(session.id,"original");
  const {runner,s,calls}=nativeFixture(), replies:string[]=[];
  runner.readThreadSnapshot=async()=>s;
  const service=new BridgeService({config:{...defaultConfig(root),allowedSenderIds:["actor"],streamReplies:false},stateStore:store,
    channel:createChannelClient("dingtalk",TEXT_CAPABILITIES,{async sendText(input){replies.push(input.text);return {messageId:randomUUID()};}}),
    runner});
  const send=(text:string)=>service.handleMessage({id:randomUUID(),senderId:"actor",text,raw:{}});
  await send("/session safety");
  assert.equal(store.getBoundSession("actor")?.threadId,"original");
  assert.equal(calls.length,0);
  const choice=replies.join("\n").match(/\/session safety [0-9a-f-]{36}/)?.[0];
  assert.ok(choice,replies.join("\n"));
  assert.doesNotMatch(replies.join("\n"),/PRIVATE/);
  await send("/session safety arbitrary"); assert.equal(calls.length,0);
  await send(choice);
  assert.equal(store.getBoundSession("actor")?.threadId,"child");
  assert.equal(calls.filter(x=>x.method==="turn/start").length,1);
  assert.ok(store.listSessions().some(x=>x.threadId==="original"));
});

test("device fork carries its exact origin once, and rejects a different origin or a standalone path", async t => {
  const f = await peerFixture(t, { device:true }); await f.bind();
  const safetyFork = { threadId:f.thread.threadId, turnId:"blocked", choiceId:randomUUID() };
  const create = f.backend.createThread!.bind(f.backend);
  let writes = 0;
  f.backend.createThread = async input => {
    assert.deepEqual(input.safetyFork, safetyFork); assert.equal(input.sourceThreadId,f.thread.threadId);
    writes++;
    return create(input);
  };
  const request = { cwd:fs.realpathSync(f.root), safetyFork, sourceThreadId:f.thread.threadId, clientUserMessageId:"create-safe", assertCurrent(){} };
  const send = (input:typeof request) => f.as(()=>f.facade.createThread!(input,f.ticket.hostId));
  await assert.rejects(send({...request,sourceThreadId:"wrong"}));
  await assert.rejects(send(Object.assign({...request},{standalone:true})));
  const result = await send(request);
  assert.notEqual(result.threadId, f.thread.threadId);
  assert.equal((await send(request)).threadId,result.threadId);
  assert.equal(writes,1);
});

for (const device of [true,false]) test("Connector scopes transient options and failure diagnostics, device="+device, async t=>{
  const f=await peerFixture(t,{device}); await f.bind();
  const source=snapshot(), choiceId=randomUUID();
  source.state.threadId=f.thread.threadId;
  source.safetyOptions=[{id:choiceId,label:"查看建议"}];
  f.backend.readThreadSnapshot=async()=>source;
  const read=await f.as(()=>f.facade.readThreadSnapshot(f.thread.threadId,f.ticket.hostId));
  assert.equal(read.safetyOptions?.[0].id,device?choiceId:undefined);
  const request={...f.input(), safetyChoiceId:choiceId};
  if (!device) { await assert.rejects(f.as(()=>f.facade.run(request))); assert.equal(f.runs.length,0); return; }
  f.run=async input=>{
    assert.equal(input.safetyChoiceId,choiceId);
    await input.onTurnStarted?.({threadId:f.thread.threadId,turnId:"blocked"});
    throw new CodexTurnExecutionError("failed","PRIVATE","safety-blocked",diagnostic);
  };
  await assert.rejects(f.as(()=>f.facade.run(request)), error=>error instanceof CodexTurnExecutionError
    && error.safety?.source==="file_content" && !error.message.includes("PRIVATE"));
});
