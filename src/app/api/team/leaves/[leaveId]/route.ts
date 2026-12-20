import { decideLeaveHandler } from "@/features/accounts/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const PATCH = route(decideLeaveHandler);
