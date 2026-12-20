import { notificationsHandler } from "@/features/inbox/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const GET = route(notificationsHandler);
