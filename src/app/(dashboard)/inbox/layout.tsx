"use client";
import { Loading } from "@/components/common/Loading.tsx";
import Link from "next/link";
import { ChatIcon, CheckIcon, FilterIcon, SearchIcon, SendIcon, SortIcon } from "@/components/common/icons.tsx";
import { usePathname } from "next/navigation";
import { AI_NAME } from "@/config/ai.ts";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { AccountSelect } from "@/features/accounts/components/AccountSelect.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { can, takesChats } from "@/features/accounts/types.ts";
import { FanListItem } from "@/features/inbox/components/FanListItem.tsx";
import { NotificationsBell } from "@/features/inbox/components/NotificationsBell.tsx";
import { previewOf } from "@/features/inbox/schema.ts";
import { useSync, useSyncState } from "@/features/inbox/components/useSync.tsx";
import type { FanRow, InboxTab } from "@/features/inbox/types.ts";
import { enc } from "@/lib/client/api.ts";
import { FlashNote } from "@/components/common/FlashNote.tsx";
import { SetupCard } from "../SetupCard.tsx";
import { ImportStatus } from "./ImportStatus.tsx";
import { InboxContext } from "./inbox-context.tsx";
import { Conversation } from "./[fanId]/Conversation.tsx";
import type { FanDetail } from "@/app/api/_lib/views.ts";

const TABS = [
  ["all", "All", "Every chat"],
  ["reply", "Needs reply", "His last message has no answer yet"],
  ["escalated", "Escalated", "Chats with a person, until someone hands them back"],
  ["hot", "Hot", "Spent $200 or more and wrote in the last 24 hours"],
  ["cooling", "Cooling", "7 days without a message, mass messages aside"],
] as const;
type Tab = (typeof TABS)[number][0] | "review";
const count = (n: number) => (n > 999 ? "999+" : n);
const SORTS = [["recent", "Newest First"], ["oldest", "Oldest First"], ["spend", "Top Spenders"], ["least", "Least Spent"], ["newest_fans", "Newest Fans"], ["oldest_fans", "Oldest Fans"]] as const;
type Sort = (typeof SORTS)[number][0];
const SUPER_FAN_SPEND = 200; // "Super Fans" here = fans who spent $200 or more
const WITHIN = [["", "All"], ["0.0417", "1h"], ["0.5", "12h"], ["1", "1d"], ["7", "7d"], ["30", "30d"], ["90", "90d"], ["365", "1y"]] as const;
type Filters = { min: string; max: string; within: string; hideAi: boolean; hideCreators: boolean; hideRead: boolean; hideAnswered: boolean };
const NO_FILTERS: Filters = { min: "", max: "", within: "", hideAi: false, hideCreators: false, hideRead: false, hideAnswered: false };
const SPEND_TOP = 5000;
const DAY = 24 * 60 * 60 * 1000;

/** One row. Memoised: with 500 rows, drawing them all again on every keystroke or click is what makes the page stutter. `minute` only keeps "5m ago" moving. */
const ChatRow = memo(function ChatRow({ f, selected, aiEnabled }: { f: FanRow; selected: boolean; aiEnabled: boolean; minute: number }) {
  return (
    <FanListItem
      fan={f}
      selected={selected}
      summary={previewOf(f.last_text) || f.ai_summary || ""}
      unread={f.unread}
      tags={
        <>
          {f.pending > 0 && <span className="tag need">{f.pending} to review</span>}
          {f.sender && <span className="tag ai">{f.sender === "creator" ? "Creator" : "Promo"}</span>}
          {f.mode === "human" && <span className="tag human">with a person</span>}
          {f.mode === "assistant" && (f.ai_mode === "auto" ? <span className="tag need">Auto-send</span> : f.ai_on && !aiEnabled && <span className="tag ai">{AI_NAME} on</span>)}
          {f.remind_at != null && f.remind_at <= Date.now() && <span className="tag need">Reminder</span>}
          {f.last_paid_at != null && Date.now() - f.last_paid_at < 2 * DAY && <span className="tag ai">Hot buyer</span>}
          {f.subscribed_at != null && Date.now() - f.subscribed_at < 7 * DAY && <span className="tag ai">New subscriber</span>}
        </>
      }
    />
  );
});

