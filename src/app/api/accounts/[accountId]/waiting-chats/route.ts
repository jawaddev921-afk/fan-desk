import { answerWaitingHandler, waitingChatsHandler } from "@/features/assistant/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const GET = route(waitingChatsHandler);
export const POST = route(answerWaitingHandler);
