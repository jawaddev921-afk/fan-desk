// Always-on worker for Railway: drafts/sends/sync/poll in a loop (seconds), same work as /api/cron/tick but without waiting for cron.
// Run: npm run worker
import { startAssistant } from "../src/features/assistant/service.ts";
import { startInbox } from "../src/features/inbox/service.ts";
import { purgeExpiredSessions } from "../src/features/auth/service.ts";
import { purgeOldData } from "../src/features/inbox/service.ts";
import { startQueue, stopQueue } from "../src/lib/queue.ts";

await startQueue().catch((err) => {
  console.error("[worker] queue start failed (continuing without queue)", err);
});

startInbox();
startAssistant({ loop: true });

setInterval(() => void purgeExpiredSessions().catch((err) => console.error("[purge]", err)), 60 * 60 * 1000).unref();
setInterval(() => void purgeOldData().catch((err) => console.error("[purge]", err)), 60 * 60 * 1000).unref();

const shutdown = async (signal: string) => {
  console.log(`[worker] ${signal} received, stopping...`);
  await stopQueue();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

console.log("[worker] started");
