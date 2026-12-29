// What the API sends the dashboard about the user's connection and accounts. Types only, so browser code can use them.
import type { Settings } from "./schema.ts";

/** Chat/workspace permissions a team member can be given. Owners always have every permission. */
export const TEAM_PERMISSIONS = [
  "workspace.all_creators",
  "workspace.automations",
  "workspace.checkout",
  "workspace.content_protection",
  "workspace.discover_viral_videos",
  "workspace.fan_lists",
  "jazz.use",
  "library.use",
  "library.manage",
  "workspace.multi_account_inbox",
  "inbox.view",
  "workspace.sales_data",
  "workspace.super_mass",
  "workspace.view_activity_log",
  "workspace.settings_billing",
  "team.add_remove_creators",
  "team.approve_remove_members",
  "team.assign_creators",
  "team.roles_management",
  "team.edit_member_settings",
  "team.dashboard_analytics",
  "team.ask_izzy",
  "console.compare_analytics",
  "console.creator_analytics",
  "console.team_analytics",
  "izzy.chat_monitoring",
  "izzy.setup_content",
  "izzy.setup_settings",
  "izzy.turn_off",
  "izzy.turn_on_escalated",
  "izzy.turn_on_time_wasters",
  "izzy.enable_auto",
  "ofm.bank",
  "ofm.collections_lists",
  "ofm.disconnect_session",
  "ofm.mass_message",
  "ofm.mass_message_stats",
  "ofm.my_profile",
  "ofm.notifications",
  "ofm.your_cards",
  "ofm.posts",
  "ofm.promotions",
  "ofm.queue",
  "ofm.referrals",
  "ofm.release_forms",
  "ofm.statistics",
  "statements.streaming",
  "statements.subscription_price_bundles",
  "statements.tracking_links",
  "statements.earnings",
  "statements.chargebacks",
  "statements.earnings_statistics",
  "statements.payout_requests",
  // Fan Desk enforcement keys (kept for server-side gates; shown as matching columns)
  "inbox.reply",
  "inbox.notes",
  "outbox.approve",
  "inbox.take_over",
] as const;
export type TeamPermission = (typeof TEAM_PERMISSIONS)[number];
export const isTeamPermission = (v: string): v is TeamPermission => (TEAM_PERMISSIONS as readonly string[]).includes(v);

/** A role in the Role Permissions Table: its name and the permissions it grants. */
export type EventSeverity = "info" | "important" | "critical";

export type TeamRole = { id: number; name: string; permissions: TeamPermission[]; builtin: boolean };

/**
 * live = enforced now; soon = feature planned; future = kept for later / OnlyFans-native page, not built yet.
 * To switch a column on: set status "live", enforce its permission key on the API route, and the stored role check becomes editable.
 */
type PermissionStatus = "live" | "soon" | "future";
/** A column of the Role Permissions Table. Owner-only columns are fixed (only the workspace owner gets them). */
export type PermissionColumn = { id: string; label: string; help: string; permission?: TeamPermission; ownerOnly?: boolean; status?: PermissionStatus };
export type PermissionGroup = { id: string; label: string; columns: PermissionColumn[]; tone?: "purple" | "gray" | "yellow" };

