"use client";
import { useDialogs } from "@/components/common/Dialogs.tsx";
import { useState, type FormEvent } from "react";
import { AI_NAME } from "@/config/ai.ts";
import { BulbIcon } from "@/components/common/icons.tsx";
import { Loading } from "@/components/common/Loading.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { enc } from "@/lib/client/api.ts";
import type { Turn } from "../schema.ts";
import { useItems } from "./useItems.tsx";

const GOAL = 20; // "reply to at least 20 chats" is the advice in the tip

type Row = { key: string; title: string; turns: Turn[]; itemId?: number };
type Group = { id: string; title: string; rows: Row[] };

export function TrainPanel({ accountId, train, onTrain, changed }: { accountId: string; train: Record<string, string>; onTrain: (t: Record<string, string>) => void; changed: () => void }) {
  const { call, run } = useSession();
  const { confirm } = useDialogs();
  const { items, save, remove } = useItems(accountId, "sample", changed);
  const [open, setOpen] = useState(""); // the id of the open folder; every folder starts collapsed
  const [picked, setPicked] = useState<string | null>(null);
  const [folderName, setFolderName] = useState("");
  const [naming, setNaming] = useState(false); // the "+ New folder" box in the folders card is open
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ category: string; title: string; fan: string; fresh?: boolean } | null>(null); // fresh: the folder name is being typed (a new folder)
  const base = `/api/accounts/${enc(accountId)}/creator`;
  if (!items) return <Loading label="Loading your folders" />; // until the samples arrive there is nothing to say yet: not even "create your first folder"

  // The folders are the categories of the samples the user added: there are no built-in folders, and a folder exists once it holds a sample.
  const groups: Group[] = [];
  for (const it of items ?? []) {
    const name = it.data.category.trim();
    const g = groups.find((x) => x.title.toLowerCase() === name.toLowerCase()) ?? (groups.push({ id: `c-${name.toLowerCase()}`, title: name, rows: [] }), groups[groups.length - 1]!);
    g.rows.push({ key: `custom/${it.id}`, title: it.data.title, turns: it.data.fan.map((text) => ({ from: "fan" as const, text })), itemId: it.id });
  }
  const rows = groups.flatMap((g) => g.rows);
  const current = rows.find((r) => r.key === picked) ?? rows[0];
  const total = rows.length;
  const done = rows.filter((r) => train[r.key]?.trim()).length;
  const answer = current ? train[current.key] ?? "" : "";

  const save1 = () => run(async () => {
    if (!current) return;
    const response = (editing ?? "").trim();
    await call("PUT", `${base}/train`, { key: current.key, response });
    const next = { ...train };
    if (response) next[current.key] = response;
    else delete next[current.key];
    onTrain(next);
    setEditing(null);
  });
  /** A folder exists once it holds a sample: naming one opens the form for its first sample. */
  const startFolder = (e: FormEvent) => {
    e.preventDefault();
    const name = folderName.trim();
    if (!name) return;
    setAdding({ category: name, title: "", fan: "", fresh: true });
    setFolderName("");
    setNaming(false);
  };
  const addSample = (e: FormEvent) => {
    e.preventDefault();
    if (!adding || !adding.category.trim()) return; // a folder must be picked or named
    const fan = adding.fan.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    void save(null, true, { category: adding.category, title: adding.title, fan }).then(() => setAdding(null));
  };


  return (
    <div className="train">
      <div className="tip"><BulbIcon /><div><b>Fine-tune {AI_NAME}</b><p>Fine-tune {AI_NAME} by replying to chats in your own tone and style. She&apos;ll learn from your responses and start answering just like you. For best results, try to respond to at least {GOAL} chats - and make sure your personality really comes through in your replies!</p></div></div>
      <div className="train-progress">
        <progress value={done} max={total} aria-label="Answered samples" />
        <span className={done >= GOAL ? "ok-text" : "muted"}>{done}/{total} chat samples{done >= GOAL ? " · Goal achieved!" : ""}</span>
        <button type="button" className="primary" disabled={!groups.length} onClick={() => setAdding({ category: groups[0]!.title, title: "", fan: "" })}>Add sample</button>
      </div>

      {adding && (
        <form className="card" onSubmit={addSample}>
          <div className="two">
            <div>
              <span className="teach-label" id="ts-cat-label">Folder</span>
              <div className="folder-pick" role="group" aria-labelledby="ts-cat-label">
                {groups.map((g) => <button type="button" key={g.id} aria-pressed={!adding.fresh && adding.category === g.title} onClick={() => setAdding({ ...adding, category: g.title, fresh: false })}>{g.title}</button>)}
                <button type="button" className="new" aria-pressed={!!adding.fresh} onClick={() => setAdding({ ...adding, category: adding.fresh ? adding.category : "", fresh: true })}>+ New folder</button>
              </div>
              {adding.fresh && <input aria-label="New folder name" required autoFocus maxLength={60} placeholder="New folder name" value={adding.category} onChange={(e) => setAdding({ ...adding, category: e.target.value })} />}
            </div>
            <div><label htmlFor="ts-title">Title</label><input id="ts-title" value={adding.title} onChange={(e) => setAdding({ ...adding, title: e.target.value })} /></div>
          </div>
          <label htmlFor="ts-fan">What the fan says (one message per line)</label>
          <textarea id="ts-fan" value={adding.fan} onChange={(e) => setAdding({ ...adding, fan: e.target.value })} />
          <div className="savebar"><button className="primary" type="submit">Add sample</button><button type="button" onClick={() => setAdding(null)}>Cancel</button></div>
        </form>
      )}
      {!groups.length && !adding && (
        <form className="card train-empty" onSubmit={startFolder}>
          <h3 className="first">Create your first folder</h3>
          <p className="muted">A folder groups the chats you teach {AI_NAME} (for example &quot;Rapport&quot; or &quot;Selling&quot;). Name it, then add the first chat and your answer. Next time a fan says something similar, {AI_NAME} answers like you did.</p>
          <div className="row"><input aria-label="Folder name" placeholder="Folder name" maxLength={60} value={folderName} onChange={(e) => setFolderName(e.target.value)} /><button className="primary" type="submit" disabled={!folderName.trim()}>Create folder</button></div>
        </form>
      )}
      {groups.length > 0 && current && (
      <div className="train-grid">
        <div className="card train-list">
          <div className="row folders-head">
            <h3 className="first grow">Folders</h3>
            <button type="button" className="folder-add" aria-expanded={naming} onClick={() => setNaming(!naming)}>+ New folder</button>
          </div>
          {naming && (
            <form className="row" onSubmit={startFolder}>
              <input aria-label="Folder name" autoFocus maxLength={60} placeholder="Folder name" value={folderName} onChange={(e) => setFolderName(e.target.value)} />
              <button className="primary" type="submit" disabled={!folderName.trim()}>Create</button>
            </form>
          )}
          {groups.map((g) => {
            const n = g.rows.filter((r) => train[r.key]?.trim()).length;
            return (
              <div key={g.id}>
                <button type="button" className="train-cat" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? "" : g.id)}>
                  <span className="grow">{g.title}</span>
                  <span className={n === g.rows.length ? "badge full" : "badge"}>{n}/{g.rows.length}</span>
                </button>
                {open === g.id && g.rows.map((r) => (
                  <button type="button" key={r.key} className="train-item" aria-current={r.key === current.key ? "true" : undefined} onClick={() => { setPicked(r.key); setEditing(null); }}>
                    <span className="grow">{r.title}</span>
                    <span className={train[r.key]?.trim() ? "done" : "todo"}>{train[r.key]?.trim() ? <><i className="dot" aria-hidden="true" /> Completed</> : "To do"}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        <div className="card train-chat">
          <div className="chat-box">
            {current.turns.map((m, i) => <div key={i} className={m.from === "creator" ? "bubble mine" : "bubble"}><div>{m.text}</div><span>{m.from === "creator" ? "Creator" : "Fan"}</span></div>)}
          </div>
          <b>Your Response:</b>
          {editing === null ? (
            <>
              <p className={answer ? "train-answer" : "train-answer muted"}>{answer || "You have not answered this one yet."}</p>
              <div className="row">
                <button type="button" className="primary grow" onClick={() => setEditing(answer)}>{answer ? "Edit Response" : "Write Response"}</button>
                {current.itemId !== undefined && <button type="button" className="danger" onClick={() => void confirm("Delete this sample and its answer?").then((ok) => void (ok && remove(current.itemId!)))}>Delete sample</button>}
              </div>
            </>
          ) : (
            <>
              <textarea aria-label="Your response" autoFocus value={editing} onChange={(e) => setEditing(e.target.value)} />
              <div className="row"><button type="button" className="primary" onClick={() => void save1()}>Save Response</button><button type="button" onClick={() => setEditing(null)}>Cancel</button></div>
            </>
          )}
        </div>
      </div>
      )}
    </div>
  );
}
