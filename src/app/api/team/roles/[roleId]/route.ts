import { deleteRoleHandler, updateRoleHandler } from "@/features/accounts/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const PATCH = route(updateRoleHandler);
export const DELETE = route(deleteRoleHandler);
