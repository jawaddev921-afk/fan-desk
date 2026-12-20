import { publicRoute } from "@/app/api/_lib/wrap.ts";
import { forgotHandler } from "@/features/auth/handlers.ts";

export const POST = publicRoute(forgotHandler);
