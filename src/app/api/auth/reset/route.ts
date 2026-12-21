import { publicRoute } from "@/app/api/_lib/wrap.ts";
import { resetHandler } from "@/features/auth/handlers.ts";

export const POST = publicRoute(resetHandler);
