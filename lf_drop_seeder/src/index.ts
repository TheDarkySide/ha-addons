import { loadConfig } from "./config.js";
import { EdgeSyncLoop } from "./edge-sync.js";
import { SeederManager } from "./seeder.js";
import { createSeederServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const seeder = new SeederManager(config);
  await seeder.init();

  const server = createSeederServer(config, seeder);
  const syncLoop = new EdgeSyncLoop(config, seeder);

  await new Promise<void>((resolve) => {
    server.listen(config.port, config.host, () => {
      console.log(
        `[lf-drop-seeder] Listening on http://${config.host}:${config.port} (id=${config.seederId}, tracker=${config.trackerUrl})`
      );
      resolve();
    });
  });

  syncLoop.start();

  const shutdown = async (signal: string) => {
    console.log(`[lf-drop-seeder] Shutting down (${signal})...`);
    syncLoop.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await seeder.destroy();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[lf-drop-seeder] Fatal startup error:", err);
  process.exit(1);
});
