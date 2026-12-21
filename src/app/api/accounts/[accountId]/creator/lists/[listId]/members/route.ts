import { route } from "@/app/api/_lib/wrap.ts";
import { listMembersHandler } from "@/features/creator/handlers.ts";

export const POST = route(listMembersHandler);
