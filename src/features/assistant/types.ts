// What the API sends the dashboard about drafts and AI usage. Types only, so browser code can use them.
export type OutboxView = {
  id: string;
  fan_id: string;
  text: string;
  source: string;
  status: string;
  error: string | null;
};

export type UsageView = {
  days: number;
  byModel: { model: string; calls: number; input: number; output: number }[];
  estimatedCostUsd: number;
};

/** Shadow mode: Jazz's drafts of the last `days` days and what auto-send would have done with them. */
export type ShadowView = { days: number; drafts: number; would: number; same: number; edited: number; rejected: number; open: number };
