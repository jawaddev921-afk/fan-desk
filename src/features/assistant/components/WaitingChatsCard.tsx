"use client";
import { useEffect, useState } from "react";
import { AI_NAME } from "@/config/ai.ts";
import { enc } from "@/lib/client/api.ts";
import { useSession } from "@/features/accounts/components/session.tsx";
import type { WaitingChatsView } from "../types.ts";
import { Loading } from "@/components/common/Loading.tsx";
import { Select } from "@/components/common/Select.tsx";

const COUNTS = ["10", "25", "50", "200"].map((n) => ({ value: n, label: `${n} drafts` }));

/** Fans who wrote before Jazz was on and never got an answer: those of the last 30 days get a draft by themselves, older ones a batch at a time. */
export function WaitingChatsCard() {
  const { account, call, run } = useSession();
  const url = account && `/api/accounts/${enc(account.accountId)}/waiting-chats`;
  const [w, setW] = useState<WaitingChatsView | null>(null);
  const [denied, setDenied] = useState(false); // only who may change Jazz's settings sees this card
  const [days, setDays] = useState("90");
  const [count, setCount] = useState("10");
  const [busy, setBusy] = useState(false);
  const writing = !!w?.left;

  useEffect(() => {
    if (!url) return;
    let live = true;
    const load = () => call<WaitingChatsView>("GET", url).then((v) => live && setW(v)).catch(() => live && setDenied(true));
    void load();
    const t = writing ? setInterval(() => { if (!document.hidden) void load(); }, 10_000) : undefined;
    return () => { live = false; clearInterval(t); };
  }, [url, call, writing]);

  if (denied || !url) return null;
  const start = async () => {
    setBusy(true);
    await run(async () => setW(await call<WaitingChatsView>("POST", url, { days: Number(days), count: Number(count) })));
    setBusy(false);
  };
  const n = w ? { "90": w.d90, "0": w.all }[days]! : 0;
  const older = w ? w.all - w.d30 : 0;
  return (
    <div className="card">
      <h2>Waiting chats</h2>
      {!w ? <Loading /> : (
        <>
          <p className="muted">{`While "Handle chats with AI" is on, fans who wrote in the last 30 days and got no answer get a draft by themselves, the biggest spenders first. Nothing is sent until a person approves it.`}</p>
          {writing && <p>{AI_NAME} is writing. {w.left} to go. The drafts are in the Inbox under &ldquo;To review&rdquo;.</p>}
          {older === 0 ? !writing && <p className="muted">Nobody else is waiting.</p> : (
            <>
              <p className="muted">{older} more wrote longer ago. {AI_NAME} writes to them only when you ask.</p>
              <div className="row">
                <Select ariaLabel="Who wrote in" value={days} onChange={setDays} options={[["90", "the last 90 days", w.d90], ["0", "any time", w.all]].map(([v, label, k]) => ({ value: String(v), label: `Wrote in ${label} (${k})` }))} />
                <Select ariaLabel="How many now" value={count} onChange={setCount} options={COUNTS} />
                <button type="button" className="primary" disabled={busy || !account?.aiEnabled || n === 0} title={account?.aiEnabled ? undefined : `Switch "Handle chats with AI" on in the Creator tab first`} onClick={() => void start()}>Write drafts</button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
