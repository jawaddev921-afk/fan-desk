import { route } from "@/app/api/_lib/wrap.ts";
import { previewHandler } from "@/features/assistant/handlers.ts";

export const maxDuration = 120; // seconds: a draft may take a retry or two

export const POST = route(previewHandler);
