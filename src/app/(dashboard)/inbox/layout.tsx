"use client";
import { Loading } from "@/components/common/Loading.tsx";
import Link from "next/link";
import { CheckIcon, FilterIcon, PlusIcon, SearchIcon, SendIcon, SortIcon } from "@/components/common/icons.tsx";
import { useSelectedLayoutSegment } from "next/navigation";
import { AI_NAME } from "@/config/ai.ts";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AccountSelect } from "@/features/accounts/components/AccountSelect.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { can } from "@/features/accounts/types.ts";
import { FanListItem } from "@/features/inbox/components/FanListItem.tsx";
import { NotificationsBell } from "@/features/inbox/components/NotificationsBell.tsx";
import { previewOf } from "@/features/inbox/schema.ts";
import { useSync, useSyncState } from "@/features/inbox/components/useSync.tsx";
import type { FanRow } from "@/features/inbox/types.ts";
import { enc } from "@/lib/client/api.ts";
import { FlashNote } from "@/components/common/FlashNote.tsx";
import { SetupCard } from "../SetupCard.tsx";
import { InboxContext } from "./inbox-context.tsx";

const TIERS = [["hot", "Hot"], ["warm", "Warm"], ["cold", "Cold"]] as const;
const SORTS = [["recent", "Newest First"], ["oldest", "Oldest First"], ["spend", "Top Spenders"], ["least", "Least Spent"], ["newest_fans", "Newest Fans"], ["oldest_fans", "Oldest Fans"]] as const;
type Sort = (typeof SORTS)[number][0];
const SUPER_FAN_SPEND = 200; // "Super Fans" here = fans who spent $200 or more
const WITHIN = [["", "All"], ["0.0417", "1h"], ["0.5", "12h"], ["1", "1d"], ["7", "7d"], ["30", "30d"], ["90", "90d"], ["365", "1y"]] as const;
type Filters = { min: string; max: string; within: string; hideAi: boolean; hideRead: boolean; hideAnswered: boolean };
const NO_FILTERS: Filters = { min: "", max: "", within: "", hideAi: false, hideRead: false, hideAnswered: false };
const SPEND_TOP = 5000;
const DAY = 24 * 60 * 60 * 1000;

