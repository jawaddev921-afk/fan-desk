import "server-only";
import { isAvatarUrl } from "@/features/inbox/schema.ts";
import { accessibleAccounts, accountsOfUser, getConnection, membersOf, membershipOf, parsePermissions, type Account } from "@/features/accounts/queries.ts";
import { takesChats, TEAM_PERMISSIONS, type AccountView, type MeView } from "@/features/accounts/types.ts";
import { IMPORT_DAILY_CALLS, parseSettings } from "@/features/accounts/schema.ts";
import { aiKeyInfo, assertOwnChat, ownChatsOnly, requireAccountAccess, webhookUrl } from "@/features/accounts/service.ts";
import { outboxOfFan, pendingByFan, pendingCount } from "@/features/assistant/queries.ts";
import { jazzIsWriting } from "@/features/assistant/service.ts";
import { FAN_SORTS, INBOX_TABS, factsOf, fanCounts, flowRunsOf, paymentsOfFan, getFan, isCooling, isCreatorChat, listFans, recentMessages, spendTopPercent, tabCounts } from "@/features/inbox/queries.ts";
import { userNames } from "@/features/auth/queries.ts";
import { requireFanId } from "@/features/inbox/service.ts";
import { itemsOf } from "@/features/creator/service.ts";
import { config } from "@/lib/config.ts";
import { must, type Ctx, type Handler, type SessionUser } from "@/lib/http.ts";
import type { OutboxView } from "@/features/assistant/types.ts";
import type { FactView, FanFilter, FanRow, FanView, FlowInfo, FlowRunView, InboxTab, MessageView, PaymentView } from "@/features/inbox/types.ts";

/** A fan's chat with the AI drafts waiting for approval: the one API answer that mixes two features. */
export type FanDetail = { fan: FanView; /** 7 days without a message: the chat is in the Cooling tab. */ cooling: boolean; messages: MessageView[]; outbox: OutboxView[]; /** Jazz is writing a reply in this chat now. */ jazzWriting: boolean; topPercent: number | null; facts: FactView[]; flows: FlowRunView[]; flowList: FlowInfo[]; payments: PaymentView[]; assignees: { id: number; name: string }[] };

// Read models: screens that mix data from several features. Features own their writes; this layer only reads.

async function publicAccount(a: Account, holderId: number | null): Promise<AccountView> {
  const [pending, counts] = await Promise.all([pendingCount(a.account_id, holderId), fanCounts(a.account_id)]);
  return {
    accountId: a.account_id,
    username: a.username,
    displayName: a.display_name,
    aiEnabled: a.ai_enabled === 1,
    hasAvatar: isAvatarUrl(a.avatar_url),
    sendMode: a.send_mode,
    bumpMode: a.bump_mode,
    autoPaused: a.auto_paused_at ? { at: Number(a.auto_paused_at), reason: a.auto_pause_reason ?? "", bySystem: a.auto_paused_by === null } : null,
    note: a.note,
    settings: parseSettings(a.settings),
    counts: { pending, ...counts },
    sync: { status: a.sync_status, chats: a.sync_chats, messages: a.sync_messages, error: a.sync_error },
    roster: { status: a.roster_status, count: a.roster_count, total: a.roster_total },
    payments: { status: a.pay_status, count: a.pay_count },
    importGuard: { pausedUntil: a.import_paused_until != null && a.import_paused_until > Date.now() ? a.import_paused_until : null, reason: a.import_paused_until != null && a.import_paused_until > Date.now() ? a.import_pause_reason : null, callsToday: a.import_day === new Date().toISOString().slice(0, 10) ? a.import_calls : 0, dailyCalls: IMPORT_DAILY_CALLS },
  };
}

export async function meView(user: SessionUser): Promise<MeView> {
  const [conn, aiKey, member, holderId] = await Promise.all([getConnection(user.id), aiKeyInfo(user.id), membershipOf(user.id), ownChatsOnly(user.id)]);
  const chatter = member?.status === "active" ? member : null;
  const permissions = chatter ? parsePermissions(chatter.permissions) : [...TEAM_PERMISSIONS];
  const accounts = chatter ? await accessibleAccounts(user.id) : await accountsOfUser(user.id);
  return {
    userId: user.id,
    role: chatter ? "chatter" : "owner",
    team: { role: chatter ? chatter.role : "Owner", permissions },
    pendingTeam: member?.status === "pending",
    email: user.email,
    name: user.name,
    aiProvider: config.aiProvider === "ollama" ? "ollama" : config.demoAi ? "demo" : "none",
    aiModel: config.aiProvider === "ollama" ? `ollama:${config.ollamaModel}` : config.demoAi?.model ?? "",
    aiKey,
    connection: conn
      ? {
          keyLast4: conn.key_last4,
          teamName: conn.team_name,
          creditsBalance: conn.credits_balance,
          webhook: {
            url: webhookUrl(conn.webhook_token),
            registered: !!conn.webhook_id,
            error: conn.webhook_error,
            publicUrlConfigured: !!config.publicUrl,
          },
        }
      : null,
    accounts: await Promise.all(accounts.map((a) => publicAccount(a, holderId))),
  };
}

