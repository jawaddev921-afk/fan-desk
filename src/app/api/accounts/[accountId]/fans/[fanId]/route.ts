import { fanHandler } from "@/app/api/_lib/views.ts";
import { nicknameHandler } from "@/features/inbox/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const GET = route(fanHandler);
export const PATCH = route(nicknameHandler);
