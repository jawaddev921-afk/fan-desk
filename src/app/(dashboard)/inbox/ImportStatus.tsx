"use client";
import { useSession } from "@/features/accounts/components/session.tsx";
import { can } from "@/features/accounts/types.ts";
import { useSync } from "@/features/inbox/components/useSync.tsx";
import { enc } from "@/lib/client/api.ts";

const FOR_GOOD = 5 * 365 * 86_400_000; // "paused until you resume it" is stored as a date far away

function Bar({ label, done, total }: { label: string; done: number; total: number | null }) {
  return (
    <div className="imp-row">
      <span className="imp-label">{label}</span>
      {total ? <progress className="imp-bar" value={Math.min(done, total)} max={total} aria-label={label} /> : <span className="imp-bar imp-bar-open" />}
      <span className="imp-count">{done.toLocaleString()}{total ? ` / ${total.toLocaleString()}` : ""}</span>
    </div>
  );
}

/** The background import of the open account in one small card: one state (importing, paused or stopped), how far the chats and the fans are, and the one button that fits. Gone when everything is read. */
export function ImportStatus() {
  const { me, account, call, refreshMe } = useSession();
  const { sync, busy } = useSync();
  if (!account || !can(me, "team.add_remove_creators")) return null; // a chatter can do nothing about the import
  const { importGuard: g, counts, roster } = account;
  const paused = !!g.pausedUntil;
  const chats = account.sync.status === "running" || counts.read < counts.total;
  const fans = roster.status === "running";
  const reading = account.sync.status === "running" || fans;
  const stopped = account.sync.status === "failed" && !paused;
  if (!chats && !fans && !paused && !stopped) return null;

  const act = (action: "pause" | "resume") => call("POST", `/api/accounts/${enc(account.accountId)}/import`, { action }).then(() => refreshMe());
  const until = g.pausedUntil && g.pausedUntil < Date.now() + FOR_GOOD ? ` until ${new Date(g.pausedUntil).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : "";
  const state = paused ? { tone: "warn", chip: "Paused", text: `${g.reason ?? "To keep the account safe"}${until}`.replace(/\.$/, ""), button: <button className="primary" disabled={busy} onClick={() => void act("resume")}>Resume</button> }
    : stopped ? { tone: "warn", chip: "Stopped", text: /paused by you/i.test(account.sync.error ?? "") ? "It was paused" : (account.sync.error ?? "An error").replace(/\.$/, ""), button: <button className="primary" disabled={busy} onClick={() => void sync()}>{busy ? "Syncing…" : "Sync again"}</button> }
    : { tone: "", chip: reading ? "Importing" : "Waiting", text: reading ? "Reading slowly to keep the account safe" : "The import goes on by itself", button: <button disabled={busy} onClick={() => void act("pause")}>Pause</button> };

  return (
    <div className={`imp${state.tone ? ` imp-${state.tone}` : ""}`} role="status">
      <div className="imp-head">
        <b className="imp-chip">{state.chip}</b>
        <span className="imp-text">{state.text}</span>
        {state.button}
      </div>
      {chats && <Bar label="Chats" done={counts.read} total={counts.total} />}
      {fans && <Bar label="All fans" done={roster.count} total={roster.total} />}
      <div className="imp-foot">
        <span>Today&apos;s calls: {g.callsToday.toLocaleString()} of {g.dailyCalls.toLocaleString()}</span>
        <details>
          <summary>Why so slow?</summary>
          <p>Every chat is read from its first message, a few at a time, so OnlyFans never sees a burst. A long chat takes a few minutes, and the import starts again by itself until all are read. Fan Lists and Super Mass use the fans once they are read, also the ones who never wrote.</p>
        </details>
      </div>
    </div>
  );
}
