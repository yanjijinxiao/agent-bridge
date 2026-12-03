import type { NativePermissionSource } from "./native-permission-source.js";

/** Process transport carrying app-server JSONL messages over stdin/stdout. */
export type AppServerTransport = {
  readonly command: string;
  readonly args: readonly string[];
  readonly label?: string;
  readonly mode?: "stdio" | "daemon-proxy" | "remote-daemon";
  readonly prepare?: () => Promise<void>;
  /** A socket-only Connector can see the daemon without sharing its rollout
   * directory. Undefined delegates this read to the same daemon's native RPC. */
  readonly readNativePermissions?: (input: Parameters<NativePermissionSource>[0]) => Promise<Record<string, unknown> | undefined>;
};
