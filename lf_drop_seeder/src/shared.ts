export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface DropPublicMeta {
  slug: string;
  requiresPassword: boolean;
  expiresAt: string | null;
  createdAt: string;
  expired: boolean;
  seederOnline: boolean;
  /** Present only when requiresPassword === false */
  name?: string;
  size?: number;
  mimeType?: string;
}

export interface DropDownloadPayload {
  slug: string;
  name: string;
  size: number;
  mimeType: string;
  infoHash: string;
  magnetUri: string;
  /** Base64-encoded .torrent buffer so browser never waits on ut_metadata */
  torrentBase64: string;
  trackerUrl: string;
  iceServers: IceServerConfig[];
  expiresAt: string | null;
  createdAt: string;
  seederOnline: boolean;
  /** Optional signed HTTP fallback URL if seeder has fallback enabled */
  httpFallbackUrl?: string | null;
}

export interface AdminDropItem {
  slug: string;
  name: string;
  size: number;
  mimeType: string;
  infoHash: string;
  hasPassword: boolean;
  expiresAt: string | null;
  createdAt: string;
  downloadCount: number;
  shareUrl: string;
  expired: boolean;
}

export interface SeederStatus {
  online: boolean;
  seederId: string | null;
  lastHeartbeatAt: string | null;
  activeTorrents: number;
  totalBytesStored: number;
  freeBytesDisk: number | null;
  uploadBytesPerSec: number;
  peersConnected: number;
  publicUploadUrl: string | null;
}

export interface RegisterDropRequest {
  slug: string;
  name: string;
  size: number;
  mimeType: string;
  infoHash: string;
  magnetUri: string;
  torrentBase64: string;
  password?: string | null;
  expiresAt?: string | null;
}

export interface UpdateDropRequest {
  password?: string | null; // null removes password, undefined leaves unchanged
  expiresAt?: string | null; // null removes expiration, undefined leaves unchanged
}

export interface UploadTicketResponse {
  ticket: string;
  expiresAt: number;
  seederUploadUrl: string;
  chunkSizeBytes: number;
}

export const DEFAULT_CHUNK_SIZE_BYTES = 16 * 1024 * 1024; // 16 MiB — stays well under Cloudflare 100 MiB proxy limit

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}
