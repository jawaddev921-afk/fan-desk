import { approveMemberHandler, memberWorkHandler, removeMemberHandler } from "@/features/accounts/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const GET = route(memberWorkHandler);
export const PATCH = route(approveMemberHandler);
export const DELETE = route(removeMemberHandler);