// The list stays mounted while the right side changes between /inbox (nothing chosen) and /inbox/<fan>. Both are drawn here, from the address: the pages themselves are empty.
export default function InboxLayout() {
  const { account, me, call, refreshMe } = useSession();
  const { lastSync } = useSyncState();
  const segment = usePathname().split("/")[2] ?? null; // the fan id when a conversation is open
  const [chats] = useState(() => new Map<string, FanDetail>());
  const minute = Math.floor(Date.now() / 60_000);
  const { sync, busy } = useSync();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [assignedFilter, setAssignedFilter] = useState<"" | "unassigned" | "me" | "any" | "user">("");
  const [assignedTo, setAssignedTo] = useState("");
  const [panel, setPanel] = useState<null | "filters" | "sort" | "bell">(null); // one panel open at a time
  const showFilters = panel === "filters";
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const review = tab === "review"; // asked from the server: a draft may be for a fan far below the 500 chats of the list
  const [sort, setSort] = useState<Sort>("recent");
  const [unreadFirst, setUnreadFirst] = useState(false);
  const showSort = panel === "sort";
  const active = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS) || assignedFilter !== "" || assignedTo !== "";
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const accountId = account?.accountId;
  const [lists, setLists] = useState<Record<string, FanRow[]>>({}); // per account and tab: a tab seen before shows at once and is refreshed behind it
  const fans = lists[`${accountId}/${tab}`] ?? null;
  const [counts, setCounts] = useState<Record<InboxTab, number> | null>(null);
  const canAssign = !!me && (me.role === "owner" || can(me, "team.assign_creators"));
  const [assignees, setAssignees] = useState<{ id: number; name: string }[]>([]);
  const [groups, setGroups] = useState<{ id: number; name: string; member_ids: number[] }[]>([]);

  useEffect(() => {
    if (!me) return;
    // Chatters (no assign permission) default to seeing only their assigned chats.
    if (me.role !== "owner" && !can(me, "team.assign_creators")) setAssignedFilter("me");
  }, [me]);

  useEffect(() => {
    if (!canAssign) return;
    void call<{ members: { user_id: number; name: string; email: string; status: string; role: string; permissions: string[] }[]; groups?: { id: number; name: string; member_ids: number[] }[] }>("GET", "/api/team")
      .then((t) => {
        const eligible = t.members.filter(takesChats);
        setAssignees(eligible.map((m) => ({ id: m.user_id, name: m.name || m.email })));
        setGroups((t.groups ?? []).map((g) => ({ id: g.id, name: g.name, member_ids: g.member_ids.filter((id) => eligible.some((m) => m.user_id === id)) })));
      })
      .catch(() => { setAssignees([]); setGroups([]); });
  }, [canAssign, call]);


  useEffect(() => {
    if (!accountId) return;
    let live = true;
    const load = () => {
      const p = new URLSearchParams({ sort, ...(search.trim() && { q: search.trim() }), ...(unreadFirst && { unreadFirst: "1" }), ...(filters.min && { min: filters.min }), ...(filters.max && { max: filters.max }), ...(filters.within && { within: filters.within }), ...(filters.hideAi && { hideAi: "1" }), ...(filters.hideCreators && { hideCreators: "1" }), ...(review ? { review: "1" } : tab !== "all" && { tab }) });
      if (assignedFilter === "user" && assignedTo) p.set("assignedTo", assignedTo);
      else if (assignedFilter) p.set("assigned", assignedFilter);
      void call<FanRow[]>("GET", `/api/accounts/${enc(accountId)}/fans?${p}`)
        .then((f) => live && setLists((all) => ({ ...all, [`${accountId}/${tab}`]: f })))
        .catch(() => {});
      void call<Record<InboxTab, number>>("GET", `/api/accounts/${enc(accountId)}/fans/tabs?${p}`)
        .then((c) => live && setCounts(c))
        .catch(() => {});
    };
    const first = setTimeout(() => void load(), search.trim() ? 250 : 0); // typing waits a moment before it asks
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, 30000);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(t);
    };
  }, [accountId, filters, sort, unreadFirst, tab, review, search, version, lastSync?.at, assignedFilter, assignedTo, call]);

  // A click anywhere outside the open panel (or Esc) closes it.
  useEffect(() => {
    if (!panel) return;
    const away = (e: MouseEvent) => { if (!(e.target as Element).closest?.(".pop-wrap, .bell-wrap")) setPanel(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPanel(null); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [panel]);

  const value = useMemo(() => ({ reload, chats }), [reload, chats]);

  // While the first import or the fan roster runs in the background, keep its progress fresh (the chat list reloads itself every few seconds).
  const importing = account?.sync.status === "running" || account?.roster.status === "running";
  const paused = account?.importGuard.pausedUntil != null; // nothing moves: look only now and then
  useEffect(() => {
    if (!importing) return;
    const t = setInterval(() => { if (!document.hidden) void refreshMe().catch(() => {}); }, paused ? 60_000 : 4000);
    return () => clearInterval(t);
  }, [importing, paused, refreshMe]);

  // A key without an account (or a first run): show the checklist with the button for the next step instead of a dead end.
  if (!account) return <div className="page"><FlashNote /><SetupCard /></div>;

  const shown = (fans ?? [])
    .filter((f) => !review || f.pending > 0)
    .filter((f) => !(filters.hideRead || filters.hideAnswered) || f.unread) // we only know whether his last message is unanswered: that is both "read" and "answered" here
    .filter((f) => !search.trim() || `${f.name ?? ""} ${f.username ?? ""} ${f.nickname ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <InboxContext.Provider value={value}>
      <div className={`inbox${segment ? " has-fan" : ""}`}>
        <aside>
          <div className="toolbar">
            <div className="row"><Link href="/communications/super-mass" className="super-mass grow"><SendIcon /> New Super Mass</Link><NotificationsBell open={panel === "bell"} onToggle={() => setPanel(panel === "bell" ? null : "bell")} onClose={() => setPanel(null)} accountId={account.accountId} accountName={account.displayName ?? account.accountId} superFanIds={new Set((lists[`${accountId}/all`] ?? fans ?? []).filter((f) => f.total_spend >= SUPER_FAN_SPEND).map((f) => f.fan_id))} /></div>
            <div className="search-row">
              <label className="isearch"><SearchIcon /><input type="search" aria-label="Search fans" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
              <span className="pop-wrap">
                <button className={`icon-btn${active ? " on" : ""}`} aria-label="Filters" aria-expanded={showFilters} title="Filters" onClick={() => setPanel(showFilters ? null : "filters")}><FilterIcon /></button>
                  {showFilters && (
                    <div className="inbox-filters" role="group" aria-label="Filters">
                      <div className="row"><b className="grow">Filters</b><button className="ghost" disabled={!active} onClick={() => { setFilters(NO_FILTERS); setAssignedFilter(""); setAssignedTo(""); }}>Clear filters</button></div>
                      <label className="row"><span className="grow">Hide read messages</span><input type="checkbox" role="switch" checked={filters.hideRead} onChange={(e) => setFilters({ ...filters, hideRead: e.target.checked })} /></label>
                      <label className="row"><span className="grow">Hide chats handled by {AI_NAME}</span><input type="checkbox" role="switch" checked={filters.hideAi} onChange={(e) => setFilters({ ...filters, hideAi: e.target.checked })} /></label>
                      <label className="row"><span className="grow">Hide answered fans</span><input type="checkbox" role="switch" checked={filters.hideAnswered} onChange={(e) => setFilters({ ...filters, hideAnswered: e.target.checked })} /></label>
                      <label className="row"><span className="grow">Hide expired</span><input type="checkbox" role="switch" disabled title="Expired fans are not told apart yet" /></label>
                      <label className="row"><span className="grow">Hide creators and promos</span><input type="checkbox" role="switch" checked={filters.hideCreators} onChange={(e) => setFilters({ ...filters, hideCreators: e.target.checked })} /></label>
                      <label className="row"><span className="grow">Hide deleted fans</span><input type="checkbox" role="switch" disabled title="Deleted fans are not told apart yet" /></label>
                      <b>Assignment</b>
                      <div className="chips" role="group" aria-label="Assignment">
                        {[["", "All"], ["unassigned", "Unassigned"], ["me", "Assigned to me"], ["any", "Assigned"]].map(([v, label]) => <button key={v} type="button" className={assignedFilter === v ? "on" : ""} aria-pressed={assignedFilter === v} onClick={() => { setAssignedFilter(v as "" | "unassigned" | "me" | "any"); setAssignedTo(""); }}>{label}</button>)}
                      </div>
                      {canAssign && assignees.length > 0 && (
                        <label className="field"><span>Assigned to chatter</span>
                          <select value={assignedFilter === "user" ? assignedTo : ""} onChange={(e) => { const v = e.target.value; if (!v) { setAssignedFilter(""); setAssignedTo(""); } else { setAssignedFilter("user"); setAssignedTo(v); } }}>
                            <option value="">Any chatter</option>
                            {assignees.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                          </select>
                        </label>
                      )}
                      <b>Spend Range</b>
                      <input type="range" min="0" max={SPEND_TOP} step="50" aria-label="Spend from" value={Math.min(Number(filters.min) || 0, SPEND_TOP)} onChange={(e) => setFilters({ ...filters, min: e.target.value === "0" ? "" : e.target.value })} />
                      <div className="row"><span className="muted">$0</span><span className="grow" /><span className="muted">$1k</span><span className="grow" /><span className="muted">$2.5k</span><span className="grow" /><span className="muted">$5k+</span></div>
                      <div className="row">
                        <label className="grow">$<input type="number" min="0" inputMode="numeric" placeholder="Min" aria-label="Spend from ($)" value={filters.min} onChange={(e) => setFilters({ ...filters, min: e.target.value })} /></label>
                        <span>to</span>
                        <label className="grow">$<input type="number" min="0" inputMode="numeric" placeholder="Max" aria-label="to ($)" value={filters.max} onChange={(e) => setFilters({ ...filters, max: e.target.value })} /></label>
                      </div>
                      <b>Subscribed Within</b>
                      <div className="chips" role="group" aria-label="Subscribed within">{WITHIN.map(([v, label]) => <button key={v} type="button" className={filters.within === v ? "on" : ""} aria-pressed={filters.within === v} onClick={() => setFilters({ ...filters, within: v })}>{label}</button>)}</div>
                      <button type="button" className="primary" onClick={() => setPanel(null)}>Apply Filters</button>
                    </div>
                  )}
              </span>
              <span className="pop-wrap">
                <button className={`icon-btn${showSort ? " on" : ""}`} aria-label="Sort" aria-expanded={showSort} title="Sort" onClick={() => setPanel(showSort ? null : "sort")}><SortIcon /></button>
                {showSort && (
                  <div className="pop-menu" role="menu" aria-label="Sort">
                    <label className="row"><span className="grow">Show unread fans first</span><input type="checkbox" role="switch" checked={unreadFirst} onChange={(e) => setUnreadFirst(e.target.checked)} /></label>
                    <b>Sort by</b>
                    {SORTS.map(([k, label]) => <button key={k} type="button" role="menuitemradio" aria-checked={sort === k} className={sort === k ? "on" : ""} onClick={() => { setSort(k); setPanel(null); }}>{label}{sort === k && <CheckIcon />}</button>)}
                  </div>
                )}
              </span>
            </div>
            <div className="list-tabs" role="group" aria-label="Chats">
              {TABS.map(([key, label, title]) => <button key={key} className={`lpill${tab === key ? " on" : ""}`} aria-pressed={tab === key} title={title} onClick={() => setTab(key)}>{label}{key !== "all" && !!counts?.[key] && <span className="lpill-n">{count(counts[key])}</span>}</button>)}
              {(review || account.counts.pending > 0) && <button className={`lpill${review ? " on" : ""}`} aria-pressed={review} title="Drafts to approve, and sends that went wrong" onClick={() => setTab("review")}>To review{account.counts.pending > 0 && <span className="lpill-n">{account.counts.pending}</span>}</button>}
            </div>
          </div>
          <ImportStatus />
          {account.note && <div className="note">{account.note}</div>}
          {!account.aiEnabled && <div className="note">{AI_NAME} is off for this account. Turn it on in the {AI_NAME} tab, or for one chat with the switch at the top of that chat.</div>}
          <FlashNote />
          <div>
            {fans === null ? (
              <Loading />
            ) : shown.length ? (
              shown.map((f) => (
                <ChatRow key={f.fan_id} f={f} selected={segment === f.fan_id} aiEnabled={account.aiEnabled} minute={minute} />
              ))
            ) : fans.length || tab !== "all" ? (
              <div className="empty muted">No chats match.</div>
            ) : assignedFilter === "me" ? (
              <div className="empty muted">No chats are assigned to you.</div>
            ) : (
              <div className="empty">
                <b>No chats loaded yet.</b>
                <div className="muted mt8">Press Load chats to read your conversations from OFMAPI. Nothing is sent, and it uses some credits.</div>
                <div className="mt10"><button className="primary" disabled={busy} onClick={() => void sync()}>{busy ? "Syncing…" : "Load chats"}</button></div>
              </div>
            )}
          </div>
        </aside>
        <section className="detail">
          {segment ? <Conversation key={`${account.accountId}/${segment}`} fanId={segment} /> : <div className="empty-hero"><span aria-hidden="true"><ChatIcon /></span><b>No chat open</b><p>Pick a fan on the left to read the conversation.</p></div>}
        </section>
      </div>
    </InboxContext.Provider>
  );
}
