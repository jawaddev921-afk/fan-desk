import { replyTargetHandler, setReplyTargetHandler } from "@/features/accounts/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const GET = route(replyTargetHandler);
export const PUT = route(setReplyTargetHandler);
