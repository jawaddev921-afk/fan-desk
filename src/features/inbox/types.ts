// What the API sends the dashboard about fans and messages. Types only, so browser code can use them.
export type FanView = {
  account_id: string;
  fan_id: string;
  username: string | null;
  name: string | null;
  total_spend: number;
  intent: string;
  score: number;
  tier: string;
  mode: "assistant" | "human";
  handoff_reason: string | null;
  /** Jazz was switched on for this one chat while the account's "Handle chats" is off. */
  ai_on?: boolean;
  /** How Jazz's replies go out in this chat; empty = like the account. */
  ai_mode?: "draft" | "auto" | null;
  ai_summary: string | null;
  last_paid_at: number | null;
  last_message_at: number | null;
  avatar_url: string | null;
  /** When the fan subscribed and when spend/subscribe date were last read from the provider (set by the Creator rules). */
  subscribed_at?: number | null;
  /** When the subscription ends (or ended), read with the fan roster. */
  expires_at?: number | null;
  /** Whether the fan has a chat (the inbox lists only those; the roster also has subscribers who never wrote). */
  has_chat?: boolean;
  /** When his profile was read (once), to tell creators from fans. */
  profile_at?: number | null;
  stats_at?: number | null;
  stats_v?: number | null;
  /** A nickname the team gave him. */
  nickname?: string | null;
  /** When the team asked to be reminded about this chat (ms), if it did. */
  remind_at?: number | null;
  /** The language he writes in, set by hand. */
  language?: string | null;
  /** The team member this chat is assigned to (null = unassigned). */
  assigned_user_id?: number | null;
  assigned_name?: string | null;
  assigned_at?: number | null;
  assigned_by_user_id?: number | null;
  assigned_by_name?: string | null;
  /** The text of the newest message in the chat (the list shows it as a preview). */
  last_text?: string | null;
  /** Not a fan: another creator, or someone promoting other pages. Jazz leaves the chat alone. */
  sender?: "creator" | "promo" | null;
};
/** One thing known about a fan: a preference tag (no label) or a labelled note ("Pets: a dog called Moose"). */
export type FactView = { id: number; kind: "preference" | "note"; label: string | null; text: string; source: "ai" | "manual"; created_at?: number };

/** One payment of a fan from the account's ledger: a tip, a bought PPV (`message`), a post, a stream or a subscription payment. */
export type PaymentView = { id: string; type: string; amount: number; status: string | null; created_at: number; description: string | null };

/** A flow that ran (or runs) on a fan's chat: shown in the fan's panel. Nothing writes these yet; the flow runner will. */
/** A flow of the creator (what starts it and whether it is switched on), shown in a fan's Flows tab. */
export type FlowInfo = { id: number; title: string; status: "draft" | "active" | "stopped"; trigger: string };
export type FlowRunView = { id: number; flow_name: string; status: "running" | "done" | "stopped"; step: string | null; started_at: number; finished_at: number | null };

/** The tabs over the chat list that the server filters and counts (what each one means: `tabWhere` in queries.ts). */
export type InboxTab = "reply" | "escalated" | "hot" | "cooling";

/** The inbox filters (SuperCreator's Filters panel): spend range, subscribed within N days, and hiding the chats Jazz is handling. */
export type FanFilter = { tab?: InboxTab; q?: string | null; tier?: string | null; min?: number; max?: number; within?: number; hideAi?: boolean; hideCreators?: boolean; sort?: "recent" | "oldest" | "spend" | "least" | "newest_fans" | "oldest_fans"; unreadFirst?: boolean; assigned?: "unassigned" | "me" | "any"; assignedTo?: number; /** only these fans */ only?: string[] };
/** A fan in a list, with how many AI drafts wait for a person. */
export type FanRow = FanView & { pending: number; /** His newest message is not answered yet (the last one in the chat is from him). */ unread: boolean };

/** A photo, video, audio or gif in a message. `viewable` is false for paid (locked) media; `gone` means the sender removed it from the chat. The page asks our media route for the file by message and media id. */
export type MediaView = { id: string; type: string; locked: boolean; price: number; viewable: boolean; gone?: boolean; width?: number | null; height?: number | null; duration?: number | null };

export type MessageView = {
  id: number;
  direction: "in" | "out";
  source: string;
  text: string;
  created_at: number;
  media: MediaView[];
  /** The sender is another creator: his photos come blurred from the server, his videos not at all. Nobody can switch that off. */
  blurred?: boolean;
  /** Who sent this reply from Fan Desk (an owner or a chatter), when known. */
  sentBy?: string | null;
  /** A paid message: its price, and whether the fan opened (bought) it. */
  price?: number | null;
  opened?: boolean;
};


/** One line of the bell: a sale or tip, a new subscriber, or a chat a person took over (`line` says why). */
export type NotificationView = { id: string; kind: "sale" | "tip" | "subscriber" | "escalation"; title: string; line: string; at: number; fanId: string; name: string };
