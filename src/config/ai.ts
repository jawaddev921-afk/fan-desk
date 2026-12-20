// The name the writer is shown under in the dashboard (one place, so renaming it is one line).
export const AI_NAME = "Jazz";

/** Venice models offered for explicit chats (both are \"Private\": Venice keeps no prompt or reply). The first is the default. */
export const VENICE_MODELS = [
  { id: "venice-uncensored-1-2", label: "Venice Uncensored 1.2 (cheapest)" },
  { id: "venice-uncensored-role-play", label: "Venice Role Play Uncensored" },
] as const;
