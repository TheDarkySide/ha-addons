import type { SeederConfig } from "./config.js";
import type { SeederManager } from "./seeder.js";

interface EdgeHeartbeatResponse {
  ok: boolean;
  pendingDeletes?: Array<{ slug: string; infoHash: string }>;
  activeSlugs?: Array<{ slug: string; expiresAt: string | null }>;
}

export class EdgeSyncLoop {
  private timer: NodeJS.Timeout | null = null;
  private ackDeletedSlugs: string[] = [];

  constructor(
    private readonly config: SeederConfig,
    private readonly seeder: SeederManager
  ) {}

  start(): void {
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.heartbeatIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    try {
      const telemetry = await this.seeder.getTelemetry();
      const ackToSend = this.ackDeletedSlugs.splice(0, this.ackDeletedSlugs.length);

      const res = await fetch(`${this.config.edgeUrl}/api/seeder/heartbeat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Seeder-Secret": this.config.sharedSecret
        },
        body: JSON.stringify({
          seederId: this.config.seederId,
          ...telemetry,
          publicUploadUrl: this.config.publicUploadUrl,
          ackDeletedSlugs: ackToSend
        })
      });

      if (!res.ok) {
        // Put acks back on transient failure
        this.ackDeletedSlugs.push(...ackToSend);
        console.warn(`[edge-sync] Heartbeat failed (${res.status})`);
        return;
      }

      const data = (await res.json()) as EdgeHeartbeatResponse;

      if (Array.isArray(data.pendingDeletes)) {
        for (const item of data.pendingDeletes) {
          await this.seeder.removeDrop(item.slug);
          this.ackDeletedSlugs.push(item.slug);
        }
      }

      if (Array.isArray(data.activeSlugs)) {
        for (const item of data.activeSlugs) {
          await this.seeder.updateExpiration(item.slug, item.expiresAt);
        }
      }
    } catch (err) {
      console.warn(
        "[edge-sync] Heartbeat error:",
        err instanceof Error ? err.message : String(err)
      );
    }
  }
}
