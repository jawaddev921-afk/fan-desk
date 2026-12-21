"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BellIcon, CalendarIcon, CheckIcon, ListIcon, UsersIcon } from "@/components/common/icons.tsx";
import { can, type TeamAlerts, type TeamLeaves } from "../types.ts";
import { useSession } from "./session.tsx";

type Task = { id: string; icon: ReactNode; count: number; label: string; hint: string; verb: string; anchor: string; tone: "bad" | "warn" };

/**
 * The top of the Work tab: what is waiting for this person, one card each, with the one button that does it. When nothing is, it says so.
 * Nothing here has to be read twice: a number, three words, a verb.
 */
export function TeamNeedsYou({ groups }: { groups: number }) {
  const { me, call, run } = useSession();
  const [tasks, setTasks] = useState<Task[] | null>(null);

  const load = useCallback(() => run(async () => {
    const [alerts, leaves] = await Promise.all([call<TeamAlerts>("GET", "/api/team/alerts"), call<TeamLeaves>("GET", "/api/team/leaves")]);
    const out: Task[] = [];
    const unread = alerts.items.filter((a) => !a.read);
    if (unread.length) out.push({ id: "late", icon: <BellIcon />, count: unread.length, label: unread.length === 1 ? "chat waited too long" : "chats waited too long", hint: "Shows the chats below. Nudge the chatter or give a chat to someone else.", verb: "Show them", anchor: "tm-alerts", tone: "bad" });
    if (can(me, "team.assign_creators")) {
      let unassigned = 0;
      for (const a of me?.accounts ?? []) unassigned += (await call<{ unassigned: number }>("GET", `/api/accounts/${encodeURIComponent(a.accountId)}/assignment`).catch(() => null))?.unassigned ?? 0;
      if (unassigned) out.push({ id: "hand", icon: <ListIcon />, count: unassigned, label: unassigned === 1 ? "chat has no chatter" : "chats have no chatter", hint: "Chats are given out through a group: pick one below and press Assign fan list.", verb: "Go to groups", anchor: "tm-groups", tone: "warn" });
      if (!groups) out.push({ id: "group", icon: <UsersIcon />, count: 0, label: "no chatter group yet", hint: "Groups are how chats get shared between chatters. Type a name below and press Create group.", verb: "Make a group", anchor: "tm-new-group", tone: "warn" });
    }
    const pending = leaves.manager ? leaves.items.filter((l) => l.status === "pending").length : 0;
    if (pending) out.push({ id: "leave", icon: <CalendarIcon />, count: pending, label: pending === 1 ? "time-off request" : "time-off requests", hint: "Shows the request below. Approve it or decline it with a reason.", verb: "Open request", anchor: "tm-leave", tone: "warn" });
    setTasks(out);
  }), [call, run, me, groups]);
  useEffect(() => { void load(); }, [load]);
  if (!tasks) return null;

  const go = (anchor: string) => {
    const el = document.getElementById(anchor);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    const card = el?.closest(".tm-card"); // the card lights up for a moment, so it is clear where the button took you
    if (card) { card.classList.add("tm-flash"); setTimeout(() => card.classList.remove("tm-flash"), 2000); }
    if (el instanceof HTMLInputElement) el.focus({ preventScroll: true });
  };

  if (tasks.length === 0) {
    return (
      <div className="tm-clear" role="status">
        <span className="tm-clear-icon" aria-hidden="true"><CheckIcon /></span>
        <div><b>All clear</b><span>Nothing is waiting for you.</span></div>
      </div>
    );
  }
  return (
    <ul className="tm-needs" aria-label="Waiting for you">
      {tasks.map((t) => (
        <li key={t.id} className={`tm-need tm-need-${t.tone}`}>
          <span className="tm-need-icon" aria-hidden="true">{t.icon}</span>
          <div className="tm-need-text">
            {t.count > 0 && <b className="tm-need-count">{t.count}</b>}
            <span>{t.label}</span>
            <small>{t.hint}</small>
          </div>
          <button type="button" className="tm-need-btn" onClick={() => go(t.anchor)}>{t.verb}</button>
        </li>
      ))}
    </ul>
  );
}
