import { route } from "@/app/api/_lib/wrap.ts";
import { massListHandler, massSendHandler } from "@/features/creator/handlers.ts";

export const maxDuration = 120; // seconds: the provider sends to a long list in parts before it answers
export const GET = route(massListHandler);
export const POST = route(massSendHandler);
