import { z } from "zod";

/** The safe import: at most this many OnlyFans calls a day per account (about 10 a minute for 16 hours), then it rests until the next day. */
export const IMPORT_DAILY_CALLS = 10_000;
/** After a warning from OnlyFans (too many requests, a refused session) the import pauses: 10 minutes, then 1 hour, then 6 hours, and the fourth time until the owner resumes it. Strikes older than a day are forgotten. */
export const IMPORT_PAUSES_MS = [10 * 60_000, 60 * 60_000, 6 * 60 * 60_000] as const;
export const IMPORT_STRIKE_MEMORY_MS = 24 * 60 * 60_000;
/** "Until the owner resumes it". */
export const IMPORT_PAUSED_FOR_GOOD = 253_402_300_799_000;

/** Per-account assistant settings, edited by the account owner in the dashboard. */
/** PUT /api/ai-key */
export const SaveAiKeyBody = z.object({ apiKey: z.string().trim().max(300), model: z.string().trim().max(80).optional() });

/** PUT /api/connection */
export const SaveKeyBody = z.object({ apiKey: z.string().default("") });

/** POST /api/team/join */
export const JoinTeamBody = z.object({ token: z.string().trim().min(1).max(100) });
/** PATCH /api/team/members/:userId */
export const MemberPatchBody = z.object({
  accountIds: z.array(z.string().max(100)).max(50).optional(),
  role: z.string().trim().min(1).max(40).optional(),
  permissions: z.array(z.string().max(40)).max(100).optional(),
  displayName: z.string().trim().max(60).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
  commissionPct: z.number().min(0).max(100).optional(),
  hourlyRate: z.number().min(0).max(100_000).optional(),
});
/** POST /api/team/roles and PATCH /api/team/roles/:roleId */
export const RoleBody = z.object({
  name: z.string().trim().min(1).max(40),
  permissions: z.array(z.string().max(40)).max(100).optional(),
});
export const RolePatchBody = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  permissions: z.array(z.string().max(40)).max(100).optional(),
});

const SettingsSchema = z.object({
  name: z.string().trim().min(1).max(60),
  persona: z.string().trim().max(500),
  menu: z
    .array(
      z.object({
        item: z.string().trim().min(1).max(80),
        price: z.number().min(0).max(10000),
        details: z.string().trim().max(200).optional(),
      }),
    )
    .max(30),
  rules: z.array(z.string().trim().min(1).max(200)).max(20),
  // Fans who already spent at least this much go straight to a human. null = off.
  humanSpendThreshold: z.number().min(0).max(1_000_000).nullable(),
  // Auto-send limits. `.default` matters: parseSettings parses the whole object, and rows saved before this key existed must not fall back to the defaults.
  autoLimits: z.object({
    delayMinSec: z.number().int().min(0).max(600).default(20),
    delayMaxSec: z.number().int().min(0).max(600).default(60),
    perDay: z.number().int().min(1).max(5000).default(200),
    perFanPerHour: z.number().int().min(1).max(60).default(8),
  }).refine((l) => l.delayMinSec <= l.delayMaxSec, "The shortest wait cannot be longer than the longest.").default({ delayMinSec: 20, delayMaxSec: 60, perDay: 200, perFanPerHour: 8 }),
});
export type Settings = z.infer<typeof SettingsSchema>;
export type MenuItem = Settings["menu"][number];

export const AccountPatchSchema = SettingsSchema.extend({
  ai_enabled: z.boolean(),
  send_mode: z.enum(["draft", "auto"]),
});

export function defaultSettings(name: string): Settings {
  return {
    name,
    persona: "Friendly, warm, short messages.",
    menu: [],
    rules: [],
    humanSpendThreshold: 100,
    autoLimits: { delayMinSec: 20, delayMaxSec: 60, perDay: 200, perFanPerHour: 8 },
  };
}

export function parseSettings(json: string): Settings {
  try {
    const r = SettingsSchema.safeParse(JSON.parse(json));
    if (r.success) return r.data;
  } catch {
    /* fall through */
  }
  return defaultSettings("the creator");
}
