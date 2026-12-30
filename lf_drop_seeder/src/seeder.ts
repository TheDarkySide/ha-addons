import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import wrtcPolyfill from "node-datachannel/polyfill";
import WebTorrent from "webtorrent";
import type { SeederConfig } from "./config.js";

// Inject WebRTC polyfill for WebTorrent v3 in Node.js
(globalThis as unknown as { WRTC?: unknown }).WRTC = wrtcPolyfill;

export interface LocalDropRecord {
  slug: string;
  name: string;
  size: number;
  mimeType: string;
  filePath: string;
  torrentPath: string;
  infoHash: string;
  magnetUri: string;
  expiresAt: string | null;
  createdAt: string;
}

interface PersistedState {
  drops: Record<string, LocalDropRecord>;
}

interface WebTorrentLike {
  infoHash: string;
  magnetURI: string;
  torrentFile: Uint8Array;
  numPeers: number;
  uploadSpeed: number;
  length: number;
  destroy(opts?: { destroyStore?: boolean }, cb?: () => void): void;
}

export class SeederManager {
  private readonly client: InstanceType<typeof WebTorrent>;
  private readonly statePath: string;
  private readonly filesDir: string;
  private readonly torrentsDir: string;
  private readonly uploadsDir: string;
  private state: PersistedState = { drops: {} };
  private readonly activeTorrents = new Map<string, WebTorrentLike>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(private readonly config: SeederConfig) {
    this.statePath = path.join(config.dataDir, "state.json");
    this.filesDir = path.join(config.dataDir, "files");
    this.torrentsDir = path.join(config.dataDir, "torrents");
    this.uploadsDir = path.join(config.dataDir, "uploads");

    this.client = new WebTorrent({
      dht: false, // private tracker only — never leak infoHash to public DHT
      lsd: false,
      webSeeds: false,
      tracker: {
        announce: [config.trackerUrl],
        wrtc: wrtcPolyfill,
        rtcConfig: {
          iceServers: config.iceServers
        }
      } as unknown as Record<string, unknown>
    });

    this.client.on("error", (err) => {
      console.error("[seeder] WebTorrent client error:", err);
    });
  }

  getUploadsDir(): string {
    return this.uploadsDir;
  }

  getFilesDir(): string {
    return this.filesDir;
  }

  async init(): Promise<void> {
    await fsp.mkdir(this.filesDir, { recursive: true });
    await fsp.mkdir(this.torrentsDir, { recursive: true });
    await fsp.mkdir(this.uploadsDir, { recursive: true });

    await this.loadState();
    await this.restoreAllDrops();
    await this.purgeExpired();

    this.cleanupTimer = setInterval(() => {
      void this.purgeExpired().catch((err) => {
        console.error("[seeder] purgeExpired error:", err);
      });
    }, 60_000);
    this.cleanupTimer.unref();
  }

  async seedNewFile(params: {
    slug: string;
    name: string;
    size: number;
    mimeType: string;
    filePath: string;
    expiresAt: string | null;
  }): Promise<{ record: LocalDropRecord; torrentBase64: string }> {
    // If replacing an existing slug, clean up old torrent first
    if (this.activeTorrents.has(params.slug)) {
      await this.stopTorrent(params.slug);
    }

    const torrent = await new Promise<WebTorrentLike>((resolve, reject) => {
      const t = this.client.seed(
        params.filePath,
        {
          name: params.name,
          announceList: [[this.config.trackerUrl]],
          private: true,
          createdBy: `lf-drop/${this.config.seederId}`
        },
        (seeded) => {
          resolve(seeded as unknown as WebTorrentLike);
        }
      );
      t.once("error", reject);
    });

    const torrentBuf = Buffer.from(torrent.torrentFile);
    const torrentPath = path.join(this.torrentsDir, `${params.slug}.torrent`);
    await fsp.writeFile(torrentPath, torrentBuf);

    const record: LocalDropRecord = {
      slug: params.slug,
      name: params.name,
      size: params.size,
      mimeType: params.mimeType,
      filePath: params.filePath,
      torrentPath,
      infoHash: torrent.infoHash,
      magnetUri: torrent.magnetURI,
      expiresAt: params.expiresAt,
      createdAt: new Date().toISOString()
    };

    this.activeTorrents.set(params.slug, torrent);
    this.state.drops[params.slug] = record;
    await this.saveState();

    console.log(
      `[seeder] Seeding "${record.name}" (slug=${record.slug}, infoHash=${record.infoHash}, size=${record.size})`
    );

    return {
      record,
      torrentBase64: torrentBuf.toString("base64")
    };
  }

  getDrop(slug: string): LocalDropRecord | null {
    return this.state.drops[slug] ?? null;
  }

  async updateExpiration(slug: string, expiresAt: string | null): Promise<void> {
    const rec = this.state.drops[slug];
    if (!rec) return;
    if (rec.expiresAt !== expiresAt) {
      rec.expiresAt = expiresAt;
      await this.saveState();
    }
  }

