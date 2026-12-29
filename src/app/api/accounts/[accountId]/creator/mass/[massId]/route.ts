import { route } from "@/app/api/_lib/wrap.ts";
import { massCancelHandler } from "@/features/creator/handlers.ts";

export const DELETE = route(massCancelHandler);
