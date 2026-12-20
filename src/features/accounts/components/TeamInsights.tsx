"use client";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/common/Avatar.tsx";
import { ChatIcon, CheckIcon, ChartIcon, ClockIcon, FolderIcon, LinkIcon, PlusIcon, ShieldIcon, SparkIcon, TrashIcon, UserIcon } from "@/components/common/icons.tsx";
import { Loading } from "@/components/common/Loading.tsx";
import { ago } from "@/lib/client/format.ts";
import { can, type TeamActivityItem, type TeamPerformanceRow } from "../types.ts";
import { useSession } from "./session.tsx";

/** Chatter performance and the activity log: each shows only when the viewer holds its permission. */
export function TeamInsights() {
  const { me } = useSession();
  return (
    <>
      {can(me, "team.dashboard_analytics") && <Performance />}
      {can(me, "workspace.view_activity_log") && <ActivityLog />}
    </>
  );
}

function useLoaded<T>(path: string, pick: (r: never) => T) {
  const { call, run } = useSession();
  const [data, setData] = useState<T | null>(null);
  useEffect(() => { void run(async () => { setData(pick(await call("GET", path) as never)); }); }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  return data;
}

function Performance() {
  const rows = useLoaded<TeamPerformanceRow[]>("/api/team/performance", (r: { rows: TeamPerformanceRow[] }) => r.rows);
  const total = (k: "sent7" | "sent30" | "assigned") => (rows ?? []).reduce((n, r) => n + r[k], 0);
  const most = Math.max(1, ...(rows ?? []).map((r) => r.sent7));
  const sorted = [...(rows ?? [])].sort((a, b) => b.sent7 - a.sent7 || b.sent30 - a.sent30 || a.name.localeCompare(b.name));
  return (
    <section className="tm-card" aria-labelledby="tm-perf-title">
      <div className="tm-card-head tm-card-title">
        <span className="tm-group-icon" aria-hidden="true"><ChartIcon /></span>
        <div>
          <h3 id="tm-perf-title">Chatter performance</h3>
          <p>Replies each member sent in the last 7 and 30 days, and the chats assigned to them.</p>
        </div>
      </div>
      {!rows ? <Loading /> : rows.length === 0 ? (
        <div className="tm-empty"><b>No active members yet.</b><span>Approve a member and their numbers show up here.</span></div>
      ) : (
        <>
          <dl className="tm-numbers">
            <div><dt>Replies, last 7 days</dt><dd>{total("sent7")}</dd></div>
            <div><dt>Replies, last 30 days</dt><dd>{total("sent30")}</dd></div>
            <div><dt>Chats held by the team</dt><dd>{total("assigned")}</dd></div>
            <div><dt>Active members</dt><dd>{rows.length}</dd></div>
          </dl>
          <div className="tm-table-wrap">
            <table className="tm-table tm-perf">
              <thead><tr><th scope="col">Member</th><th scope="col">Replies, 7 days</th><th scope="col" className="tm-count">30 days</th><th scope="col" className="tm-count">Chats held</th></tr></thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.userId}>
                    <td><span className="tm-person"><Avatar name={r.name} id={String(r.userId)} /><span className="tm-person-text"><b>{r.name}</b><small>{r.role}</small></span></span></td>
                    <td><span className="tm-bar"><span className="tm-bar-track" aria-hidden="true"><progress max={most} value={r.sent7} /></span><span className="tm-count">{r.sent7}</span></span></td>
                    <td className="tm-count">{r.sent30}</td>
                    <td className="tm-count">{r.assigned}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** One icon per kind of change: a person joining, a role, the invite link, a removal. */
const ICONS: Record<string, (action: string) => React.ReactNode> = {
  member: (a) => (a.endsWith("removed") ? <TrashIcon /> : a.endsWith("approved") || a.endsWith("restored") ? <CheckIcon /> : a.endsWith("requested") ? <PlusIcon /> : <UserIcon />),
  role: () => <ShieldIcon />,
  invite: () => <LinkIcon />,
  jazz: () => <SparkIcon />, // someone taught Jazz something
  library: () => <FolderIcon />,
  chat: () => <ChatIcon />, // a chat taken over
};

function ActivityLog() {
  const items = useLoaded<TeamActivityItem[]>("/api/team/activity", (r: { items: TeamActivityItem[] }) => r.items);
  return (
    <section className="tm-card" aria-labelledby="tm-activity-title">
      <div className="tm-card-head tm-card-title">
        <span className="tm-group-icon" aria-hidden="true"><ClockIcon /></span>
        <div>
          <h3 id="tm-activity-title">Activity log</h3>
          <p>Who changed members, roles and the invite link. The latest 100 changes.</p>
        </div>
      </div>
      {!items ? <Loading /> : items.length === 0 ? (
        <div className="tm-empty"><b>Nothing yet.</b><span>Approving a member or editing a role is recorded here.</span></div>
      ) : (
        <ul className="tm-activity">
          {items.map((i) => (
            <li key={i.id}><span className={`tm-activity-ic ${i.action.endsWith("removed") || i.action.endsWith("deleted") ? "bad" : ""}`} aria-hidden="true">{ICONS[i.action.split(".")[0] ?? ""]?.(i.action) ?? <UserIcon />}</span><span className="tm-activity-text"><b>{i.actor ?? "Jazz"}</b> {i.detail}</span>{i.severity !== "info" && <span className={`tm-sev tm-sev-${i.severity}`}>{i.severity}</span>}<time dateTime={new Date(i.at).toISOString()} title={new Date(i.at).toLocaleString()}>{ago(i.at)} ago</time></li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A member's own numbers (what a manager sees for everyone, a member sees for themselves). */
export function MyNumbers() {
  const stats = useLoaded<{ sent7: number; sent30: number; assigned: number }>("/api/team/stats", (r: { sent7: number; sent30: number; assigned: number }) => r);
  return (
    <section className="tm-card" aria-labelledby="tm-mine-title">
      <div className="tm-card-head tm-card-title">
        <span className="tm-group-icon" aria-hidden="true"><ChartIcon /></span>
        <div>
          <h3 id="tm-mine-title">Your numbers</h3>
          <p>Replies you sent and the chats you hold right now.</p>
        </div>
      </div>
      {!stats ? <Loading /> : (
        <dl className="tm-numbers">
          <div><dt>Sent, last 7 days</dt><dd>{stats.sent7}</dd></div>
          <div><dt>Sent, last 30 days</dt><dd>{stats.sent30}</dd></div>
          <div><dt>Chats you hold</dt><dd>{stats.assigned}</dd></div>
        </dl>
      )}
    </section>
  );
}
