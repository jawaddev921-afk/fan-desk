"use client";
import { useState } from "react";
import { MoveChatsDialog } from "@/features/accounts/components/MoveChatsDialog.tsx";
import { PresenceTag } from "@/features/accounts/components/presence.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { enc } from "@/lib/client/api.ts";

/**
 * What a manager sees where a chatter has the reply box. Chatters answer chats; a manager manages the chatters: see who holds it, nudge the person
 * below, give the chat to another chatter, or (a Supervisor or the Owner, in an emergency) take it over, which is logged.
 */
export function ManagerStrip({ accountId, fanId, base, holder, holderId, canAssign, canTakeOver, nudgeTo, onChanged }: {
  accountId: string;
  fanId: string;
  base: string;
  holder: string | null;
  holderId: number | null;
  canAssign: boolean;
  canTakeOver: boolean;
  nudgeTo: "chatter" | "manager" | null;
  onChanged: () => Promise<void> | void;
}) {
  const { call, run, setFlash } = useSession();
  const [history, setHistory] = useState<{ id: number; at: number; from_name: string | null; to_name: string | null; by_name: string | null }[] | null>(null);
  const [chatters, setChatters] = useState<{ id: number; label: string }[] | null>(null);

  const openGive = () => void run(async () => {
    const r = await call<{ by: { id: number; name: string }[] }>("GET", `/api/accounts/${enc(accountId)}/assignment`);
    setChatters(r.by.filter((c) => c.id !== holderId).map((c) => ({ id: c.id, label: c.name })));
  });
  const give = (to: number | null) => run(async () => {
    await call("PATCH", base, { assignedUserId: to });
    setFlash({ kind: "ok", text: to === null ? "Back in the queue." : "Given to the chatter." });
    await onChanged();
  });
  const showHistory = () => void run(async () => {
    setHistory((await call<{ events: NonNullable<typeof history> }>("GET", `${base}/assignments`)).events);
  });
  const nudge = () => void run(async () => {
    await call("POST", "/api/team/nudge", { accountId, fanId, to: nudgeTo });
    setFlash({ kind: "ok", text: nudgeTo === "chatter" ? "Nudged. The chatter was told." : "Nudged. The Team Manager was told." });
  });
  const takeOver = () => void run(async () => {
    await call("POST", `${base}/take-over`);
    setFlash({ kind: "ok", text: "You took this chat over. It is logged." });
    await onChanged();
  });

  return (
    <div className="manager-strip">
      <div className="ms-text">
        <b>{holder ? `This chat is with ${holder}` : "Nobody holds this chat"}</b>
        {holderId !== null && <PresenceTag userId={holderId} />}
        <span>Chatters answer chats. You manage them.</span>
      </div>
      <div className="ms-actions">
        {canAssign && nudgeTo && <button type="button" className="primary" disabled={nudgeTo === "chatter" && !holder} title={nudgeTo === "chatter" && !holder ? "Nobody holds this chat: give it to a chatter" : undefined} onClick={nudge}>{nudgeTo === "chatter" ? "Nudge chatter" : "Nudge Team Manager"}</button>}
        {canAssign && <button type="button" onClick={openGive}>{holder ? "Reassign" : "Give to a chatter"}</button>}
        <button type="button" onClick={showHistory}>History</button>
        {canTakeOver && <button type="button" onClick={takeOver} title="Emergency: the chat becomes yours and the log says so">Take over</button>}
      </div>
      {history && (
        <ul className="muted">
          {history.length === 0 && <li>No changes yet.</li>}
          {history.map((e) => <li key={e.id}>{new Date(e.at).toLocaleString()}: {e.from_name ?? "Queue"} to {e.to_name ?? "Queue"}{e.by_name ? `, by ${e.by_name}` : ""}</li>)}
        </ul>
      )}
      {chatters && (
        <MoveChatsDialog
          title="Give this chat to a chatter"
          intro={<>{holder ? `It is with ${holder} now.` : "Nobody holds it."} The chatter you pick gets it and answers it.</>}
          confirmLabel="Give chat"
          label="Give this chat to"
          candidates={chatters}
          onCancel={() => setChatters(null)}
          onConfirm={(to) => { setChatters(null); void give(to); }}
        />
      )}
    </div>
  );
}
