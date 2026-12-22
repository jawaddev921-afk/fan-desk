import { publicRoute } from "@/app/api/_lib/wrap.ts";
import { cronTickHandler } from "@/features/assistant/handlers.ts";

export const maxDuration = 300; // seconds: a tick may draft replies, send up to 10 messages and run an import step of up to about 2 minutes

// The host's cron calls this hourly as a backup to the Railway worker (vercel.json; not oftener while the worker runs: the import pace is kept per process, so both together go over it); it carries its own secret instead of the browser's CSRF header.
export const GET = publicRoute(cronTickHandler, { csrf: false });
