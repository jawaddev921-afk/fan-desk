"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useDialogs } from "@/components/common/Dialogs.tsx";
import { CalendarIcon } from "@/components/common/icons.tsx";
import { Loading } from "@/components/common/Loading.tsx";
import type { TeamLeave, TeamLeaves } from "../types.ts";
import { MoveChatsDialog } from "./MoveChatsDialog.tsx";
import { useSession } from "./session.tsx";

const fmt = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const startOfDay = (v: string) => new Date(`${v}T00:00:00`).getTime();
const endOfDay = (v: string) => new Date(`${v}T23:59:59`).getTime();
const today = () => new Date().toLocaleDateString("sv"); // yyyy-mm-dd, in the person's own time zone

/**
 * Time off. A member asks for a period; a manager approves or declines it (and may mark someone away without a request).
 * Someone away now is left out when chats are handed out, and a manager can hand the chats they still hold to someone else.
 * `members`: the people a manager may pick (managers only).
 */
export function TeamTimeOff({ members = [] }: { members?: { id: number; label: string; takesChats: boolean }[] }) {
  const { me, call, run, setFlash } = useSession();
  const { prompt } = useDialogs();
  const [data, setData] = useState<TeamLeaves | null>(null);
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [reason, setReason] = useState("");
  const [who, setWho] = useState("me");
  const [moving, setMoving] = useState<TeamLeave | null>(null);

  const load = useCallback(() => run(async () => { setData(await call<TeamLeaves>("GET", "/api/team/leaves")); }), [call, run]);
  useEffect(() => { void load(); }, [load]);
  if (!data) return <Loading />;

  const isOwner = me?.role === "owner";
  const others = members.filter((m) => m.id !== me?.userId);
  const target = isOwner && who === "me" ? String(others[0]?.id ?? "") : who; // an owner always picks a member
  const act = (l: TeamLeave, body: Record<string, unknown>, done: string) => run(async () => {
    try { await call("PATCH", `/api/team/leaves/${l.id}`, body); setFlash({ kind: "ok", text: done }); } finally { await load(); }
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      try {
        await call("POST", "/api/team/leaves", { startsAt: startOfDay(from), endsAt: endOfDay(to), reason, ...(target !== "me" ? { userId: Number(target) } : {}) });
        setFlash({ kind: "ok", text: target === "me" ? "Asked. A manager will decide." : "Marked away." });
        setReason("");
      } finally { await load(); }
    });
  };
  const decline = async (l: TeamLeave) => {
    const note = await prompt(`Why is ${l.name}'s time off declined?`);
    if (note?.trim()) await act(l, { action: "decline", note }, "Declined.");
  };

  const rank = (l: TeamLeave) => (l.status === "pending" ? 0 : l.away ? 1 : 2);
  const items = [...data.items].filter((l) => l.status !== "cancelled").sort((a, b) => rank(a) - rank(b) || a.startsAt - b.startsAt);
  const canAsk = isOwner ? others.length > 0 : true; // the owner does not ask for time off: they mark a member away

  return (
    <section className="tm-card" id="tm-leave" aria-labelledby="tm-leave-title">
      <div className="tm-card-head tm-card-title">
        <span className="tm-group-icon" aria-hidden="true"><CalendarIcon /></span>
        <div>
          <h3 id="tm-leave-title">Time off</h3>
          <p>{data.manager ? "Requests wait here for a decision. Someone who is away gets no new chats." : "Ask for time off. A manager decides, and you see the answer here."}</p>
        </div>
      </div>

      {canAsk && (
        <details className="tm-leave-new">
          <summary className="tm-need-btn tm-small">{data.manager ? "Mark someone away" : "Ask for time off"}</summary>
        <form className="tm-leave-form" onSubmit={submit}>
          {data.manager && others.length > 0 && (
            <label className="tm-field"><span>For</span>
              <select value={target} onChange={(e) => setWho(e.target.value)}>
                {!isOwner && <option value="me">Me (ask for approval)</option>}
                {others.map((m) => <option key={m.id} value={m.id}>{m.label} (mark away now)</option>)}
              </select>
            </label>
          )}
          <label className="tm-field"><span>From</span><input type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} /></label>
          <label className="tm-field"><span>To</span><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="tm-field grow"><span>Reason (optional)</span><input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></label>
          <button type="submit" className="tm-grad">{target === "me" ? "Ask for time off" : "Mark away"}</button>
        </form>
        </details>
      )}

      {items.length === 0 ? (
        <div className="tm-empty"><b>No time off right now.</b><span>{data.manager ? "Requests and who is away show up here." : "Your requests show up here."}</span></div>
      ) : (
        <ul className="tm-leaves">
          {items.map((l) => {
            const mine = l.userId === me?.userId;
            return (
              <li key={l.id} className={`tm-leave tm-leave-${l.status}${l.away ? " is-away" : ""}`}>
                <div className="tm-leave-main">
                  <b>{l.name}</b>
                  <span className={`tm-sev tm-leave-chip ${l.away ? "tm-sev-important" : ""}`}>{l.away ? "Away now" : l.status}</span>
                  <span className="tm-muted-text">{fmt(l.startsAt)} to {fmt(l.endsAt)}{l.reason ? `, ${l.reason}` : ""}</span>
                  {l.status === "declined" && l.note && <span className="tm-muted-text">Declined: {l.note}</span>}
                  {l.status === "pending" && data.manager && l.others > 0 && <span className="tm-leave-warn">{l.others} of {data.chatters} chatters are already away then.</span>}
                  {l.away && data.manager && l.chats > 0 && <span className="tm-leave-warn">Still holds {l.chats} chat{l.chats === 1 ? "" : "s"}.</span>}
                </div>
                <div className="tm-leave-actions">
                  {l.status === "pending" && data.manager && !mine && (
                    <>
                      <button type="button" className="tm-grad" onClick={() => void act(l, { action: "approve" }, "Approved.")}>Approve</button>
                      <button type="button" onClick={() => void decline(l)}>Decline</button>
                    </>
                  )}
                  {l.away && data.manager && l.chats > 0 && <button type="button" onClick={() => setMoving(l)}>Move their chats</button>}
                  {((mine && l.status === "pending") || ((mine || data.manager) && l.status === "approved")) && <button type="button" onClick={() => void act(l, { action: "cancel" }, "Cancelled.")}>Cancel</button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {moving && (
        <MoveChatsDialog
          title={`${moving.name} is away`}
          intro={<>{moving.name} still holds <b>{moving.chats}</b> chat{moving.chats === 1 ? "" : "s"}. Where should they go while they are away?</>}
          confirmLabel="Move chats"
          footnote="They stay in their chatter groups. Chats that arrive later are not given to them while they are away."
          candidates={members.filter((m) => m.takesChats && m.id !== moving.userId && !data.items.some((x) => x.away && x.userId === m.id)).map((m) => ({ id: m.id, label: m.label }))}
          onCancel={() => setMoving(null)}
          onConfirm={(target) => { const l = moving; setMoving(null); void act(l, { action: "move_chats", to: target }, "Chats moved."); }}
        />
      )}
    </section>
  );
}
