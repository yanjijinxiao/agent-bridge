import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

import { ensureDir } from "../state/json-store.js";

type LockRecord = {
  pid: number;
  startedAt: string;
  token?: string;
  bootId?: string;
  processStart?: string;
};

const bootIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export type ServiceProcessLock = {
  path: string;
  release: () => void;
};

export function acquireServiceProcessLock(stateRoot: string): ServiceProcessLock {
  ensureDir(stateRoot);
  const lockPath = path.join(stateRoot, "service.lock");
  // Probe before exclusive creation so other starters never have to wait for
  // ps/sysctl while an empty file is visible.
  const bootId = readBootId();
  const processStart = readProcessStart(process.pid);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const descriptor = fs.openSync(lockPath, "wx", 0o600);
      const token = randomUUID();
      const record: LockRecord = { pid: process.pid, startedAt: new Date().toISOString(), token, bootId, processStart };
      try { fs.writeFileSync(descriptor, `${JSON.stringify(record)}\n`, "utf8"); }
      finally { fs.closeSync(descriptor); }
      let released = false;
      return {
        path: lockPath,
        release() {
          if (released) return;
          released = true;
          const current = readLockRecord(lockPath);
          if (current?.pid === process.pid && current.token === token) {
            fs.rmSync(lockPath, { force: true });
          }
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      // Serialize stale-file removal. Without this second exclusive claim,
      // two starters can both read a dead PID; the slower one then deletes the
      // faster starter's NEW lock and both become writers of the same state.
      const recoveryPath = `${lockPath}.recovery`, recoveryToken = randomUUID();
      let recovery: number;
      try { recovery = fs.openSync(recoveryPath, "wx", 0o600); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new Error(`Gateway lock recovery is already claimed: ${recoveryPath}; check its owner before removing a stale recovery record`);
        throw error;
      }
      try {
        try { fs.writeFileSync(recovery, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), token: recoveryToken })); }
        finally { fs.closeSync(recovery); }
        const existing = readLockRecord(lockPath);
        if (!existing) throw new Error(`codex-im-gateway lock is unreadable: ${lockPath}`);
        if (lockOwnerIsRunning(existing, bootId))
          throw new Error(`codex-im-gateway is already running for ${stateRoot} (PID ${existing.pid})`);
        // A live owner can release while we probe it and another starter can
        // create a fresh file without needing the recovery guard.
        const current = readLockRecord(lockPath);
        if (!current || current.pid !== existing.pid || current.token !== existing.token || current.startedAt !== existing.startedAt)
          throw new Error(`Gateway lock changed during recovery: ${lockPath}`);
        fs.rmSync(lockPath, { force: true });
      } finally {
        if (readLockRecord(recoveryPath)?.token === recoveryToken) fs.rmSync(recoveryPath, { force: true });
      }
    }
  }
  throw new Error(`Unable to acquire codex-im-gateway lock: ${lockPath}`);
}

function readLockRecord(lockPath: string): LockRecord | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Partial<LockRecord>;
    return Number.isInteger(value.pid) && (value.pid ?? 0) > 0 && typeof value.startedAt === "string"
      && (value.bootId === undefined || (typeof value.bootId === "string" && bootIdPattern.test(value.bootId)))
      && (value.processStart === undefined || (typeof value.processStart === "string" && /^(0|[1-9]\d*)$/.test(value.processStart)))
      ? value as LockRecord
      : undefined;
  } catch {
    return undefined;
  }
}

function readSystemValue(executable: string, args: string[]): string | undefined {
  try {
    return execFileSync(executable, args, {
      encoding: "utf8", env: { LC_ALL: "C", TZ: "UTC0" },
      stdio: ["ignore", "pipe", "ignore"], timeout: 1000, maxBuffer: 4096
    }).trim();
  } catch {
    return undefined;
  }
}

function readBootId(): string | undefined {
  try {
    const id = process.platform === "linux"
      ? fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
      : process.platform === "darwin" ? readSystemValue("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"]) : undefined;
    const normalized = id?.toLowerCase();
    return normalized && bootIdPattern.test(normalized) ? normalized : undefined;
  } catch {
    return undefined;
  }
}

function readStartSeconds(pid: number): number | undefined {
  if (process.platform !== "darwin" && process.platform !== "linux") return undefined;
  const start = readSystemValue("/bin/ps", ["-p", String(pid), "-o", "lstart="]);
  if (!start) return undefined;
  const ms = Date.parse(`${start} GMT`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

function readProcessStart(pid: number): string | undefined {
  if (process.platform !== "linux") return readStartSeconds(pid)?.toString();
  try {
    // Field 22 is ticks since boot. Field 2 (comm) can contain spaces and ')'.
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = stat.lastIndexOf(")");
    const ticks = end < 0 ? undefined : stat.slice(end + 1).trim().split(/\s+/)[19];
    return ticks && /^\d+$/.test(ticks) ? ticks : undefined;
  } catch {
    return undefined;
  }
}

function lockOwnerIsRunning(owner: LockRecord, bootId: string | undefined): boolean {
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    // An inspection failure (e.g. EPERM) is not evidence of a stale lock.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
  if (bootId && owner.bootId && bootId !== owner.bootId) return false;
  if (owner.processStart !== undefined) {
    const observed = readProcessStart(owner.pid);
    return observed === undefined || observed === owner.processStart;
  }
  // Legacy locks only record the time of acquisition. A live process must
  // predate its lock. Allow for ps rounding and reject ambiguous timestamps.
  const acquired = Date.parse(owner.startedAt);
  if (!Number.isFinite(acquired) || new Date(acquired).toISOString() !== owner.startedAt) return true;
  const started = readStartSeconds(owner.pid);
  return started === undefined || started * 1000 <= acquired + 1000;
}
