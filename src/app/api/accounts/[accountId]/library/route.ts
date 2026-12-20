import { accountLibraryHandler } from "@/features/library/handlers.ts";
import { route } from "@/app/api/_lib/wrap.ts";

export const GET = route(accountLibraryHandler);
