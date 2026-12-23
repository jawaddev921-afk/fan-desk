// The name the writer is shown under in the dashboard (one place, so renaming it is one line).
export const AI_NAME = "Jazz";

/** Venice models offered for explicit chats (both are \"Private\": Venice keeps no prompt or reply). The first is the default. */
const VENICE_MODELS = [
  { id: "venice-uncensored-1-2", label: "Venice Uncensored 1.2 (cheapest)" },
  { id: "venice-uncensored-role-play", label: "Venice Role Play Uncensored" },
] as const;

/** Uncensored models on OpenRouter, for an OpenRouter key (starts with "sk-or-"). Their ids have a "/", Venice's do not. */
const OPENROUTER_MODELS = [
  { id: "cognitivecomputations/dolphin-mistral-24b-venice-edition", label: "OpenRouter: Venice Uncensored (Dolphin 24B)" },
  { id: "thedrummer/cydonia-24b-v4.1", label: "OpenRouter: Cydonia 24B (role play)" },
] as const;
/** Groq's free plan, for testing the workflow only: about 100 requests a day a model, and its models refuse openly explicit chats. "groq:" is ours, it is not sent. */
const GROQ_MODELS = [
  { id: "groq:qwen/qwen3.8-27b", label: "Groq free: Qwen 27B (testing only)" },
  { id: "groq:openai/gpt-oss-20b", label: "Groq free: GPT-OSS 20B (testing only)" },
] as const;

/** Which service a key or a model belongs to; the key's first letters and the model's id tell. */
type AiService = "Venice" | "OpenRouter" | "Groq";
const MODELS_OF = { Venice: VENICE_MODELS, OpenRouter: OPENROUTER_MODELS, Groq: GROQ_MODELS };
export const AI_MODELS = [...VENICE_MODELS, ...OPENROUTER_MODELS, ...GROQ_MODELS];
export const serviceOfKey = (key: string): AiService => (key.trim().startsWith("sk-or-") ? "OpenRouter" : key.trim().startsWith("gsk_") ? "Groq" : "Venice");
export const serviceOfModel = (model: string): AiService => (model.startsWith("groq:") ? "Groq" : model.includes("/") ? "OpenRouter" : "Venice");
export const defaultModel = (service: AiService): string => MODELS_OF[service][0].id;
