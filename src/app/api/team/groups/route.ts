import { route } from "@/app/api/_lib/wrap.ts";
import { createGroupHandler } from "@/features/accounts/handlers.ts";

export const POST = route(createGroupHandler);
