import { deleteFactHandler } from "@/features/inbox/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const DELETE = route(deleteFactHandler);
