// Always-on worker for Railway: drafts/sends/sync/poll in a loop (seconds), same work as /api/cron/tick but without waiting for cron.
// It also sends the photos and videos of the chats to the browser (config.mediaUrl): Railway gives the port in PORT.
// Run: npm run worker
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { serveSignedFile } from "../src/features/inbox/handlers.ts";
import { HttpError } from "../src/lib/http.ts";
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

if (process.env.PORT) {
  createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://worker");
      if (req.method !== "GET" || url.pathname !== "/file") return void res.writeHead(url.pathname === "/" ? 200 : 404).end();
      const file = await serveSignedFile(url, req.headers.range ?? null);
      res.writeHead(file.status, { ...Object.fromEntries(file.headers), "Referrer-Policy": "no-referrer" });
      if (!file.body) return void res.end();
      await pipeline(Readable.fromWeb(file.body as import("node:stream/web").ReadableStream), res);
    } catch (err) {
      if (!(err instanceof HttpError) && !res.headersSent) console.error("[media]", err);
      if (res.headersSent) res.destroy(); // the browser left in the middle of a video, or the provider broke off
      else res.writeHead(err instanceof HttpError ? err.status : 500, { "Cache-Control": "no-store" }).end();
    }
  }).listen(Number(process.env.PORT));
}

const shutdown = async (signal: string) => {
  console.log(`[worker] ${signal} received, stopping...`);
  await stopQueue();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

console.log("[worker] started");
