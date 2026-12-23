// The name the writer is shown under in the dashboard (one place, so renaming it is one line).
export const AI_NAME = "Jazz";

/** Venice models offered for explicit chats (both are \"Private\": Venice keeps no prompt or reply). The first is the default. */
export const VENICE_MODELS = [
  { id: "venice-uncensored-1-2", label: "Venice Uncensored 1.2 (cheapest)" },
  { id: "venice-uncensored-role-play", label: "Venice Role Play Uncensored" },
] as const;

/** Uncensored models on OpenRouter, for an OpenRouter key (starts with "sk-or-"). Their ids have a "/", Venice's do not: that tells the two apart. */
export const OPENROUTER_MODELS = [
  { id: "cognitivecomputations/dolphin-mistral-24b-venice-edition", label: "OpenRouter: Venice Uncensored (Dolphin 24B)" },
  { id: "thedrummer/cydonia-24b-v4.1", label: "OpenRouter: Cydonia 24B (role play)" },
] as const;
export const AI_MODELS = [...VENICE_MODELS, ...OPENROUTER_MODELS];
export const isOpenRouterKey = (key: string) => key.trim().startsWith("sk-or-");
export const isOpenRouterModel = (model: string) => model.includes("/");