/** The Role Permissions Table, matching Supercreator's Team & Permissions screen. */
export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    id: "workspace",
    label: "My Workspace",
    columns: [
      { id: "workspace.all_creators", permission: "workspace.all_creators", label: "All Creators Access", help: "Access every creator account in this workspace, not only the ones assigned to the member.", status: "live" },
      { id: "workspace.automations", permission: "workspace.automations", label: "Automations", help: "Create and edit Message Flows (automations) for assigned creators.", status: "live" },
      { id: "workspace.checkout", permission: "workspace.checkout", label: "Checkout", help: "Access checkout and billing flows." , status: "future" },
      { id: "workspace.content_protection", permission: "workspace.content_protection", label: "Content Protection", help: "Access content protection tools." , status: "soon" },
      { id: "workspace.discover_viral_videos", permission: "workspace.discover_viral_videos", label: "Discover Viral Videos", help: "Discover viral videos and inspiration." , status: "future" },
      { id: "workspace.fan_lists", permission: "workspace.fan_lists", label: "Fan Lists", help: "View and manage fan lists, including lists copied from OnlyFans.", status: "live" },
      { id: "jazz.use", permission: "jazz.use", label: "Inbox Copilot", help: "Ask Jazz for draft replies and insights. Uses the owner's AI setup." , status: "live" },
      { id: "library.use", permission: "library.use", label: "Message Library", help: "Use the shared Message Library on assigned accounts." , status: "live" },
      { id: "library.manage", permission: "library.manage", label: "Edit Message Library", help: "Add, change and delete saved messages and folders, and change the name settings. Without it a member can only use the library.", status: "live" },
      { id: "workspace.multi_account_inbox", permission: "workspace.multi_account_inbox", label: "Multi-account Inbox", help: "Work across more than one creator inbox; without it a member only opens their first assigned account.", status: "live" },
      { id: "inbox.view", permission: "inbox.view", label: "OnlyFans Inbox", help: "See chats, messages, media and purchases on assigned accounts." , status: "live" },
      { id: "inbox.reply", permission: "inbox.reply", label: "Reply to chats", help: "Write and send replies in the chats the member holds. Only chatters answer chats.", status: "live" },
      { id: "inbox.notes", permission: "inbox.notes", label: "Write fan notes", help: "Write down what a fan likes and set chat reminders.", status: "live" },
      { id: "outbox.approve", permission: "outbox.approve", label: "Approve Jazz's drafts", help: "Read a draft Jazz wrote, change it if needed, and send it.", status: "live" },
      { id: "inbox.take_over", permission: "inbox.take_over", label: "Take over a chat", help: "In an emergency, take a chat from its chatter and answer it. It is logged.", status: "live" },
      { id: "workspace.sales_data", permission: "workspace.sales_data", label: "Sales data", help: "View sales and revenue data." , status: "soon" },
      { id: "workspace.super_mass", permission: "workspace.super_mass", label: "Super Mass", help: "Build Super Mass campaigns and audiences and see what was sent. Sending needs Mass Message.", status: "live" },
      { id: "workspace.view_activity_log", permission: "workspace.view_activity_log", label: "View Workspace Activity Log", help: "See who changed roles, members and invites in this workspace.", status: "live" },
      { id: "workspace.settings_billing", permission: "workspace.settings_billing", label: "Workspace Settings & Billing", help: "Manage workspace settings and billing." , status: "soon" },
    ],
  },
  {
    id: "team",
    label: "Team Management",
    columns: [
      { id: "team.add_remove_creators", permission: "team.add_remove_creators", label: "Add/remove creators", help: "Refresh the owner's OFMAPI connection and remove or restore creator accounts in the workspace.", status: "live" },
      { id: "team.approve_remove_members", permission: "team.approve_remove_members", label: "Approve/remove team members", help: "Invite, approve, remove and restore team members.", status: "live" },
      { id: "team.assign_creators", permission: "team.assign_creators", label: "Assign creators to team members", help: "Choose which creator accounts a member can access.", status: "live" },
      { id: "team.roles_management", permission: "team.roles_management", label: "Roles management", help: "Create, rename, edit and delete role definitions.", status: "live" },
      { id: "team.edit_member_settings", permission: "team.edit_member_settings", label: "Edit team member roles and settings", help: "Edit member roles, permissions, name, tags, commission and hourly rate.", status: "live" },
      { id: "team.dashboard_analytics", permission: "team.dashboard_analytics", label: "Dashboard Analytics", help: "See how many replies each chatter sent and how many chats they hold.", status: "live" },
      { id: "team.ask_izzy", permission: "team.ask_izzy", label: "Ask Jazz", help: "Ask Jazz for team insights." , status: "soon" },
    ],
  },
  {
    id: "console",
    label: "Console Analytics",
    columns: [
      { id: "console.compare_analytics", permission: "console.compare_analytics", label: "Compare Analytics", help: "Compare analytics across creators." , status: "soon" },
      { id: "console.creator_analytics", permission: "console.creator_analytics", label: "Creator Analytics", help: "View creator analytics." , status: "soon" },
      { id: "console.team_analytics", permission: "console.team_analytics", label: "Team Analytics", help: "View team analytics." , status: "soon" },
    ],
  },
  {
    id: "izzy",
    label: "Jazz AI",
    tone: "purple",
    columns: [
      { id: "izzy.chat_monitoring", permission: "izzy.chat_monitoring", label: "Access Jazz - Chat Monitoring", help: "See Jazz monitor: recent AI drafts, hand-offs and AI usage for the account.", status: "live" },
      { id: "izzy.setup_content", permission: "izzy.setup_content", label: "Access Jazz Setup - Content", help: "Edit the creator profile, Train answers, products, bumps, scripts, updates and fan-list content, and try Jazz.", status: "live" },
      { id: "izzy.setup_settings", permission: "izzy.setup_settings", label: "Access Jazz Setup - Settings", help: "Change Jazz settings, voice, reply mode, targeting and advanced options.", status: "live" },
      { id: "izzy.turn_off", permission: "izzy.turn_off", label: "Turn off Jazz", help: "Turn Jazz off for an account (master switch, chats and settings).", status: "live" },
      { id: "izzy.turn_on_escalated", permission: "izzy.turn_on_escalated", label: "Turn on Jazz for Escalated Chats", help: "Hand a chat that went to a person back to Jazz.", status: "live" },
      { id: "izzy.turn_on_time_wasters", permission: "izzy.turn_on_time_wasters", label: "Turn on Jazz for Time Wasters", help: "Change the Exclude time wasters targeting rule (whether Jazz keeps replying to them).", status: "live" },
      { id: "izzy.enable_auto", permission: "izzy.enable_auto", label: "Turn on auto-send", help: "Let Jazz send some replies without a person approving them, and resume auto-send after it was paused.", status: "live" },
    ],
  },
  {
    id: "ofm",
    label: "OnlyFans Side Menu",
    tone: "gray",
    columns: [
      { id: "ofm.bank", permission: "ofm.bank", label: "Bank", help: "Access bank settings." , status: "future" },
      { id: "ofm.collections_lists", permission: "ofm.collections_lists", label: "Collections (Lists)", help: "Access collections and lists." , status: "future" },
      { id: "ofm.disconnect_session", permission: "ofm.disconnect_session", label: "Disconnect Session", help: "Disconnect an OnlyFans session." , status: "future" },
      { id: "ofm.mass_message", permission: "ofm.mass_message", label: "Mass Message", help: "Send, schedule and cancel mass messages (Super Mass).", status: "live" },
      { id: "ofm.mass_message_stats", permission: "ofm.mass_message_stats", label: "Mass Message Stats", help: "View mass message statistics." , status: "future" },
      { id: "ofm.my_profile", permission: "ofm.my_profile", label: "My Profile", help: "Access profile settings." , status: "future" },
      { id: "ofm.notifications", permission: "ofm.notifications", label: "Notifications", help: "Manage notifications." , status: "future" },
      { id: "ofm.your_cards", permission: "ofm.your_cards", label: "Your Cards", help: "Manage payment cards." , status: "future" },
      { id: "ofm.posts", permission: "ofm.posts", label: "Posts", help: "Manage posts." , status: "future" },
      { id: "ofm.promotions", permission: "ofm.promotions", label: "Promotions", help: "Manage promotions." , status: "future" },
      { id: "ofm.queue", permission: "ofm.queue", label: "Queue", help: "Manage queued content." , status: "future" },
      { id: "ofm.referrals", permission: "ofm.referrals", label: "Referrals", help: "Manage referrals." , status: "future" },
      { id: "ofm.release_forms", permission: "ofm.release_forms", label: "Release Forms", help: "Manage release forms." , status: "future" },
      { id: "ofm.statistics", permission: "ofm.statistics", label: "Statistics", help: "View statistics." , status: "future" },
    ],
  },
  {
    id: "statements",
    label: "OnlyFans Statements Page",
    tone: "yellow",
    columns: [
      { id: "statements.streaming", permission: "statements.streaming", label: "Streaming", help: "View streaming statements." , status: "future" },
      { id: "statements.subscription_price_bundles", permission: "statements.subscription_price_bundles", label: "Subscription price and bundles", help: "Manage subscription pricing and bundles." , status: "future" },
      { id: "statements.tracking_links", permission: "statements.tracking_links", label: "Tracking Links", help: "Manage tracking links." , status: "future" },
      { id: "statements.earnings", permission: "statements.earnings", label: "Statements (Earnings)", help: "View earnings statements." , status: "future" },
      { id: "statements.chargebacks", permission: "statements.chargebacks", label: "Chargebacks", help: "View chargebacks." , status: "future" },
      { id: "statements.earnings_statistics", permission: "statements.earnings_statistics", label: "Earnings Statistics", help: "View earnings statistics." , status: "future" },
      { id: "statements.payout_requests", permission: "statements.payout_requests", label: "Payout Requests", help: "View payout requests." , status: "future" },
    ],
  },
];

