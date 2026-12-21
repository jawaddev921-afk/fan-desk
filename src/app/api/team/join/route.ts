import { teamJoinHandler } from "@/features/accounts/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const POST = route(teamJoinHandler, { withMe: true });
