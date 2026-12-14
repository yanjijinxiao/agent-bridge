import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { acquireServiceProcessLock } from "../src/server/process-lock.js";

const supportsProcessIdentity = process.platform === "darwin" || process.platform === "linux";

test("recovers a legacy lock when the live PID started after the lock", { skip: !supportsProcessIdentity }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-legacy-pid-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "service.lock");
  const old = { pid: process.pid, startedAt: "2020-01-01T00:00:00.000Z", token: "old" };
  fs.writeFileSync(file, JSON.stringify(old));

  const lock = acquireServiceProcessLock(root);
  assert.notEqual(JSON.parse(fs.readFileSync(file, "utf8")).token, old.token);
  lock.release();
});

test("protects live and unverifiable legacy locks", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-live-pid-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "service.lock");
  for (const startedAt of [new Date().toISOString(), "invalid", "0"]) {
    const record = JSON.stringify({ pid: process.pid, startedAt });
    fs.writeFileSync(file, record);
    assert.throws(() => acquireServiceProcessLock(root), /already running/);
    assert.equal(fs.readFileSync(file, "utf8"), record);
  }
  const old = { pid: process.pid, startedAt: "2020-01-01T00:00:00.000Z" };
  for (const broken of ["{", JSON.stringify({ ...old, bootId: "unknown" }), JSON.stringify({ ...old, processStart: "-1" })]) {
    fs.writeFileSync(file, broken);
    assert.throws(() => acquireServiceProcessLock(root), /unreadable/);
    assert.equal(fs.readFileSync(file, "utf8"), broken);
  }
});

test("distinguishes an earlier boot and a reused PID from a live owner", { skip: !supportsProcessIdentity }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-boot-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = acquireServiceProcessLock(root);
  const owner = JSON.parse(fs.readFileSync(first.path, "utf8"));
  assert.match(owner.bootId, /^[0-9a-f-]{36}$/);
  assert.match(owner.processStart, /^\d+$/);
  first.release();

  // Isolate each identity check. An arbitrary change in wall time alone must
  // not be enough to evict the same process from its state directory.
  const live = { ...owner, startedAt: "2020-01-01T00:00:00.000Z" };
  fs.writeFileSync(first.path, JSON.stringify(live));
  assert.throws(() => acquireServiceProcessLock(root), /already running/);
  for (const stale of [
    { ...owner, bootId: "ab88ac87-7749-4025-9466-1c8732d100e7" },
    { ...owner, processStart: String(Number(owner.processStart) - 1) }
  ]) {
    fs.writeFileSync(first.path, JSON.stringify(stale));
    const replacement = acquireServiceProcessLock(root);
    assert.notEqual(JSON.parse(fs.readFileSync(first.path, "utf8")).token, owner.token);
    replacement.release();
  }
});

test("keeps a replacement installed while probing the stale owner", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-lock-changed-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "service.lock");
  const owner = { pid: 424242, startedAt: new Date().toISOString(), token: "old" };
  const replacement = JSON.stringify({ ...owner, token: "new" });
  fs.writeFileSync(file, JSON.stringify(owner));
  t.mock.method(process, "kill", (pid: number, signal: number) => {
    assert.equal(pid, owner.pid);
    assert.equal(signal, 0);
    fs.writeFileSync(file, replacement);
    throw Object.assign(new Error("gone"), { code: "ESRCH" });
  });
  assert.throws(() => acquireServiceProcessLock(root), /changed during recovery/);
  assert.equal(fs.readFileSync(file, "utf8"), replacement);
  assert.equal(fs.existsSync(`${file}.recovery`), false);
});

test("Linux start ticks survive parentheses in comm and an unreadable proc record cannot evict the owner", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-linux-pid-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const read = fs.readFileSync;
  let stat = `${process.pid} (node ) worker) S ${"0 ".repeat(18)}987654 123`;
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    t.mock.method(fs, "readFileSync", (file: string, options: BufferEncoding) => {
      if (file === "/proc/sys/kernel/random/boot_id") return "ab88ac87-7749-4025-9466-1c8732d100e7\n";
      if (file === `/proc/${process.pid}/stat`) {
        if (!stat) throw new Error("denied");
        return stat;
      }
      return read(file, options);
    });
    const lock = acquireServiceProcessLock(root);
    const owner = JSON.parse(read(lock.path, "utf8"));
    assert.equal(owner.processStart, "987654");
    fs.writeFileSync(lock.path, JSON.stringify({ ...owner, startedAt: "2020-01-01T00:00:00.000Z" }));
    for (stat of ["truncated", ""]) assert.throws(() => acquireServiceProcessLock(root), /already running/);
    stat = `${process.pid} (node) S ${"0 ".repeat(18)}987655 123`;
    const replacement = acquireServiceProcessLock(root);
    lock.release();
    assert.equal(JSON.parse(read(lock.path, "utf8")).processStart, "987655");
    replacement.release();
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

test("allows only one service process per state directory", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-weixin-lock-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = acquireServiceProcessLock(root);
  t.after(() => first.release());

  assert.throws(() => acquireServiceProcessLock(root), /already running/);
  first.release();

  const second = acquireServiceProcessLock(root);
  second.release();
});

test("replaces a stale service process lock", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-weixin-stale-lock-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "service.lock"), JSON.stringify({
    pid: 2_147_483_647,
    startedAt: "2026-01-01T00:00:00.000Z"
  }));

  const lock = acquireServiceProcessLock(root);
  lock.release();
});

test("preserves a lock when process inspection is denied", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-weixin-eperm-lock-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lockPath = path.join(root, "service.lock");
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: 424_242,
    startedAt: "2026-01-01T00:00:00.000Z"
  }));
  const originalKill = process.kill;
  process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
    if (pid === 424_242 && signal === 0) {
      const error = new Error("operation not permitted") as NodeJS.ErrnoException;
      error.code = "EPERM";
      throw error;
    }
    return originalKill(pid, signal);
  }) as typeof process.kill;

  try {
    assert.throws(() => acquireServiceProcessLock(root), /already running/);
    assert.equal(JSON.parse(fs.readFileSync(lockPath, "utf8")).pid, 424_242);
  } finally {
    process.kill = originalKill;
  }
});

test("two starters recovering the same stale lock cannot both become state writers", async t => {
  const {fork} = await import("node:child_process");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-lock-race-"));
  const child = fork(new URL("./fixtures/process-lock-contender.mjs", import.meta.url), [root], {execArgv: ["--import", "tsx"], silent: true});
  t.after(() => { child.kill(); fs.rmSync(root, {recursive: true, force: true}); });
  fs.writeFileSync(path.join(root, "service.lock"), JSON.stringify({pid: 2147483647, startedAt: new Date().toISOString()}));
  const result = new Promise<{acquired: boolean}>(resolve => child.once("message", message => resolve(message as {acquired: boolean})));
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(path.join(root, "paused")) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(path.join(root, "paused")));
  assert.throws(() => acquireServiceProcessLock(root), /recovery is already claimed/);
  fs.writeFileSync(path.join(root, "proceed"), "yes");
  assert.equal((await result).acquired, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "service.lock"), "utf8")).pid, child.pid);
  child.send("release"); await new Promise(resolve => child.once("exit", resolve));
});

test("an old handle cannot release a replacement lock with the same PID", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-lock-token-"));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const first = acquireServiceProcessLock(root), file = path.join(root, "service.lock");
  fs.rmSync(file); const replacement = acquireServiceProcessLock(root);
  first.release(); assert.equal(fs.existsSync(file), true);
  replacement.release(); assert.equal(fs.existsSync(file), false);
});