const ALL = TEAM_PERMISSIONS;
/** Answering chats is the chatters' job: only they hold these (the Owner holds everything). */
const CHATTER_ONLY: readonly TeamPermission[] = ["inbox.reply", "inbox.notes", "outbox.approve"];

/** Built-in roles, in the video's row order (custom roles follow them). */
export const BUILTIN_ROLES: readonly { name: string; permissions: readonly TeamPermission[] }[] = [
  {
    name: "Chatter",
    permissions: [
      "workspace.fan_lists", "jazz.use", "library.use", "workspace.multi_account_inbox", "inbox.view", "inbox.reply", "inbox.notes", "outbox.approve",
      "izzy.turn_on_escalated",
    ],
  },
  {
    name: "Account Manager",
    permissions: [
      "workspace.automations", "workspace.fan_lists", "jazz.use", "library.use", "library.manage", "workspace.multi_account_inbox", "workspace.all_creators", "inbox.view", "workspace.super_mass",
      "izzy.chat_monitoring", "izzy.setup_content", "izzy.setup_settings", "izzy.turn_off", "izzy.turn_on_escalated", "izzy.turn_on_time_wasters",
    ],
  },
  {
    name: "Team Manager",
    permissions: [
      "workspace.all_creators", "workspace.multi_account_inbox", "inbox.view",
      "team.add_remove_creators", "team.approve_remove_members", "team.assign_creators", "team.roles_management", "team.edit_member_settings", "team.dashboard_analytics",
      "izzy.chat_monitoring",
    ],
  },
  {
    name: "Supervisor",
    permissions: ALL.filter((p) => !CHATTER_ONLY.includes(p)), // sees and manages everything, but chatters answer the chats (a Supervisor takes one over in an emergency: inbox.take_over)
  },
  { name: "Owner", permissions: [...ALL] },
];

