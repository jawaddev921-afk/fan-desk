import { route } from "@/app/api/_lib/wrap.ts";
import { followingsHandler } from "@/features/creator/handlers.ts";

export const GET = route(followingsHandler);
