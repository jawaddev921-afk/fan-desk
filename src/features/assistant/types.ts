// What the API sends the dashboard about drafts and AI usage. Types only, so browser code can use them.
export type OutboxView = {
  id: string;
  fan_id: string;
  text: string;
  source: string;
  status: string;
  error: string | null;
  price: number | null;
  media: string[] | null;
  campaign: "bump" | "tip" | null;
};

export type UsageView = {
  days: number;
  byModel: { model: string; calls: number; input: number; output: number }[];
  estimatedCostUsd: number;
};

/** Why chats went to a person in the last `days` days, the same reason counted together. */
export type EscalationReasonsView = { days: number; items: { reason: string; count: number; lastAt: number }[] };

/** The fans whose last message nobody answered, by its age (`d7` = the last 7 days). `left` = drafts of the last batch still to be written. */
export type WaitingChatsView = { d7: number; d30: number; d90: number; all: number; paid: number; left: number };

/** Shadow mode: Jazz's drafts of the last `days` days and what auto-send would have done with them. */
export type ShadowView = { days: number; drafts: number; would: number; same: number; edited: number; rejected: number; open: number };
