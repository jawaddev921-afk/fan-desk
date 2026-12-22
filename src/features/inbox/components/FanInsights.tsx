"use client";
import { useDialogs } from "@/components/common/Dialogs.tsx";
import { useState } from "react";
import { AI_NAME } from "@/config/ai.ts";
import { SparkIcon } from "@/components/common/icons.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import type { FactView } from "../types.ts";

/**
 * The inside of Insights (SuperCreator's layout): a card to fill it with AI, Preferences and Notes each with "+ Add". A person adds and removes them; "Fill with AI" reads the chat.
 * Jazz reads them before it answers. Used in the right-hand panel and, on a narrow screen, folded above the chat.
 */
/** "Fill with Jazz" (the AI reads the chat) and "Find notes" (rules over what the fan said, no AI, free). */
export function FillActions({ base, changed, compact }: { base: string; changed: () => Promise<void> | void; compact?: boolean }) {
  const { call, run, setFlash, me } = useSession();
  const canJazz = me?.team.permissions.includes("jazz.use") ?? false;
  const [busy, setBusy] = useState<"" | "ai" | "quick">("");
  const go = (kind: "ai" | "quick") => void run(async () => {
    setBusy(kind);
    try {
      const r = await call<{ added: number }>("POST", `${base}/facts/${kind === "ai" ? "fill" : "quick"}`);
      setFlash({ kind: "ok", text: r.added ? `Noted ${r.added} thing(s) about him.` : kind === "ai" ? "Nothing new to note from this chat." : "No new notes found in what he wrote." });
      await changed();
    } finally { setBusy(""); }
  });
  if (!canJazz) return null;
  return (
    <span className={`fill-actions${compact ? " compact" : ""}`}>
      <button className="fill-btn" disabled={!!busy} title={`${AI_NAME} reads the chat and notes what he likes (needs an AI key)`} onClick={() => go("ai")}><SparkIcon /> {busy === "ai" ? "Reading…" : `Fill with ${AI_NAME}`}</button>
      <button className="fill-btn quiet" disabled={!!busy} title="Finds what he said about his job, place, family, budget and more. No AI, nothing guessed." onClick={() => go("quick")}>{busy === "quick" ? "Looking…" : "Find notes"}</button>
    </span>
  );
}

export function InsightsBody({ facts, base, changed, hideFill }: { facts: FactView[]; base: string; changed: () => Promise<void> | void; hideFill?: boolean }) {
  const { confirm } = useDialogs();
  const { call, run, setFlash, me } = useSession();
  const canNotes = me?.team.permissions.includes("inbox.notes") ?? false;
  const [adding, setAdding] = useState<"" | "preference" | "note">("");
  const [tell, setTell] = useState(false); // also pass this note to the Account Manager
  const [label, setLabel] = useState("");
  const [text, setText] = useState("");
  const [all, setAll] = useState(false); // "Show all" of what Jazz found
  const mine = facts.filter((f) => f.kind === "preference" && f.source === "manual");
  const found = facts.filter((f) => f.kind === "preference" && f.source === "ai");
  const notes = facts.filter((f) => f.kind === "note");
  const added = (f: FactView) => (f.created_at ? `Added ${new Date(f.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "");
  const remove = (f: FactView) => void run(async () => { if (!(await confirm(`Delete "${f.text}"?`))) return; await call("DELETE", `${base}/facts/${f.id}`); await changed(); });
  const form = (kind: "preference" | "note") => (
    <form
      className="add-form"
      onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await call<{ told?: number }>("POST", `${base}/facts`, { kind, label: kind === "note" ? label : undefined, text, tellAccountManager: tell }); if (tell) setFlash({ kind: "ok", text: r.told ? "Noted. The Account Manager was told." : "Noted. There is no Account Manager to tell yet." }); setText(""); setLabel(""); setTell(false); setAdding(""); await changed(); }); }}
    >
      {kind === "note" && <input aria-label="Label" placeholder="Label (Pets)" maxLength={30} value={label} onChange={(e) => setLabel(e.target.value)} />}
      <input autoFocus aria-label={kind === "note" ? "Note" : "Something he likes"} placeholder={kind === "note" ? "A dog called Moose" : "feet, voice notes"} maxLength={200} required value={text} onChange={(e) => setText(e.target.value)} />
      <label className="check-line"><input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} /> Tell the Account Manager (so Jazz learns it)</label>
      <button className="primary" type="submit">Add</button>
      <button className="ghost" type="button" onClick={() => setAdding("")}>Cancel</button>
    </form>
  );

  return (
    <div className="insights-body">
      {!hideFill && <FillActions base={base} changed={changed} compact />}
      <section>
        <div className="sec-head"><h3>Preferences</h3>{canNotes && <button className="link" onClick={() => setAdding(adding === "preference" ? "" : "preference")}>+ Add preference</button>}</div>
        {adding === "preference" && form("preference")}
        {mine.length ? (
          <div className="chips">
            {mine.map((f) => <span className="chip" key={f.id}>{f.text}{canNotes && <button className="ghost chip-x" aria-label={`Remove ${f.text}`} onClick={() => remove(f)}>×</button>}</span>)}
          </div>
        ) : !found.length && <div className="muted">No preferences yet</div>}
      </section>
      {found.length > 0 && (
        <section>
          <div className="sec-head"><h3>Found by {AI_NAME} in the chat</h3></div>
          <div className="chips">
            {(all ? found : found.slice(0, 6)).map((f) => <span className="chip ai" key={f.id}><SparkIcon />{f.text}{canNotes && <button className="ghost chip-x" aria-label={`Remove ${f.text}`} onClick={() => remove(f)}>×</button>}</span>)}
          </div>
          {found.length > 6 && <button className="link" onClick={() => setAll(!all)}>{all ? "Show less" : `Show all (${found.length})`}</button>}
        </section>
      )}
      <section className="notes-card">
        <div className="sec-head"><h3>Notes</h3>{canNotes && <button className="link" onClick={() => setAdding(adding === "note" ? "" : "note")}>+ Add note</button>}</div>
        {notes.some((f) => f.source === "ai") && <div className="muted insights-sub">Filled by {AI_NAME} from the chat</div>}
        {adding === "note" && form("note")}
        {notes.length ? (
          <ul className="note-list">
            {notes.map((f) => (
              <li className="fact" key={f.id}>
                <div className="grow">
                  <div>{f.source === "ai" && <SparkIcon />}{f.label && <b>{f.label}: </b>}{f.text}</div>
                  {added(f) && <small className="muted">{added(f)}</small>}
                </div>
                {canNotes && <button className="ghost chip-x" aria-label={`Remove note ${f.text}`} onClick={() => remove(f)}>×</button>}
              </li>
            ))}
          </ul>
        ) : <div className="muted">No notes yet</div>}
      </section>
    </div>
  );
}

/** What is known about this fan, folded away (narrow screens; wide screens have the right-hand panel). */
export function FanInsights(p: { facts: FactView[]; base: string; changed: () => Promise<void> | void }) {
  return (
    <details className="insights insights-inline" open={p.facts.length > 0}>
      <summary>Insights{p.facts.length ? ` (${p.facts.length})` : ""}</summary>
      <InsightsBody {...p} />
    </details>
  );
}
