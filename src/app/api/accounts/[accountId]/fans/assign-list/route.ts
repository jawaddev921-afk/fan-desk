import { route } from "@/app/api/_lib/wrap.ts";
import { assignListHandler } from "@/features/inbox/handlers.ts";

export const POST = route(assignListHandler);
