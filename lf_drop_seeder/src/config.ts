import path from "node:path";
import type { IceServerConfig } from "./shared.js";

export interface SeederConfig {
  port: number;
  host: string;
  dataDir: string;
  seederId: string;
  edgeUrl: string;
  trackerUrl: string;
  publicUploadUrl: string;
  allowedOrigins: string[];
  sharedSecret: string;
  iceServers: IceServerConfig[];
  enableHttpFallback: boolean;
  heartbeatIntervalMs: number;
  uploadMaxBytes: number;
}

function parseIceServers(): IceServerConfig[] {
  const rawStun =
    process.env.STUN_SERVERS ??
    "stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302";
  const servers: IceServerConfig[] = rawStun
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((urls) => ({ urls }));

  if (process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    servers.push({
      urls: process.env.TURN_URL.split(",").map((s) => s.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL
    });
  }
  return servers;
}

export function loadConfig(): SeederConfig {
  const edgeUrl = (process.env.EDGE_URL ?? "https://drop.lfnetwork.net").replace(/\/$/, "");
  const defaultTracker = edgeUrl
    .replace(/^http:/, "ws:")
    .replace(/^https:/, "wss:")
    .concat("/announce");

  const sharedSecret = process.env.SHARED_SECRET ?? "";
  if (sharedSecret.length < 8) {
    throw new Error("SHARED_SECRET env var is required (min 8 chars)");
  }

  const allowedRaw = process.env.ALLOWED_ORIGINS ?? edgeUrl;
  const allowedOrigins = allowedRaw
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);

  return {
    port: Number(process.env.PORT ?? 8790),
    host: process.env.HOST ?? "0.0.0.0",
    dataDir: path.resolve(process.env.DATA_DIR ?? "./data"),
    seederId: process.env.SEEDER_ID ?? "mvd-01-thinkcentre",
    edgeUrl,
    trackerUrl: process.env.TRACKER_URL ?? defaultTracker,
    publicUploadUrl: (
      process.env.PUBLIC_UPLOAD_URL ?? "https://drop-seed.lfnetwork.net"
    ).replace(/\/$/, ""),
    allowedOrigins,
    sharedSecret,
    iceServers: parseIceServers(),
    enableHttpFallback: process.env.ENABLE_HTTP_FALLBACK !== "false",
    heartbeatIntervalMs: Number(process.env.HEARTBEAT_INTERVAL_MS ?? 15_000),
    uploadMaxBytes: Number(process.env.UPLOAD_MAX_BYTES ?? 100 * 1024 * 1024 * 1024) // 100 GiB default
  };
}