/**
 * Who answers to whom. A member may manage (approve, remove, edit, give time off to) the members whose role ranks below theirs, whatever their
 * permission lists say; two people of the same rank cannot touch each other. Roles not listed here fall back to the permission-subset rule.
 */
export const ROLE_RANK: Record<string, number> = { Owner: 4, Supervisor: 3, "Account Manager": 2, "Team Manager": 2, Chatter: 1 };

/** Who chats may be given to: active, may open the inbox, and not a built-in manager (a custom role counts as a chatter). Being away is checked by the caller. */
export const takesChats = (m: { status: string; role: string; permissions: readonly string[] }): boolean =>
  m.status === "active" && m.permissions.includes("inbox.view") && (ROLE_RANK[m.role] ?? 1) < 2;

/** One line on what each built-in role is for, shown on the Team page so nobody has to guess what is theirs to do. */
const ROLE_PURPOSE: Record<string, string> = {
  Owner: "You own the workspace: the connection, billing, roles and who is on the team. You hear about the big problems.",
  Supervisor: "You watch everything. Every escalation and every change is logged, and you nudge the Team Manager when a late chat is not being dealt with.",
  "Account Manager": "You make Jazz know and sell the right things: the Bio, products, scripts, flows, fan lists and the message library.",
  "Team Manager": "You manage the chatters, not the chats: make sure every chat has a chatter who is working, nudge them or hand a late chat to someone else, and decide time off.",
  Chatter: "You answer the chats assigned to you, write down what you learn about each fan, and ask for help when you need it.",
};
export const rolePurpose = (role: string): string => ROLE_PURPOSE[role] ?? "Your role decides what you can do on this team.";