// The list stays mounted while the right side changes between /inbox (nothing chosen) and /inbox/<fan>.
export default function InboxLayout({ children }: { children: ReactNode }) {
  const { account, me, call, refreshMe } = useSession();
  const { lastSync } = useSyncState();
  const segment = useSelectedLayoutSegment(); // the fan id when a conversation is open
  const { sync, busy } = useSync();
  const [tier, setTier] = useState("");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [assignedFilter, setAssignedFilter] = useState<"" | "unassigned" | "me" | "any" | "user">("");
  const [assignedTo, setAssignedTo] = useState("");
  const [panel, setPanel] = useState<null | "filters" | "sort" | "bell">(null); // one panel open at a time
  const showFilters = panel === "filters";
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<"all" | "unread" | "super" | "unassigned" | "overdue">("all");
  const [sort, setSort] = useState<Sort>("recent");
  const [unreadFirst, setUnreadFirst] = useState(false);
  const showSort = panel === "sort";
  const [tiersOpen, setTiersOpen] = useState(false);
  const active = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS) || assignedFilter !== "" || assignedTo !== "";
  const [fans, setFans] = useState<FanRow[] | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const accountId = account?.accountId;
  const canAssign = !!me && (me.role === "owner" || can(me, "team.assign_creators"));
  const [selectMode, setSelectMode] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [assignees, setAssignees] = useState<{ id: number; name: string }[]>([]);
  const [groups, setGroups] = useState<{ id: number; name: string; member_ids: number[] }[]>([]);
  const [assignTo, setAssignTo] = useState("");
  const [assignGroup, setAssignGroup] = useState("");
  const [assignSummary, setAssignSummary] = useState<{ name: string; id: number | null; count: number }[] | null>(null);
  const [countRows, setCountRows] = useState<FanRow[] | null>(null);
  const [mineOnly, setMineOnly] = useState(false);
  const [skipAssigned, setSkipAssigned] = useState(true);
  const [lastAssign, setLastAssign] = useState<{ fanIds: string[]; prev: Record<string, number | null> } | null>(null);
  const [previewAction, setPreviewAction] = useState<{ kind: "one" | "even" | "group"; fanIds: string[]; targetId: number | null; targetName: string; memberIds: number[]; memberNames: {id:number;name:string}[] } | null>(null);
  const [previewScope, setPreviewScope] = useState<string>("skip");

  useEffect(() => {
    if (!me) return;
    // Chatters (no assign permission) default to seeing only their assigned chats.
    if (me.role !== "owner" && !can(me, "team.assign_creators")) setMineOnly(true);
  }, [me]);

  useEffect(() => {
    if (!canAssign) return;
    void call<{ members: { user_id: number; name: string; email: string; status: string; role: string; permissions: string[] }[]; groups?: { id: number; name: string; member_ids: number[] }[] }>("GET", "/api/team")
      .then((t) => {
        const eligible = t.members.filter((m) => m.status === "active" && !["Owner", "Supervisor", "Team Manager", "Account Manager"].includes(m.role) && m.permissions.includes("inbox.view"));
        setAssignees(eligible.map((m) => ({ id: m.user_id, name: m.name || m.email })));
        setGroups((t.groups ?? []).map((g) => ({ id: g.id, name: g.name, member_ids: g.member_ids.filter((id) => eligible.some((m) => m.user_id === id)) })));
      })
      .catch(() => { setAssignees([]); setGroups([]); });
  }, [canAssign, call]);

  const togglePick = (id: string) => setPicked((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  useEffect(() => {
    if (!accountId) return;
    let live = true;
    const load = () => {
      const p = new URLSearchParams({ sort, ...(search.trim() && { q: search.trim() }), ...(unreadFirst && { unreadFirst: "1" }), ...(tier && { tier }), ...(filters.min && { min: filters.min }), ...(filters.max && { max: filters.max }), ...(filters.within && { within: filters.within }), ...(filters.hideAi && { hideAi: "1" }) });
      if (mineOnly) p.set("assigned", "me");
      else if (assignedFilter === "user" && assignedTo) p.set("assignedTo", assignedTo);
      else if (assignedFilter) p.set("assigned", assignedFilter);
      void call<FanRow[]>("GET", `/api/accounts/${enc(accountId)}/fans?${p}`)
        .then((f) => live && setFans(f))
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
  }, [accountId, tier, filters, sort, unreadFirst, search, version, lastSync?.at, assignedFilter, assignedTo, call]);

  // Counts for manager view (unfiltered by assignment).
  useEffect(() => {
    if (!accountId || !canAssign) { setCountRows(null); return; }
    let live = true;
    const p = new URLSearchParams({ sort, ...(search.trim() && { q: search.trim() }), ...(unreadFirst && { unreadFirst: "1" }), ...(tier && { tier }), ...(filters.min && { min: filters.min }), ...(filters.max && { max: filters.max }), ...(filters.within && { within: filters.within }), ...(filters.hideAi && { hideAi: "1" }) });
    void call<FanRow[]>("GET", `/api/accounts/${enc(accountId)}/fans?${p}`)
      .then((f) => live && setCountRows(f))
      .catch(() => {});
    return () => { live = false; };
  }, [accountId, canAssign, sort, unreadFirst, search, tier, filters, version, lastSync?.at, call]);

  // A click anywhere outside the open panel (or Esc) closes it.
  useEffect(() => {
    if (!panel) return;
    const away = (e: MouseEvent) => { if (!(e.target as Element).closest?.(".pop-wrap, .bell-wrap")) setPanel(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPanel(null); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [panel]);

  const value = useMemo(() => ({ reload }), [reload]);

  // While the first import or the fan roster runs in the background, keep its progress fresh (the chat list reloads itself every few seconds).
  const importing = account?.sync.status === "running" || account?.roster.status === "running";
  useEffect(() => {
    if (!importing) return;
    const t = setInterval(() => void refreshMe().catch(() => {}), 4000);
    return () => clearInterval(t);
  }, [importing, refreshMe]);

  // A key without an account (or a first run): show the checklist with the button for the next step instead of a dead end.
  if (!account) return <div className="page"><FlashNote /><SetupCard /></div>;

  const unread = (fans ?? []).filter((f) => f.unread).length;
  const shown = (fans ?? [])
    .filter((f) => (tab === "unread" ? f.unread : tab === "super" ? f.total_spend >= SUPER_FAN_SPEND : tab === "unassigned" ? !f.assigned_user_id : tab === "overdue" ? (f.unread && !!f.last_message_at && f.last_message_at < Date.now() - 30 * 60 * 1000) : true))
    .filter((f) => !(filters.hideRead || filters.hideAnswered) || f.unread) // we only know whether his last message is unanswered: that is both "read" and "answered" here
    .filter((f) => !search.trim() || `${f.name ?? ""} ${f.username ?? ""} ${f.nickname ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <InboxContext.Provider value={value}>
      <div className={`inbox${segment ? " has-fan" : ""}`}>
        <aside>
          <div className="toolbar">
            <div className="row"><Link href="/communications/super-mass" className="super-mass grow"><SendIcon /> New Super Mass</Link><NotificationsBell open={panel === "bell"} onToggle={() => setPanel(panel === "bell" ? null : "bell")} onClose={() => setPanel(null)} accountId={account.accountId} accountName={account.displayName ?? account.accountId} superFanIds={new Set((fans ?? []).filter((f) => f.total_spend >= SUPER_FAN_SPEND).map((f) => f.fan_id))} /></div>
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
                      <label className="row"><span className="grow">Hide creators</span><input type="checkbox" role="switch" disabled title="Other creators are not told apart yet" /></label>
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
              <button className={`lpill${tab === "all" ? " on" : ""}`} aria-pressed={tab === "all"} onClick={() => setTab("all")}>All</button>
              <button className={`lpill${tab === "unread" ? " on" : ""}`} aria-pressed={tab === "unread"} title="Chats where his last message has no answer yet" onClick={() => setTab("unread")}>Unread{unread > 0 && <span className="lpill-n">{unread}</span>}</button>
              <button className={`lpill${tab === "unassigned" ? " on" : ""}`} aria-pressed={tab === "unassigned"} title="Chats with no chatter assigned" onClick={() => setTab("unassigned")}>Unassigned</button>
              <button className={`lpill${tab === "overdue" ? " on" : ""}`} aria-pressed={tab === "overdue"} title="Unread chats waiting more than 30 minutes" onClick={() => setTab("overdue")}>Overdue</button>
              <button className={`lpill${tab === "super" ? " on" : ""}`} aria-pressed={tab === "super"} title={`Fans who spent $${SUPER_FAN_SPEND} or more`} onClick={() => setTab("super")}>Super Fans</button>
              <button className={`lpill${mineOnly ? " on" : ""}`} aria-pressed={mineOnly} title="Show only chats assigned to me" onClick={() => { setMineOnly((v) => !v); if (!mineOnly) { setAssignedFilter(""); setAssignedTo(""); } }}>My chats</button>
              <button className={`lpill plus${tier ? " on" : ""}`} aria-label="More: by temperature" aria-expanded={tiersOpen} title="By temperature (hot, warm, cold)" onClick={() => setTiersOpen((v) => !v)}><PlusIcon /></button>
              {tiersOpen && TIERS.map(([value, label]) => <button key={value} className={`lpill${tier === value ? " on" : ""}`} aria-pressed={tier === value} onClick={() => setTier(tier === value ? "" : value)}>{label}</button>)}
            </div>
          </div>
          {(account.sync.status === "running" || account.counts.read < account.counts.total) && (
            <div className="note">Reading every chat from its first message in the background: {account.counts.read.toLocaleString()} of {account.counts.total.toLocaleString()} chats done. A long chat takes a few minutes; it starts again by itself until all are read.</div>
          )}
          {account.importGuard.pausedUntil && (
            <div className="note warn">Import paused{account.importGuard.pausedUntil > Date.now() + 5 * 365 * 86_400_000 ? "" : ` until ${new Date(account.importGuard.pausedUntil).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}`}: {account.importGuard.reason ?? "to keep the account safe"} <button className="ghost" disabled={busy} onClick={() => void call("POST", `/api/accounts/${enc(account.accountId)}/import`, { action: "resume" }).then(() => refreshMe())}>Resume now</button></div>
          )}
          {(account.sync.status === "running" || account.roster.status === "running") && !account.importGuard.pausedUntil && (
            <div className="note">Importing slowly to keep the account safe: {account.importGuard.callsToday.toLocaleString()} of {account.importGuard.dailyCalls.toLocaleString()} calls used today. <button className="ghost" disabled={busy} onClick={() => void call("POST", `/api/accounts/${enc(account.accountId)}/import`, { action: "pause" }).then(() => refreshMe())}>Pause import</button></div>
          )}
          {account.roster.status === "running" && (
            <div className="note">Reading all your fans in the background (also the ones who never wrote): {account.roster.count.toLocaleString()}{account.roster.total ? ` of ${account.roster.total.toLocaleString()}` : ""} so far. Fan Lists and Super Mass use them once they are read.</div>
          )}
          {account.sync.status === "failed" && <div className="note">The import stopped: {account.sync.error ?? "an error"}. <button className="ghost" disabled={busy} onClick={() => void sync()}>{busy ? "Syncing…" : "Sync again"}</button></div>}
          {account.note && <div className="note">{account.note}</div>}
          {!account.aiEnabled && <div className="note">AI is OFF for this account. Turn it on in the {AI_NAME} tab.</div>}
          <FlashNote />
          {canAssign && fans && fans.length > 0 && (() => {
            const base = countRows ?? fans ?? [];
            const unassigned = base.filter((f) => !f.assigned_user_id).length;
            const counts = assignees.map((a) => ({ ...a, count: base.filter((f) => f.assigned_user_id === a.id).length }));
            return (
            <div className="note bulk-assign-bar">
              {!selectMode ? (
                <>
                  <button className="ghost" onClick={() => { setSelectMode(true); setPicked(new Set()); setAssignSummary(null); }}>Select chats</button>
                  <span className="muted">Unassigned: {unassigned}</span>
                  {counts.filter((c) => c.count > 0).slice(0, 4).map((c) => (
                    <button key={c.id} type="button" className="ghost tm-count-pill" onClick={() => { setAssignedFilter("user"); setAssignedTo(String(c.id)); }}>
                      {c.name}: {c.count}
                    </button>
                  ))}
                </>
              ) : (
                <>
                  <span className="muted">{picked.size} selected</span>
                  {(() => { const a = (fans ?? []).filter((f) => picked.has(f.fan_id) && f.assigned_user_id != null).length; return a > 0 ? <span className="muted">{a} already assigned</span> : null; })()}
                  <label className="row" style={{gap:6}}><input type="checkbox" checked={skipAssigned} onChange={(e) => setSkipAssigned(e.target.checked)} /><span className="muted">Skip already assigned</span></label>
                  <button className="ghost" onClick={() => setPicked(new Set(shown.map((f) => f.fan_id)))}>Select shown</button>
                  <button className="ghost" onClick={() => setPicked(new Set(shown.filter((f) => !f.assigned_user_id).map((f) => f.fan_id)))}>Select unassigned</button>
                  <button className="ghost" onClick={() => setPicked(new Set())}>Clear</button>
                  <select aria-label="Assign to" value={assignTo} onChange={(e) => setAssignTo(e.target.value)}>
                    <option value="">Unassigned</option>
                    {assignees.map((a) => <option key={a.id} value={a.id}>{a.name} ({counts.find((c) => c.id === a.id)?.count ?? 0})</option>)}
                  </select>
                  <button className="primary" disabled={picked.size === 0} onClick={() => {
                    const ids = [...picked];
                    const target = assignTo ? assignees.find((a) => a.id === Number(assignTo)) : null;
                    setPreviewScope("skip"); setPreviewAction({ kind: "one", fanIds: ids, targetId: assignTo ? Number(assignTo) : null, targetName: target?.name ?? "Unassigned", memberIds: target ? [target.id] : [], memberNames: target ? [target] : [] });
                  }}>Assign</button>
                  <button className="ghost" disabled={picked.size === 0 || assignees.length === 0} title="Split selected chats evenly across active team members" onClick={() => {
                    const ids = [...picked];
                    setPreviewScope("skip"); setPreviewAction({ kind: "even", fanIds: ids, targetId: null, targetName: "All chatters", memberIds: assignees.map((a) => a.id), memberNames: assignees });
                  }}>Distribute evenly</button>
                  {groups.length > 0 && (
                    <>
                      <select aria-label="Group" value={assignGroup} onChange={(e) => setAssignGroup(e.target.value)}>
                        <option value="">Pick group…</option>
                        {groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.member_ids.length})</option>)}
                      </select>
                      <button className="ghost" disabled={picked.size === 0 || !assignGroup} title="Distribute selected chats across members of this group" onClick={() => {
                        const g = groups.find((x) => x.id === Number(assignGroup));
                        if (!g || g.member_ids.length === 0) return;
                        const ids = [...picked];
                        const members = g.member_ids.map((id) => assignees.find((a) => a.id === id)).filter(Boolean) as {id:number;name:string}[];
                        setPreviewScope("skip"); setPreviewAction({ kind: "group", fanIds: ids, targetId: null, targetName: g.name, memberIds: g.member_ids, memberNames: members });
                      }}>Distribute to group</button>
                    </>
                  )}
                  <button className="ghost" onClick={() => { setSelectMode(false); setPicked(new Set()); }}>Cancel</button>
                </>
              )}
            </div>
            );
          })()}
          {assignSummary && (
            <div className="note bulk-assign-bar">
              <b>Assigned:</b>
              {assignSummary.map((s) => (
                <button key={`${s.id}-${s.name}`} type="button" className="ghost tm-count-pill" onClick={() => { if (s.id) { setAssignedFilter("user"); setAssignedTo(String(s.id)); } else { setAssignedFilter("unassigned"); setAssignedTo(""); } }}>
                  {s.name}: {s.count}
                </button>
              ))}
              {lastAssign && (
                <button className="ghost" onClick={() => void (async () => {
                  if (!accountId || !lastAssign) return;
                  const entries = Object.entries(lastAssign.prev);
                  const byTarget = new Map<string, string[]>();
                  for (const [fanId, uid] of entries) {
                    const k = uid == null ? "null" : String(uid);
                    byTarget.set(k, [...(byTarget.get(k) ?? []), fanId]);
                  }
                  for (const [k, fanIds] of byTarget) {
                    await call("POST", `/api/accounts/${enc(accountId)}/fans/assign`, { fanIds, assignedUserId: k === "null" ? null : Number(k), onlyUnassigned: false });
                  }
                  setAssignSummary(null);
                  setLastAssign(null);
                  reload();
                })()}>Undo last assign</button>
              )}
              <button className="ghost" onClick={() => setAssignSummary(null)}>Dismiss</button>
            </div>
          )}
          {previewAction && (() => {
            const rows = (fans ?? []).filter((f) => previewAction.fanIds.includes(f.fan_id));
            const already = rows.filter((f) => f.assigned_user_id != null).length;
            const targetRows = previewScope === "skip" ? rows.filter((f) => f.assigned_user_id == null) : previewScope === "all" ? rows : rows.filter((f) => String(f.assigned_user_id ?? "") === previewScope);
            const n = previewAction.memberNames.length || 1;
            const plan = previewAction.kind === "one"
              ? [{ name: previewAction.targetName, id: previewAction.targetId, count: targetRows.length }]
              : previewAction.memberNames.map((m, i) => ({ name: m.name, id: m.id as number | null, count: Math.floor(targetRows.length / n) + (i < targetRows.length % n ? 1 : 0) })).filter((x) => x.count > 0);
            return (
              <div className="tm-modal-overlay" role="dialog" aria-modal="true" aria-label="Assignment preview">
                <div className="tm-modal tm-modal-solid">
                  <div className="tm-modal-head">
                    <h3>Assignment preview</h3>
                    <button type="button" className="ghost" aria-label="Close" onClick={() => setPreviewAction(null)}>Close</button>
                  </div>
                  <p className="tm-muted-text">{previewAction.fanIds.length} selected · {already} already assigned · {previewAction.fanIds.length - targetRows.length} will be skipped</p>
                  <label className="field" style={{margin:"8px 0"}}><span>Apply to</span>
                    <select value={previewScope} onChange={(e) => setPreviewScope(e.target.value)}>
                      <option value="skip">Only unassigned (recommended)</option>
                      <option value="all">All selected (reassign)</option>
                      {assignees.map((a) => <option key={a.id} value={String(a.id)}>Only chats assigned to {a.name}</option>)}
                    </select>
                  </label>
                  <div className="tm-chips" style={{margin:"10px 0"}}>
                    {plan.map((p) => <span key={`${p.id}-${p.name}`} className="tm-chip">{p.name}: {p.count}</span>)}
                    {plan.length === 0 && <span className="tm-muted-text">Nothing will change.</span>}
                  </div>
                  <div className="tm-modal-actions">
                    <button type="button" className="tm-outline-btn" onClick={() => setPreviewAction(null)}>Cancel</button>
                    <button type="button" className="tm-primary" disabled={targetRows.length === 0} onClick={() => void (async () => {
                      if (!accountId) return;
                      const ids = targetRows.map((f) => f.fan_id);
                      const selectedRows = (fans ?? []).filter((f) => ids.includes(f.fan_id));
                      const prev: Record<string, number | null> = {};
                      for (const r of selectedRows) prev[r.fan_id] = r.assigned_user_id ?? null;
                      const body = previewAction.kind === "one"
                        ? { fanIds: ids, assignedUserId: previewAction.targetId, onlyUnassigned: false }
                        : { fanIds: ids, assignToUserIds: previewAction.memberIds, onlyUnassigned: false };
                      const res = await call<{ count: number; skipped?: number }>("POST", `/api/accounts/${enc(accountId)}/fans/assign`, body);
                      setLastAssign({ fanIds: ids, prev });
                      const total = res.count ?? 0;
                      const members = previewAction.kind === "one" ? [{ id: previewAction.targetId, name: previewAction.targetName }] : previewAction.memberNames;
                      const nn = members.length || 1;
                      const summary: { name: string; id: number | null; count: number }[] = previewAction.kind === "one"
                        ? [{ name: previewAction.targetName, id: previewAction.targetId, count: total }]
                        : members.map((m, i) => ({ name: m.name, id: m.id, count: Math.floor(total / nn) + (i < total % nn ? 1 : 0) })).filter((x) => x.count > 0);
                      if (previewAction.fanIds.length - ids.length > 0) summary.push({ name: "Skipped", id: null, count: previewAction.fanIds.length - ids.length });
                      setAssignSummary(summary);
                      setPreviewAction(null);
                      setPicked(new Set());
                      setSelectMode(false);
                      reload();
                    })()}>Confirm assign</button>
                  </div>
                </div>
              </div>
            );
          })()}
          <div>
            {fans === null ? (
              <Loading />
            ) : shown.length ? (
              shown.map((f) => (
                <div key={f.fan_id} className={selectMode ? "fan-pick-row" : undefined}>
                  {selectMode && <input type="checkbox" aria-label={`Select ${f.name || f.username || f.fan_id}`} checked={picked.has(f.fan_id)} onChange={() => togglePick(f.fan_id)} />}
                  {selectMode ? (
                    <div className="fan-pick-body" onClick={() => togglePick(f.fan_id)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") togglePick(f.fan_id); }}>
                      <FanListItem
                        fan={f}
                        selected={picked.has(f.fan_id)}
                        summary={previewOf(f.last_text) || f.ai_summary || ""}
                        unread={f.unread}
                        tags={
                          <>
                            {f.pending > 0 && <span className="tag need">{f.pending} to review</span>}
                            {f.mode === "human" && <span className="tag human">with a human</span>}
                            {f.remind_at != null && f.remind_at <= Date.now() && <span className="tag need">Reminder</span>}
                            {f.last_paid_at != null && Date.now() - f.last_paid_at < 2 * DAY && <span className="tag ai">Hot buyer</span>}
                            {f.subscribed_at != null && Date.now() - f.subscribed_at < 7 * DAY && <span className="tag ai">New subscriber</span>}
                          </>
                        }
                      />
                    </div>
                  ) : (
                    <FanListItem
                      fan={f}
                      selected={segment === f.fan_id}
                      summary={previewOf(f.last_text) || f.ai_summary || ""}
                      unread={f.unread}
                      tags={
                        <>
                          {f.pending > 0 && <span className="tag need">{f.pending} to review</span>}
                          {f.mode === "human" && <span className="tag human">with a human</span>}
                          {f.remind_at != null && f.remind_at <= Date.now() && <span className="tag need">Reminder</span>}
                          {f.last_paid_at != null && Date.now() - f.last_paid_at < 2 * DAY && <span className="tag ai">Hot buyer</span>}
                          {f.subscribed_at != null && Date.now() - f.subscribed_at < 7 * DAY && <span className="tag ai">New subscriber</span>}
                        </>
                      }
                    />
                  )}
                </div>
              ))
            ) : fans.length ? (
              <div className="empty muted">No chats match.</div>
            ) : (
              <div className="empty">
                <b>No chats loaded yet.</b>
                <div className="muted mt8">Press Load chats to read your conversations from OFMAPI. Nothing is sent, and it uses some credits.</div>
                <div className="mt10"><button className="primary" disabled={busy} onClick={() => void sync()}>{busy ? "Syncing…" : "Load chats"}</button></div>
              </div>
            )}
          </div>
        </aside>
        <section className="detail">{children}</section>
      </div>
    </InboxContext.Provider>
  );
}
