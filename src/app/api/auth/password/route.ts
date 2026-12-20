import { passwordHandler } from "@/features/auth/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const POST = route(passwordHandler);
