import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import WebSocket from "ws";
import { once } from "node:events";
import { ThreadEventHub, type ThreadSubscription } from "../src/server/thread-event-hub.js";
import { followSyncFailure } from "../src/bridge/session-follow.js";
import { PeerError, type PeerConnection } from "../src/peer/rpc.js";
import { peerFixture, token } from "./peer-fixture.js";
import { SnapshotCache, SnapshotParts, encodeSnapshot, isSnapshotCall, MAX_SNAPSHOT_BYTES, SNAPSHOT_CHUNK_BYTES } from "../src/peer/snapshot-transfer.js";
import { runtimeIdentity } from "../src/runtime/versions.js";
import { GatewayPeerClient, GatewayPeerServer } from "../src/peer/transport.js";

const method = "execution.call";
const params = { method: "readThreadSnapshot", args: ["t"], grant: { principal: "one" } };
const turn = (id: string, text: string) => ({ id, status: "completed" as const, messages: [{ id: "msg-" + id, role: "assistant" as const, text }] });
const old = turn("old", "甲😀".repeat(170000));
const current = turn("new", "回答".repeat(3000));
const sample = { state: { threadId: "t" }, turns: [old, current] };

test("snapshot deltas are lossless, content based, isolated by grant and host, and safe for overlapping polls", () => {
  const cache = new SnapshotCache();
  assert.deepEqual(cache.begin(method, params).decode(sample), sample);
  const prior = cache.begin(method, params);
  assert.equal(prior.known.length, 2);
  assert.equal(cache.begin(method, { ...params, grant: { principal: "two" } }).known.length, 0);
  assert.equal(cache.begin("h0123.execution.call", params).known.length, 0);
  const changed = { ...sample, turns: [old, { ...current, status: "inProgress", messages: [{ role: "assistant", text: "更新" }] }] };
  const delta = encodeSnapshot(changed, prior.known) as typeof sample;
  assert.equal(typeof delta.turns[0], "string");
  assert.deepEqual(delta.turns[1], changed.turns[1]);
  cache.begin(method, params).decode({ ...sample, turns: [] });
  assert.deepEqual(prior.decode(delta), changed);
  assert.throws(() => prior.decode({ state: {}, turns: ["unknown"] }), /reference/);
  assert.throws(() => prior.decode({ state: {}, turns: [prior.known[0], prior.known[0]] }), /reference/);
  assert.equal(isSnapshotCall("h" + "1".repeat(32) + "." + method, params), true);
  assert.equal(isSnapshotCall(method, { ...params, method: "run" }), false);
});

test("snapshot bytes validate boundaries, identity of lengths and offsets, and incomplete UTF-8 chunks", () => {
  const bytes = Buffer.from("界".repeat(Math.ceil(SNAPSHOT_CHUNK_BYTES / 3)) + "😀");
  const first = { offset: 0, total: bytes.length, data: bytes.subarray(0,SNAPSHOT_CHUNK_BYTES).toString("base64") };
  const last = { offset: SNAPSHOT_CHUNK_BYTES, total: bytes.length, data: bytes.subarray(SNAPSHOT_CHUNK_BYTES).toString("base64") };
  const parts = new SnapshotParts(bytes.length);
  assert.throws(() => parts.append(last));
  assert.throws(() => parts.append({ ...first, total: bytes.length - 1 }));
  assert.throws(() => parts.append({ ...first, data: "!".repeat(first.data.length) }));
  assert.equal(parts.append(first), false);
  assert.throws(() => parts.append(first));
  assert.equal(parts.append(last), true);
  assert.deepEqual(parts.buffer, bytes);
  assert.throws(() => new SnapshotParts(MAX_SNAPSHOT_BYTES + 1));
});

test("production facade reads a large remote snapshot, changed head and fresh snapshots after reconnect with no writes", async t => {
  const host = "remote-ssh-discovered:fixture";
  const f = await peerFixture(t, { device: true, managedHost: "local", nativeHost: host });
  let answer = current;
  f.backend.readThreadSnapshot = async () => ({ state: f.thread, turns: [old, answer] });
  const read = () => f.as(() => f.facade.readThreadSnapshot(f.thread.threadId, host));
  assert.deepEqual((await read()).turns, [old, current]);
  answer = turn("new", "已完成：跨帧。".repeat(160000));
  assert.deepEqual((await read()).turns, [old, answer]);
  assert.deepEqual((await read()).turns, [old, answer]);
  await f.reconnect();
  assert.deepEqual((await read()).turns, [old, answer]);
  assert.equal(f.runs.length, 0);
});

