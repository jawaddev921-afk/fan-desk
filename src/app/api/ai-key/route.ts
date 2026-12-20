import { removeAiKeyHandler, saveAiKeyHandler } from "@/features/accounts/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const PUT = route(saveAiKeyHandler, { withMe: true });
export const DELETE = route(removeAiKeyHandler, { withMe: true });
