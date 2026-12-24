"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { BellIcon, ChatIcon, CheckIcon, UserIcon, WarnIcon } from "@/components/common/icons.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { ago } from "@/lib/client/format.ts";
import { enc, keepSame } from "@/lib/client/api.ts";
import { inboxLink } from "./FanListItem.tsx";
import { AI_NAME } from "@/config/ai.ts";
import type { NotificationView } from "../types.ts";
import { Loading } from "@/components/common/Loading.tsx";

const TABS = [["all", "All"], ["jazz", AI_NAME], ["sales", "Sales"], ["subs", "Subscribers"], ["super", "Super Fans"]] as const;
type Tab = (typeof TABS)[number][0];
const DAY = 24 * 60 * 60 * 1000;

const groupLabel = (at: number) => {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (at >= startOfToday) return "Today";
  if (at >= startOfToday - DAY) return "Yesterday";
  return new Date(at).toLocaleDateString(undefined, { month: "long", year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};
const Icon = ({ kind }: { kind: NotificationView["kind"] }) => (kind === "subscriber" ? <UserIcon /> : kind === "escalation" ? <WarnIcon /> : <CheckIcon />);

/**
 * The bell (SuperCreator's "Notifications for ..."): sales and tips, new subscribers, and the chats a person took over with the reason.
 * Tabs: All / Jazz / Sales / Subscribers / Super Fans. "Mark all as read" is kept in this browser.
 */
export function NotificationsBell({ open, onToggle, onClose, accountId, accountName, superFanIds }: { open: boolean; onToggle: () => void; onClose: () => void; accountId: string; accountName: string; superFanIds: Set<string> }) {
  const { call } = useSession();
  const key = `fan-desk:bell-read:${accountId}`;
  const [tab, setTab] = useState<Tab>("all");
  const [items, setItems] = useState<NotificationView[] | null>(null);
  const [readAt, setReadAt] = useState(0);

  useEffect(() => { setReadAt(Number(window.localStorage.getItem(key)) || 0); }, [key]);
  useEffect(() => {
    let live = true;
    const load = () => void call<NotificationView[]>("GET", `/api/accounts/${enc(accountId)}/notifications`).then((n) => live && setItems(keepSame<NotificationView[] | null>(n))).catch(() => {});
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [accountId, call]);

  const unread = (items ?? []).filter((n) => n.at > readAt).length;
  const shown = (items ?? []).filter((n) => tab === "all" || (tab === "jazz" && n.kind === "escalation") || (tab === "sales" && (n.kind === "sale" || n.kind === "tip")) || (tab === "subs" && n.kind === "subscriber") || (tab === "super" && superFanIds.has(n.fanId)));
  const groups = shown.reduce<{ label: string; rows: NotificationView[] }[]>((out, n) => {
    const label = groupLabel(n.at);
    if (out.at(-1)?.label === label) out.at(-1)!.rows.push(n);
    else out.push({ label, rows: [n] });
    return out;
  }, []);
  const markAll = () => { const now = Date.now(); window.localStorage.setItem(key, String(now)); setReadAt(now); };

  return (
    <span className="bell-wrap">
      <button type="button" className={`icon-btn bell${open ? " on" : ""}`} aria-label="Notifications" aria-expanded={open} title="Notifications" onClick={onToggle}>
        <BellIcon />{unread > 0 && <span className="bell-n">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="notif-pop" role="dialog" aria-label="Notifications">
          <div className="notif-head"><span>Notifications for <b>{accountName}</b></span><button type="button" className="ghost" onClick={markAll}>Mark all as read</button></div>
          <div className="notif-tabs" role="tablist">{TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{label}</button>)}</div>
          <div className="notif-list">
            {items === null ? <Loading /> : groups.length ? groups.map((g) => (
              <section key={g.label}>
                <h4>{g.label}</h4>
                <ul>
                  {g.rows.map((n) => (
                    <li key={n.id} className={n.at > readAt ? "new" : ""}>
                      <span className={`notif-ic k-${n.kind}`}><Icon kind={n.kind} /></span>
                      <span className="notif-text"><b>{n.title}</b><small className="muted">{n.line}</small></span>
                      <time title={new Date(n.at).toLocaleString()}>{n.at ? ago(n.at) : ""}</time>
                      <Link className="icon-btn" {...inboxLink(`/inbox/${enc(n.fanId)}`)} aria-label={`Open the chat with ${n.name}`} title="Open chat" onClick={onClose}><ChatIcon /></Link>
                      {n.at > readAt && <i className="unread-dot" aria-label="Unread" />}
                    </li>
                  ))}
                </ul>
              </section>
            )) : <p className="muted">Nothing here yet.</p>}
          </div>
        </div>
      )}
    </span>
  );
}
