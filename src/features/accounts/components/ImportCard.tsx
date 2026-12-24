"use client";
import { useEffect, useRef } from "react";
import { enc } from "@/lib/client/api.ts";
import { useSession } from "./session.tsx";
import { can } from "../types.ts";

type Sample = { at: number; value: number };

/** About how long a count that grows steadily still needs: from what it did in the last few minutes (null until there is enough to tell). */
function useEta(value: number, total: number | null, running: boolean): string | null {
  const samples = useRef<Sample[]>([]);
  const now = Date.now();
  if (running) {
    const last = samples.current.at(-1);
    if (!last || last.value !== value) samples.current = [...samples.current.filter((s) => now - s.at < 10 * 60_000), { at: now, value }];
  } else samples.current = [];
  const first = samples.current[0];
  const last = samples.current.at(-1);
  if (!running || !total || !first || !last || last.at - first.at < 90_000 || last.value <= first.value) return null;
  const perMs = (last.value - first.value) / (last.at - first.at);
  const minutes = Math.max(1, Math.round((total - value) / perMs / 60_000));
  return minutes < 90 ? `about ${minutes} min left` : `about ${Math.round(minutes / 6) / 10} h left`;
}

function Row({ title, state, done, total, note }: { title: string; state: string; done: number; total: number | null; note?: string | null }) {
  return (
    <div className="import-row">
      <div className="row">
        <b className="grow">{title}</b>
        <span className="muted">{state}</span>
      </div>
      {total ? <progress value={Math.min(done, total)} max={total} aria-label={`${title}: ${done} of ${total}`} /> : null}
      <div className="muted">{total ? `${done.toLocaleString()} of ${total.toLocaleString()}` : done.toLocaleString()}{note ? `, ${note}` : ""}</div>
    </div>
  );
}

/** Every background import of the selected account in one place: chats, the fan roster, spend and the safety guard. It refreshes itself while anything runs. */
export function ImportCard() {
  const { me, account, call, refreshMe } = useSession();
  const running = account ? account.sync.status === "running" || account.roster.status === "running" || account.payments.status === "running" || account.counts.spendRead < account.counts.fans : false;
  const waiting = account?.importGuard.pausedUntil != null; // nothing moves: look only now and then
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { if (!document.hidden) void refreshMe().catch(() => {}); }, waiting ? 60_000 : 4000);
    return () => clearInterval(t);
  }, [running, waiting, refreshMe]);
  const rosterEta = useEta(account?.roster.count ?? 0, account?.roster.total ?? null, account?.roster.status === "running");
  const spendEta = useEta(account?.counts.spendRead ?? 0, account?.counts.fans ?? null, !!account && account.counts.spendRead < account.counts.fans && account.sync.status !== "running");
  if (!account) return null;
  if (me?.role === "chatter" && !can(me, "team.add_remove_creators")) return null;

  const { sync, roster, counts, payments, importGuard: g } = account;
  const paused = g.pausedUntil != null;
  const chatState = paused ? "paused" : sync.status === "running" ? "reading" : sync.status === "failed" ? "stopped" : counts.read < counts.total ? "waiting" : "done";
  const rosterState = paused ? "paused" : roster.status === "running" ? "reading" : roster.status === "failed" ? "stopped" : roster.status === "done" ? "done" : "waiting";
  const payState = paused ? "paused" : payments.status === "running" ? (sync.status === "running" ? "after the chats" : "reading") : payments.status === "failed" ? "stopped" : payments.status === "done" ? "done" : "waiting";
  const spendState = paused ? "paused" : counts.spendRead >= counts.fans ? "done" : sync.status === "running" ? "after the chats" : "reading";
  const act = (action: "pause" | "resume") => void call("POST", `/api/accounts/${enc(account.accountId)}/import`, { action }).then(() => refreshMe());

  return (
    <div className="card import-card">
      <div className="row">
        <h2 className="grow">Import</h2>
        {paused ? <button onClick={() => act("resume")}>Resume</button> : running ? <button className="ghost" onClick={() => act("pause")}>Pause</button> : null}
      </div>
      <Row title="Chats" state={chatState} done={counts.read} total={counts.total} note={`${sync.messages.toLocaleString()} messages read in this round. Long chats come last and take the most time`} />
      <Row title="All fans" state={rosterState} done={roster.count} total={roster.total ?? (roster.status === "done" ? roster.count : null)} note={rosterEta} />
      <Row title="Spend" state={spendState} done={counts.spendRead} total={counts.fans} note={spendEta} />
      <Row title="Payments (tips and purchases)" state={payState} done={payments.count} total={null} note="every tip and purchase, read from OnlyFans after the chats" />
      <Row title="Today's calls" state={paused ? "paused" : "safe pace"} done={g.callsToday} total={g.dailyCalls} note={paused ? g.reason : "the import goes slowly on purpose, so the account stays safe"} />
      {sync.status === "failed" && <div className="note warn">The chat import stopped: {sync.error ?? "an error"}</div>}
    </div>
  );
}
