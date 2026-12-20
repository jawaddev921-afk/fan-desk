import { profileHandler } from "@/features/auth/handlers.ts";
import { meHandler } from "@/app/api/_lib/views.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const GET = route(meHandler);
export const PATCH = route(profileHandler);
