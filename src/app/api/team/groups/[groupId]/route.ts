import { route } from "@/app/api/_lib/wrap.ts";
import { deleteGroupHandler, updateGroupHandler } from "@/features/accounts/handlers.ts";

export const PATCH = route(updateGroupHandler);
export const DELETE = route(deleteGroupHandler);