export const meHandler: Handler = ({ user }) => meView(user);

/** The list's filters from the address. Someone who may open only their own chats gets only those, whatever they ask for. */
async function fanFilter(ctx: Ctx): Promise<FanFilter> {
  const q = ctx.url.searchParams;
  const num = (k: string) => (q.get(k) !== null && q.get(k) !== "" && Number.isFinite(Number(q.get(k))) && Number(q.get(k)) >= 0 ? Number(q.get(k)) : undefined);
  const restricted = (await ownChatsOnly(ctx.user.id)) !== null;
  const assigned = restricted ? "me" : (["unassigned", "me", "any"] as const).find((k) => k === q.get("assigned"));
  return { q: q.get("q"), tier: q.get("tier"), min: num("min"), max: num("max"), within: num("within"), hideAi: q.get("hideAi") === "1", hideCreators: q.get("hideCreators") === "1", assigned, assignedTo: assigned === "me" ? ctx.user.id : num("assignedTo") };
}

export const fansHandler: Handler = async (ctx): Promise<FanRow[]> => {
  const account = await requireAccountAccess(ctx);
  const [pending, filter] = await Promise.all([pendingByFan(account.account_id), fanFilter(ctx)]);
  const q = ctx.url.searchParams;
  return (await listFans(account.account_id, { ...filter, tab: INBOX_TABS.find((k) => k === q.get("tab")), sort: FAN_SORTS.find((k) => k === q.get("sort")), unreadFirst: q.get("unreadFirst") === "1", only: q.get("review") === "1" ? [...pending.keys()] : undefined })).map((f) => ({ ...f, pending: pending.get(f.fan_id) ?? 0 }));
};

/** The numbers on the inbox tabs. */
export const fanTabsHandler: Handler = async (ctx): Promise<Record<InboxTab, number>> => {
  const account = await requireAccountAccess(ctx);
  return tabCounts(account.account_id, await fanFilter(ctx));
};

export const fanHandler: Handler = async (ctx): Promise<FanDetail> => {
  const account = await requireAccountAccess(ctx);
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  const id = account.account_id;
  const [outbox, fromCreator, stored, members, jazzWriting, topPercent, facts, flowItems, flows, payments, cooling] = await Promise.all([
    outboxOfFan(id, fan.fan_id), isCreatorChat(id, fan.fan_id), recentMessages(id, fan.fan_id, 200), membersOf(account.user_id), jazzIsWriting(account, fan),
    spendTopPercent(id, fan.total_spend), factsOf(id, fan.fan_id), itemsOf(id, "flow"), flowRunsOf(id, fan.fan_id), paymentsOfFan(id, fan.fan_id), isCooling(id, fan.fan_id),
  ]);
  const approver = new Map(outbox.filter((o) => o.of_message_id && o.approved_by).map((o) => [o.of_message_id!, o.approved_by!]));
  const names = await userNames([...new Set(approver.values())]);
  const messages = stored.map(({ of_id, ...m }) => {
    const hide = fromCreator && m.direction === "in";
    return { ...m, sentBy: (of_id && names.get(approver.get(of_id) ?? -1)) || null, blurred: hide && m.media.length > 0, media: m.media.map(({ url, ...rest }) => ({ ...rest, viewable: url != null && !rest.gone && (!hide || rest.type === "photo") })) };
  });
  const assignees = members
    .filter(takesChats)
    .map((m) => ({ id: m.user_id, name: m.name || m.email }));
  return { fan, cooling, messages, outbox, jazzWriting, topPercent, facts, flowList: flowItems.map((f) => ({ id: f.id, title: f.data.title, status: f.data.status, trigger: String(f.data.nodes.find((n) => n.kind === "start")?.config.trigger ?? "") })), flows, payments, assignees };
};
