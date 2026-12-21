import { leavesHandler, requestLeaveHandler } from "@/features/accounts/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const GET = route(leavesHandler);
export const POST = route(requestLeaveHandler);
