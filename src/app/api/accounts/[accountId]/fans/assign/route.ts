import { route } from "@/app/api/_lib/wrap.ts";
import { assignHandler } from "@/features/inbox/handlers.ts";

export const POST = route(assignHandler);