/** The parts of the Team page a manager can open. */
export type TeamSection = "people" | "work" | "insights" | "roles";
/** Only the parts this person has a use for: People and Work for every manager, Insights with the numbers or the log, Roles with role management. */
export function teamSections(me: { role: "owner" | "chatter"; team: TeamAccess }): { id: TeamSection; label: string }[] {
  const out: { id: TeamSection; label: string }[] = [{ id: "people", label: "People" }, { id: "work", label: "Work" }];
  if (can(me, "team.dashboard_analytics") || can(me, "workspace.view_activity_log")) out.push({ id: "insights", label: "Insights" });
  if (can(me, "team.roles_management")) out.push({ id: "roles", label: "Roles & permissions" });
  return out;
}
/** Where each role starts: a Team Manager lives in the work (chats, time off), everyone else starts with the people. */
export const defaultSection = (role: string): TeamSection => (role === "Team Manager" ? "work" : "people");

/** A team member's role name and chat permissions (owners are "Owner" with every permission). */
/** One line of the workspace activity log. */
export type TeamActivityItem = { id: number; actor: string | null; action: string; detail: string; at: number; severity: EventSeverity; accountId: string | null; fanId: string | null };
/** One member's row in the chatter performance table. */
export type TeamPerformanceRow = { userId: number; name: string; role: string; sent7: number; sent30: number; assigned: number };

/** One time-off request or approved leave, as the Team page shows it. */
export type TeamLeave = {
  id: number;
  userId: number;
  name: string;
  startsAt: number;
  endsAt: number;
  reason: string;
  status: "pending" | "approved" | "declined" | "cancelled";
  note: string | null;
  /** Away right now (approved and covering this moment). */
  away: boolean;
  /** Pending only: other members whose approved leave overlaps this one. */
  others: number;
  /** Away now only: chats this member still holds. */
  chats: number;
};
export type TeamLeaves = { items: TeamLeave[]; /** The viewer may decide requests and mark people away. */ manager: boolean; /** Active members who work chats, to judge how many others are away. */ chatters: number };

/** An alert for one person. `level` 1 = Team Manager, 2 = Supervisor, 3 = Owner (the ladder for a chat waiting too long); 0 = someone asked for help; 4 = a reminder (automatic for the chatter who holds the chat, or a nudge from the person above); 5 = a chatter's note for the Account Manager; 6 = a chat handed to a chatter. */
export type TeamAlert = { id: number; accountId: string; accountName: string; fanId: string; level: number; text: string; at: number; read: boolean; heldBy: string | null; heldById: number | null };
export type TeamAlerts = { items: TeamAlert[]; unread: number };
export type TeamReplyTarget = { minutes: number; canEdit: boolean };

export type TeamAccess = { role: string; permissions: TeamPermission[] };

