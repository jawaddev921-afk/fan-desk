"use client";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BellIcon } from "@/components/common/icons.tsx";
import { Loading } from "@/components/common/Loading.tsx";
import { ago } from "@/lib/client/format.ts";
import { can, type TeamAlert, type TeamAlerts as Alerts, type TeamReplyTarget } from "../types.ts";
import { MoveChatsDialog } from "./MoveChatsDialog.tsx";
import { useSession } from "./session.tsx";

const WHO = ["Help asked", "Team Manager", "Supervisor", "Owner", "Reminder", "Note", "Handed to you"]; // 0 asked for help, 1 to 3 the ladder, 4 a reminder, 5 a chatter's note for the Account Manager, 6 a chat given to a chatter

const LADDER = /^(.*) has waited (\d+) minutes? for a reply\.$/; // "<fan> has waited 305 minutes for a reply."
const REMIND = /^(.*) is waiting for your reply \((\d+) minutes?\)\.$/; // "<fan> is waiting for your reply (6 minutes)."

/**
 * Chats that waited too long. Whoever hears about one acts on the person below them: a chatter answers, a Team Manager nudges the chatter or
 * hands the chat to another chatter, a Supervisor nudges the Team Manager. Nobody answers a chat that is not theirs.
 */
export function TeamAlerts({ chatters = [] }: { chatters?: { id: number; label: string }[] }) {
  const { me, call, run, setFlash } = useSession();
  const mayAssign = can(me, "team.assign_creators"); // a manager; a chatter has no use for the controls below
  const role = me?.role === "owner" ? "Owner" : (me?.team.role ?? "");
  const nudgeTo = role === "Team Manager" ? "chatter" : role === "Supervisor" || role === "Owner" ? "manager" : null;
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [target, setTarget] = useState<TeamReplyTarget | null>(null);
  const [minutes, setMinutes] = useState("10");
  const [handing, setHanding] = useState<TeamAlert | null>(null); // the alert whose chat is being given to another chatter

  const load = useCallback(() => run(async () => {
    const [a, t] = await Promise.all([call<Alerts>("GET", "/api/team/alerts"), call<TeamReplyTarget>("GET", "/api/team/settings")]);
    setAlerts(a);
    setTarget(t);
    setMinutes(String(t.minutes));
  }), [call, run]);
  useEffect(() => { void load(); }, [load]);
  if (!alerts || !target) return <Loading />;

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      try { await call("PUT", "/api/team/settings", { minutes: Number(minutes) }); setFlash({ kind: "ok", text: "Reply target saved." }); } finally { await load(); }
    });
  };
  const readAll = () => void run(async () => { await call("POST", "/api/team/alerts/read"); await load(); });
  const nudge = (a: TeamAlert) => void run(async () => {
    await call("POST", "/api/team/nudge", { accountId: a.accountId, fanId: a.fanId, to: nudgeTo });
    setFlash({ kind: "ok", text: nudgeTo === "chatter" ? "Nudged. The chatter was told." : "Nudged. The Team Manager was told." });
  });
  const give = (a: TeamAlert, to: number | null) => run(async () => {
    try { await call("PATCH", `/api/accounts/${encodeURIComponent(a.accountId)}/fans/${encodeURIComponent(a.fanId)}`, { assignedUserId: to }); setFlash({ kind: "ok", text: to === null ? "Back in the queue." : "Given to the chatter." }); } finally { await load(); }
  });

  // someone asking for help is a person, not a timer: those rows sit on top, apart from the chats that only waited
  const help = alerts.items.filter((a) => a.level === 0);
  const waiting = alerts.items.filter((a) => a.level !== 0);
  const renderRow = (a: TeamAlert) => {
            const m = LADDER.exec(a.text) ?? REMIND.exec(a.text);
            const mins = m ? Number(m[2]) : 0;
            return (
              <li key={a.id} className={`tm-leave${a.read ? "" : " is-away"}`}>
                <div className="tm-leave-main">
                  {m ? <b className={`tm-wait${a.level >= 2 && a.level <= 3 ? " tm-wait-late" : ""}`} title={`Waiting ${mins} minutes`}>{mins >= 120 ? `${Math.round(mins / 60)} h` : `${mins} min`}</b> : <span className={`tm-sev ${a.level === 0 ? "" : "tm-sev-important"}`}>{WHO[a.level] ?? "Alert"}</span>}
                  <b className="tm-alert-who">{m ? m[1] : a.text}</b>
                  {mayAssign && <span className={`tm-held${a.heldBy ? "" : " is-nobody"}`}>{a.heldBy ? `held by ${a.heldBy}` : "nobody holds it"}</span>}
                  <span className="tm-muted-text">{a.accountName}, {ago(a.at)} ago</span>
                </div>
                <div className="tm-leave-actions">
                  {!mayAssign && <Link className="tm-need-btn tm-small" href={`/inbox/${encodeURIComponent(a.fanId)}`}>{a.level === 5 || a.level === 6 ? "Open chat" : "Answer"}</Link>}
                  {mayAssign && nudgeTo && <button type="button" className="tm-need-btn tm-small" disabled={nudgeTo === "chatter" && !a.heldBy} title={nudgeTo === "chatter" && !a.heldBy ? "Nobody holds this chat: give it to a chatter" : undefined} onClick={() => nudge(a)}>{nudgeTo === "chatter" ? "Nudge chatter" : "Nudge Team Manager"}</button>}
                  {mayAssign && <button type="button" className="tm-ghost-btn" onClick={() => setHanding(a)}>Reassign</button>}
                  {mayAssign && <Link className="tm-ghost-btn" href={`/inbox/${encodeURIComponent(a.fanId)}`}>Open chat</Link>}
                </div>
              </li>
            );
  };

  return (
    <section className="tm-card" id="tm-alerts" aria-labelledby="tm-alerts-title">
      <div className="tm-card-head tm-card-title">
        <span className="tm-group-icon" aria-hidden="true"><BellIcon /></span>
        <div className="grow">
          <h3 id="tm-alerts-title">{mayAssign ? "Chats waiting too long" : "For you"}</h3>
          <p>{mayAssign ? "Not answered within the reply target: the chatter is reminded first, then the Team Manager is told, the Supervisor after twice as long, the Owner after four times." : "Chats waiting for your reply, and notes chatters left for you."}</p>
        </div>
        {mayAssign && (
          <form className="tm-target" onSubmit={save}>
            <label htmlFor="tm-target-min">Reply target</label>
            <input id="tm-target-min" type="number" min={1} max={240} value={minutes} disabled={!target.canEdit} onChange={(e) => setMinutes(e.target.value)} aria-describedby="tm-target-unit" />
            <span id="tm-target-unit" className="tm-muted-text">min</span>
            {target.canEdit && <button type="submit" className="tm-grad" disabled={Number(minutes) === target.minutes}>Save</button>}
          </form>
        )}
      </div>
      {alerts.unread > 0 && <div className="tm-alerts-bar"><span>{alerts.unread} unread</span><button type="button" onClick={readAll}>Mark all as read</button></div>}

      {alerts.items.length === 0 ? (
        <div className="tm-empty"><b>{mayAssign ? "Nothing is waiting too long." : "Nothing is waiting for you."}</b><span>{mayAssign ? "When a chat is, it shows here and on the Team tab." : "A reminder or a note for you shows here and on the Team tab."}</span></div>
      ) : (
        <>
          {help.length > 0 && (
            <>
              <h4 id="tm-help" className="tm-alerts-sub">Asked for help</h4>
              <ul className="tm-leaves tm-alerts-list">{help.map(renderRow)}</ul>
            </>
          )}
          {waiting.length > 0 && (
            <>
              {help.length > 0 && <h4 className="tm-alerts-sub">Waiting too long</h4>}
              <ul className="tm-leaves tm-alerts-list">{waiting.map(renderRow)}</ul>
            </>
          )}
        </>
      )}
      {handing && (
        <MoveChatsDialog
          title="Give this chat to a chatter"
          intro={<>{handing.heldBy ? `It is with ${handing.heldBy} now.` : "Nobody holds it."} The chatter you pick gets it and answers it.</>}
          confirmLabel="Give chat"
          label="Give this chat to"
          candidates={chatters.filter((c) => c.id !== handing.heldById)}
          onCancel={() => setHanding(null)}
          onConfirm={(to) => { const h = handing; setHanding(null); void give(h, to); }}
        />
      )}
    </section>
  );
}
