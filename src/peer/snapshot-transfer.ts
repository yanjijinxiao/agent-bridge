import { createHash } from "node:crypto";

export const SNAPSHOT_CHUNK_BYTES = 256 * 1024;
export const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const CACHE_BYTES = 16 * 1024 * 1024;
const MAX_REFERENCES = 32;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function isSnapshotCall(method: string, params: unknown): boolean {
  return /^(?:h[0-9a-f]{32}\.)?execution\.call$/.test(method)
    && record(params) && params.method === "readThreadSnapshot";
}

function snapshot(value: unknown): Record<string, unknown> & { turns: unknown[] } {
  if (!record(value) || !record(value.state) || !Array.isArray(value.turns)) throw Error("Invalid peer snapshot");
  return value as Record<string, unknown> & { turns: unknown[] };
}

/** References describe the serialized public, grant-scoped projection. A turn
 * which changes while running gets a different digest even if its ID is stable. */
export function encodeSnapshot(value: unknown, known: readonly string[]): unknown {
  if (!known.length) return value;
  const source = snapshot(value);
  const refs = new Set(known);
  return { ...source, turns: source.turns.map(turn => {
    const hash = digest(JSON.stringify(turn));
    return refs.delete(hash) ? hash : turn;
  }) };
}

type CachedTurns = { bytes: number; turns: Map<string, string> };
export class SnapshotCache {
  private readonly scopes = new Map<string, CachedTurns>();
  private bytes = 0;

  /** Include the complete authorized request and host namespace. A reconnect
   * creates a fresh cache. Capturing the base also isolates overlapping reads. */
  begin(method: string, params: unknown) {
    const key = digest(JSON.stringify([method, params]));
    const base = this.scopes.get(key)?.turns;
    return {
      known: base ? [...base.keys()] : [],
      decode: (value: unknown) => {
        const source = snapshot(value);
        const next: CachedTurns = { bytes: 0, turns: new Map() };
        const used = new Set<string>();
        const turns = source.turns.map(item => {
          let turn = item;
          let serialized: string;
          if (typeof item === "string") {
            const text = base?.get(item);
            if (text === undefined || used.has(item)) throw Error("Unknown or duplicate peer snapshot reference");
            used.add(item);
            serialized = text;
            turn = JSON.parse(text);
          } else {
            if (!record(item)) throw Error("Invalid peer snapshot turn");
            serialized = JSON.stringify(item);
          }
          const bytes = Buffer.byteLength(serialized);
          if (bytes >= 4096 && next.bytes + bytes <= CACHE_BYTES && next.turns.size < MAX_REFERENCES) {
            const hash = typeof item === "string" ? item : digest(serialized);
            if (!next.turns.has(hash)) { next.turns.set(hash, serialized); next.bytes += bytes; }
          }
          return turn;
        });
        this.drop(key);
        if (next.bytes) {
          while (this.bytes + next.bytes > CACHE_BYTES || this.scopes.size >= 64) this.drop(this.scopes.keys().next().value!);
          this.scopes.set(key, next);
          this.bytes += next.bytes;
        }
        return { ...source, turns };
      }
    };
  }
  private drop(key: string): void {
    this.bytes -= this.scopes.get(key)?.bytes ?? 0;
    this.scopes.delete(key);
  }
}

/** One transfer is one already-authorized snapshot from one request. No chunk
 * is delivered to the follower until all UTF-8 bytes of that snapshot arrive. */
export class SnapshotParts {
  readonly buffer: Buffer;
  private offset = 0;
  constructor(readonly total: number) {
    if (!Number.isSafeInteger(total) || total < 1 || total > MAX_SNAPSHOT_BYTES) throw Error("Invalid snapshot size");
    this.buffer = Buffer.alloc(total);
  }
  append(part: { offset: number; total: number; data: string }): boolean {
    const count = Math.min(SNAPSHOT_CHUNK_BYTES, this.total - this.offset);
    if (part.total !== this.total || part.offset !== this.offset || count <= 0
      || part.data.length !== Math.ceil(count / 3) * 4) throw Error("Invalid snapshot chunk");
    const decoded = Buffer.from(part.data, "base64");
    if (decoded.length !== count || decoded.toString("base64") !== part.data) throw Error("Invalid snapshot bytes");
    decoded.copy(this.buffer, this.offset);
    this.offset += count;
    return this.offset === this.total;
  }
}