/** Browser-safe permission check: owners always pass, members need the permission on their role. */
export function can(me: { role: "owner" | "chatter"; team: TeamAccess } | null | undefined, permission: TeamPermission): boolean {
  if (!me) return false;
  return me.role === "owner" || me.team.permissions.includes(permission);
}
/** Whether this person gets the Team page with its tabs (People, Work...) instead of only their own access. */
export const managesTeam = (me: Parameters<typeof can>[0]) => (["team.add_remove_creators", "team.approve_remove_members", "team.assign_creators", "team.roles_management", "team.edit_member_settings"] as const).some((p) => can(me, p));

/** draft = a person approves each message, auto = it goes out by itself. */
export type SendMode = "draft" | "auto";

export type AccountView = {
  accountId: string;
  username: string | null;
  displayName: string | null;
  aiEnabled: boolean;
  /** The creator's profile photo is available at /api/accounts/:id/photo. */
  hasAvatar: boolean;
  sendMode: SendMode;
  bumpMode: SendMode;
  /** Auto-send was stopped (by a person or the circuit breaker); resuming needs izzy.enable_auto. */
  autoPaused: { at: number; reason: string; bySystem: boolean } | null;
  note: string | null;
  settings: Settings;
  counts: { pending: number; total: number; read: number; fans: number; spendRead: number; human: number; hot: number; /** chats Jazz answers by itself whatever the account's mode */ autoChats: number };
  /** The first import runs in the background; this is how far it is. */
  sync: { status: "idle" | "running" | "done" | "failed"; chats: number; messages: number; error: string | null };
  /** Every subscriber of the account (not only the ones who wrote): how many are read of how many there are (null when OnlyFans did not say). */
  /** The safe import: paused (until when and why) or running, and how many of today's calls it has used. */
  importGuard: { pausedUntil: number | null; reason: string | null; callsToday: number; dailyCalls: number };
  roster: { status: "idle" | "running" | "done" | "failed"; count: number; total: number | null };
  /** The payment ledger (every tip and purchase): how many payments are stored so far. */
  payments: { status: "idle" | "running" | "done" | "failed"; count: number };
};

type ConnectionInfo = {
  keyLast4: string;
  teamName: string | null;
  creditsBalance: number | null;
  webhook: { url: string | null; registered: boolean; error: string | null; publicUrlConfigured: boolean };
};

export type MeView = {
  /** The logged-in user's id (used to mark "you" in the team list). */
  userId: number;
  /** A chatter works on the accounts an owner assigned (or every account with All Creators Access); an owner has the OFMAPI key. */
  role: "owner" | "chatter";
  /** The role name and chat permissions. Owners have every permission; this is how the UI knows what to show. */
  team: TeamAccess;
  /** Asked to join a team, waiting for the owner to approve. */
  pendingTeam: boolean;
  email: string;
  name: string | null;
  /** What writes Try Jazz drafts when the user has no key of their own: the local Ollama (development), a free demo model (never used for real chats), or nothing. */
  aiProvider: "ollama" | "demo" | "none";
  aiModel: string;
  /** The Venice key this user pasted (only its last 4 characters and the model). When set, every AI call for their accounts uses it. */
  aiKey: { last4: string; model: string | null } | null;
  connection: ConnectionInfo | null;
  accounts: AccountView[];
};

/** What a manager sees next to a team member. It is about this app, not OnlyFans. */
export type Presence = { state: "online" | "idle" | "away" | "offline"; seenAt: number | null };
const PRESENCE_MS = 90_000; // the browser reports every 30 s: two missed reports are still "here"
export function presenceOf(m: { seen_at: number | null; active_at: number | null }, away: boolean, now: number): Presence {
  const recent = (t: number | null) => t !== null && now - t < PRESENCE_MS;
  return { state: away ? "away" : recent(m.active_at) ? "online" : recent(m.seen_at) ? "idle" : "offline", seenAt: m.seen_at };
}