for (const older of ["gateway", "connector"] as const) test("mixed peer versions keep the legacy contract with older " + older, async t => {
  const gateway = runtimeIdentity("gateway"), connector = runtimeIdentity("connector");
  (older === "gateway" ? gateway : connector).contracts.peer.minor = 1;
  let accepted!: import("../src/peer/rpc.js").PeerConnection;
  const ready = Promise.withResolvers<void>();
  const server = await GatewayPeerServer.listen({ host: "127.0.0.1", port: 0, credentials: { laptop: token }, runtime: gateway,
    accept: (_, conn) => { accepted = conn; } });
  let result: unknown = sample;
  const client = new GatewayPeerClient({ nodeId: "laptop", token, url: server.url, runtime: connector, connected: conn => {
    conn.handle(method, () => result); ready.resolve();
  } });
  t.after(async () => { client.close(); await server.close(); });
  client.start(); await ready.promise;
  await assert.rejects(accepted.request(method, params), /1 MiB/);
  result = { state: {}, turns: [current] };
  assert.deepEqual(await accepted.request(method, params), result);
});

test("follow resumes at the prior turn and publishes the missing answer once across oversized connector reads", async t => {
  const host = "remote-ssh-discovered:fixture";
  const f = await peerFixture(t, { device: true, managedHost: "local", nativeHost: host });
  const baseline = turn("baseline", "已送达");
  let turns = [baseline];
  f.backend.readThreadSnapshot = async () => ({ state: f.thread, turns });
  const texts: string[] = [];
  const sub: ThreadSubscription = {
    key: "group", hostId: host, threadId: f.thread.threadId, recipientId: "group", managed: false,
    client: { async sendText(input) { texts.push(input.text); return { messageId: "receipt" }; } }
  };
  const hub = new ThreadEventHub({ filePath: path.join(f.root, "follow.json"), subscriptions: () => [sub], backend: () => ({ readThreadSnapshot: (id, host) => f.as(() => f.facade.readThreadSnapshot(id, host)) }) });
  t.after(() => hub.stop());
  await hub.refresh();
  // Add an oversized older turn before the existing follow boundary.
  turns = [old, baseline, turn("missing", "Scheduler 和 quota 的新回答")];
  await hub.refresh();
  await hub.refresh();
  assert.equal(hub.status("group").resultDelivery?.lastDeliveredTurnId, "missing");
  assert.deepEqual(texts, ["Scheduler 和 quota 的新回答"]);
  assert.equal(f.runs.length, 0);
});

test("a disconnect after a partial snapshot rejects that read and never dispatches a partial result", async t => {
  let gateway!: PeerConnection;
  const server = await GatewayPeerServer.listen({ host: "127.0.0.1", port: 0, credentials: { laptop: token },
    accept: (_, connection) => { gateway = connection; } });
  const ws = new WebSocket(server.url, { headers: { "x-gateway-peer-id": "laptop", authorization: "Bearer " + token } });
  t.after(async () => { ws.terminate(); await server.close(); });
  await once(ws, "open");
  const handshake = once(ws, "message");
  ws.send(JSON.stringify({ version: 1, type: "request", id: crypto.randomUUID(), method: "protocol.negotiate", params: runtimeIdentity("connector") }));
  await handshake;
  const request = once(ws, "message");
  const pending = assert.rejects(gateway.request(method, params), /disconnected/);
  const [body] = await request;
  const id = JSON.parse(body.toString()).id;
  ws.send(JSON.stringify({ version: 1, type: "snapshotChunk", id, offset: 0, total: SNAPSHOT_CHUNK_BYTES + 1,
    data: Buffer.alloc(SNAPSHOT_CHUNK_BYTES).toString("base64") }), () => ws.close());
  await pending;
  assert.equal(followSyncFailure(new PeerError("size", "provider text")).code, "size");
});