  async removeDrop(slug: string): Promise<boolean> {
    const rec = this.state.drops[slug];
    await this.stopTorrent(slug);

    if (rec) {
      const slugDir = path.join(this.filesDir, slug);
      await fsp.rm(slugDir, { recursive: true, force: true }).catch(() => undefined);
      await fsp.rm(rec.torrentPath, { force: true }).catch(() => undefined);
      delete this.state.drops[slug];
      await this.saveState();
      console.log(`[seeder] Removed drop slug=${slug} (${rec.name})`);
      return true;
    }

    // Even if not in state, clean any leftover files
    await fsp.rm(path.join(this.filesDir, slug), { recursive: true, force: true }).catch(() => undefined);
    await fsp.rm(path.join(this.torrentsDir, `${slug}.torrent`), { force: true }).catch(() => undefined);
    return false;
  }

  async purgeExpired(): Promise<string[]> {
    const now = Date.now();
    const expiredSlugs: string[] = [];
    for (const rec of Object.values(this.state.drops)) {
      if (rec.expiresAt && Date.parse(rec.expiresAt) <= now) {
        expiredSlugs.push(rec.slug);
      }
    }
    for (const slug of expiredSlugs) {
      await this.removeDrop(slug);
    }

    // Also prune stale incomplete upload staging dirs older than 2 hours
    try {
      const entries = await fsp.readdir(this.uploadsDir);
      for (const entry of entries) {
        const full = path.join(this.uploadsDir, entry);
        const st = await fsp.stat(full).catch(() => null);
        if (st && now - st.mtimeMs > 2 * 60 * 60 * 1000) {
          await fsp.rm(full, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    } catch {
      // ignore
    }

    return expiredSlugs;
  }

  async getTelemetry(): Promise<{
    activeTorrents: number;
    totalBytesStored: number;
    freeBytesDisk: number | null;
    uploadBytesPerSec: number;
    peersConnected: number;
  }> {
    let totalBytesStored = 0;
    for (const rec of Object.values(this.state.drops)) {
      totalBytesStored += rec.size;
    }

    let peersConnected = 0;
    for (const t of this.activeTorrents.values()) {
      peersConnected += t.numPeers;
    }

    let freeBytesDisk: number | null = null;
    try {
      const statfs = await fsp.statfs(this.config.dataDir);
      freeBytesDisk = statfs.bavail * statfs.bsize;
    } catch {
      freeBytesDisk = null;
    }

    return {
      activeTorrents: this.activeTorrents.size,
      totalBytesStored,
      freeBytesDisk,
      uploadBytesPerSec: Math.round(this.client.uploadSpeed || 0),
      peersConnected
    };
  }

  async destroy(): Promise<void> {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    await new Promise<void>((resolve) => {
      this.client.destroy(() => resolve());
    });
  }

  private async stopTorrent(slug: string): Promise<void> {
    const existing = this.activeTorrents.get(slug);
    if (!existing) return;
    this.activeTorrents.delete(slug);
    await new Promise<void>((resolve) => {
      existing.destroy({ destroyStore: false }, () => resolve());
    });
  }

  private async restoreAllDrops(): Promise<void> {
    const records = Object.values(this.state.drops);
    if (records.length === 0) return;

    console.log(`[seeder] Restoring ${records.length} persisted drop(s)...`);
    for (const rec of records) {
      if (rec.expiresAt && Date.parse(rec.expiresAt) <= Date.now()) {
        await this.removeDrop(rec.slug);
        continue;
      }
      if (!fs.existsSync(rec.filePath)) {
        console.warn(`[seeder] Missing payload file for slug=${rec.slug}, pruning.`);
        delete this.state.drops[rec.slug];
        continue;
      }
      try {
        const torrent = await new Promise<WebTorrentLike>((resolve, reject) => {
          const t = this.client.seed(
            rec.filePath,
            {
              name: rec.name,
              announceList: [[this.config.trackerUrl]],
              private: true,
              createdBy: `lf-drop/${this.config.seederId}`
            },
            (seeded) => resolve(seeded as unknown as WebTorrentLike)
          );
          t.once("error", reject);
        });
        this.activeTorrents.set(rec.slug, torrent);
        console.log(`[seeder] Resumed seed slug=${rec.slug} infoHash=${torrent.infoHash}`);
      } catch (err) {
        console.error(`[seeder] Failed to restore slug=${rec.slug}:`, err);
      }
    }
    await this.saveState();
  }

  private async loadState(): Promise<void> {
    try {
      const raw = await fsp.readFile(this.statePath, "utf8");
      const parsed = JSON.parse(raw) as PersistedState;
      if (parsed && typeof parsed.drops === "object") {
        this.state = parsed;
      }
    } catch {
      this.state = { drops: {} };
    }
  }

  private async saveState(): Promise<void> {
    const tmp = `${this.statePath}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.state, null, 2), "utf8");
    await fsp.rename(tmp, this.statePath);
  }
}
