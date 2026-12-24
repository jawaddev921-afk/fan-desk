"use client";
import { money } from "@/lib/client/format.ts";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CloseIcon, FileTextIcon, FolderIcon, GearIcon, HourglassIcon, ImageIcon, LockIcon, MicIcon, PaperclipIcon, PencilIcon, PlusIcon, SearchIcon, VideoIcon } from "@/components/common/icons.tsx";
import { api } from "@/lib/client/api.ts";
import { AI_NAME } from "@/config/ai.ts";
import { useSession } from "@/features/accounts/components/session.tsx";
import { VaultPicker } from "@/features/creator/components/VaultPicker.tsx";
import type { ItemData } from "@/features/creator/types.ts";
import type { OutboxView } from "../types.ts";
import { attachedTo } from "./DraftCard.tsx";
import { renderMessage } from "@/features/library/schema.ts";
import type { LibraryMessage } from "@/features/library/types.ts";
import type { LibraryView } from "@/features/library/types.ts";
import { Loading } from "@/components/common/Loading.tsx";

const EMOJIS = ["\u{1F970}", "\u{1F60D}", "\u{1F618}", "\u{1F608}", "\u{1F975}", "\u{1F60B}", "\u{1F60F}", "\u{1F609}", "\u{1F604}", "\u{1F601}", "\u{1F92D}", "\u{1F972}"];
const TONES = ["Spicy", "Innocent", "Salesy", "Engaging", "Casual", "Detailed"];
const EXPLICIT = [["implicit", "Implicit"], ["neutral", "Neutral"], ["explicit", "Explicit"]] as const;
const LENGTH = [["short", "Short"], ["medium", "Medium"], ["long", "Long"]] as const;

export type SendExtra = { media: string[]; price: number };
export type WriteHints = { tones: string[]; explicitness: string | null; length: string | null };

/**
 * The reply box (SuperCreator's layout): a bar for what Jazz is doing in this chat, an emoji row, the box with "Write with Jazz" and Send,
 * and the tools underneath: the price, Media (picked from the creator's vault), Message Library and the chat reminder ("notify me about this chat after N minutes"). Sending takes the fan over from the AI (the server does that).
 */
export function Composer({ accountId, onSend, status, mode, busy, canConfigure, draft, onApprove, onReject, onTakeover, onRelease, onWrite, onRemind, accountBase, chatBase, fanName, canJazz = true, canNotes = true, canLibrary = true, canRelease = true }: {
  accountId: string;
  onSend(text: string, extra: SendExtra): Promise<boolean>;
  status: string;
  mode: "assistant" | "human";
  busy: boolean;
  canConfigure: boolean;
  /** Jazz's draft for this chat: it is put in the box, where it is edited and approved. What someone is already typing is never overwritten. */
  draft?: OutboxView;
  onApprove(id: string, text: string): Promise<boolean>;
  onReject(id: string): Promise<void>;
  onTakeover(): void;
  onRelease(): void;
  onWrite(hints: WriteHints): Promise<string | null>;
  onRemind(minutes: number): Promise<void>;
  accountBase: string;
  /** The chat's API path: the composer reports there that someone is writing. */
  chatBase: string;
  fanName: string | null;
  canJazz?: boolean;
  canNotes?: boolean;
  canLibrary?: boolean;
  canRelease?: boolean;
}) {
  const { call } = useSession();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [writing, setWriting] = useState(false);
  const [more, setMore] = useState(false);
  const [others, setOthers] = useState<string[]>([]); // other people writing to this fan right now
  const [using, setUsing] = useState<OutboxView | null>(null); // the draft that is in the box now
  const typing = text.trim().length > 0 && text !== using?.text; // a draft nobody touched is not somebody writing
  useEffect(() => {
    if (!typing || !chatBase) { setOthers([]); return; }
    let live = true;
    const beat = () => void api<{ others: string[] }>("POST", `${chatBase}/writing`).then((r) => live && setOthers(r.others)).catch(() => {});
    beat();
    const t = setInterval(beat, 5_000);
    return () => { live = false; clearInterval(t); };
  }, [typing, chatBase]);
  const [hints, setHints] = useState<WriteHints>({ tones: [], explicitness: null, length: null });
  const [lib, setLib] = useState<LibraryView | null | "closed">("closed");
  const [libFilter, setLibFilter] = useState("");
  const [libTypes, setLibTypes] = useState<string[]>([]); // Image / Video / Audio / Text chips (none chosen = everything)
  const [libTab, setLibTab] = useState<"all" | "recent" | number>("all"); // All, Recent, or a folder id
  const [price, setPrice] = useState("");
  const [media, setMedia] = useState<ItemData["product"]["media"]>([]);
  const [picking, setPicking] = useState(false);
  const [rejected, setRejected] = useState(""); // its bar goes at the click, not when the server has answered
  const take = (d: OutboxView | null) => { setText(d?.text ?? ""); setUsing(d); };
  useEffect(() => {
    if (using?.id === draft?.id) return;
    if (!media.length && (!text.trim() || text === using?.text)) take(draft ?? null);
    else setUsing(null); // their own words stay; the bar above offers the draft
  }, [draft?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [reminding, setReminding] = useState(false);
  const remindBox = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!reminding) return;
    const away = (e: MouseEvent) => { if (!remindBox.current?.contains(e.target as Node)) setReminding(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setReminding(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [reminding]);
  const [after, setAfter] = useState("10");
  const [unit, setUnit] = useState(1); // minutes in one unit

  const insert = (s: string) => {
    const el = box.current;
    const at = el ? el.selectionStart : text.length;
    const to = el ? el.selectionEnd : text.length;
    setText(text.slice(0, at) + s + text.slice(to));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + s.length, at + s.length); });
  };
  const toggleTone = (t: string) => setHints((h) => ({ ...h, tones: h.tones.includes(t) ? h.tones.filter((x) => x !== t) : [...h.tones, t] }));
  const pick = <K extends "explicitness" | "length">(k: K, v: string) => setHints((h) => ({ ...h, [k]: h[k] === v ? null : v }));
  const openLibrary = () => {
    if (!canLibrary) return;
    setReminding(false);
    setLib(null);
    void call<LibraryView>("GET", `${accountBase}/library`).then(setLib).catch(() => setLib("closed"));
  };

  return (
    <div className="composer-wrap">
      <div className="jazz-bar">
        <span className="jazz-av" aria-hidden="true">{AI_NAME.charAt(0)}</span>
        <b>{AI_NAME}</b>
        <span className="muted">{status}</span>
        <span className="grow" />
        {mode === "human" ? (canRelease ? <button className="ghost" disabled={busy} onClick={onRelease}>Hand back to {AI_NAME}</button> : <span className="muted small">Waiting for a manager to hand this back to {AI_NAME}.</span>) : <button className="ghost" disabled={busy} onClick={onTakeover}>Take over</button>}
        {canConfigure && <Link className="icon-btn" href="/assistant" aria-label={`${AI_NAME} settings`} title={`${AI_NAME} settings`}><GearIcon /></Link>}
      </div>
      {lib !== "closed" && <LibraryPanel lib={lib} types={libTypes} setTypes={setLibTypes} tab={libTab} setTab={setLibTab} filter={libFilter} setFilter={setLibFilter} onClose={() => setLib("closed")} onPick={(m) => { if (lib) insert(renderMessage(m.text, fanName, lib.settings)); if (m.media.length) setMedia(m.media); if (m.price > 0) setPrice(String(m.price)); setLib("closed"); }} />}
      <div className="emoji-row" role="group" aria-label="Emoji" hidden={lib !== "closed"}>
        {EMOJIS.map((e) => <button key={e} type="button" className="emoji" aria-label={`Insert ${e}`} onClick={() => insert(e)}>{e}</button>)}
      </div>
      {more && (
        <div className="make-more">
          <div className="mm-row">
            <span className="mm-label">Make it more</span>
            {TONES.map((t) => <button key={t} type="button" className={`lpill${hints.tones.includes(t) ? " on" : ""}`} aria-pressed={hints.tones.includes(t)} onClick={() => toggleTone(t)}>{t}</button>)}
          </div>
          <div className="mm-row">
            <span className="seg" role="group" aria-label="How explicit">
              {EXPLICIT.map(([v, label]) => <button key={v} type="button" className={hints.explicitness === v ? "active" : ""} aria-pressed={hints.explicitness === v} onClick={() => pick("explicitness", v)}>{label}</button>)}
            </span>
            <span className="seg" role="group" aria-label="How long">
              {LENGTH.map(([v, label]) => <button key={v} type="button" className={hints.length === v ? "active" : ""} aria-pressed={hints.length === v} onClick={() => pick("length", v)}>{label}</button>)}
            </span>
          </div>
        </div>
      )}
      {others.length > 0 && <div className="note" role="status">{others.join(", ")} {others.length === 1 ? "is" : "are"} writing to this fan too. Check the chat before you send.</div>}
      {draft && draft.id !== rejected && (
        <div className="draft-bar" role="status">
          <span className="draft-what">
            <b>{draft.campaign ? "Bump draft" : `${AI_NAME}'s draft`}</b> {using ? "not sent until you approve" : draft.text}
            {attachedTo(draft) && <span className="draft-with"><LockIcon /> {attachedTo(draft)}</span>}
            {draft.error && <span className="warn">{draft.error}</span>}
          </span>
          {!using && <button type="button" className="ghost" disabled={busy || sending} title="Replaces what is in the box" onClick={() => { take(draft); setMedia([]); setPrice(""); }}>Use draft</button>}
          <button type="button" className="ghost" disabled={busy || sending} onClick={() => { if (using) take(null); setRejected(draft.id); void onReject(draft.id).then(() => setRejected("")); }}>Reject</button>
        </div>
      )}
      <div className={`composer${using ? " has-draft" : ""}`}>
        <textarea ref={box} rows={using ? 3 : undefined} aria-label={using ? `Edit ${AI_NAME}'s draft` : "Reply"} placeholder="Type a message..." value={text} onChange={(e) => setText(e.target.value)} />
        {canJazz && (
          <button
            className="write-btn"
            type="button"
            disabled={writing}
            title={`Ask ${AI_NAME} to write this reply (nothing is sent): you can edit it, then press Send`}
            onClick={async () => {
              setMore(true);
              setWriting(true);
              const t = await onWrite(hints);
              if (t) setText(t);
              setWriting(false);
            }}
          >
            {writing ? "Writing…" : `Write with ${AI_NAME}`}
          </button>
        )}
        <button type="button" className="aa-btn" disabled aria-label="Text formatting" title="Text formatting: not built yet">Aa</button>
        <button
          className={`send-btn${text.trim() || media.length ? " ready" : ""}`}
          disabled={sending || busy || (!!using && !text.trim())}
          onClick={async () => {
            const t = text.trim();
            if (using) {
              setSending(true);
              if (await onApprove(using.id, t)) take(null);
              setSending(false);
              return;
            }
            if (!t && !media.length) return;
            setSending(true);
            if (await onSend(t, { media: media.map((m) => m.id), price: Number(price) || 0 })) { setText(""); setMedia([]); setPrice(""); }
            setSending(false);
          }}
        >
          {using ? "Approve & send" : "Send"}
        </button>
      </div>
      <div className="compose-tools">
        <label className="price-box" title="Pay-per-view price in dollars (needs media)"><span>$</span><input inputMode="decimal" placeholder="0" aria-label="Price" disabled={!!using} value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, "").slice(0, 6))} /><LockIcon /></label>
        <span className={`media-btn${media.length ? " on" : ""}`}>
          <button type="button" disabled={!!using} title={using ? "The draft goes out with its own media: reject it to choose others" : undefined} onClick={() => setPicking(true)}><ImageIcon /> Media{media.length ? ` (${media.length})` : ""}</button>
          {media.length > 0 && <button type="button" className="icon-only" aria-label="Remove the media" onClick={() => setMedia([])}><CloseIcon /></button>}
        </span>
        {canLibrary && <button type="button" disabled={!!using} onClick={openLibrary}><FolderIcon /> Message Library</button>}
        {canNotes && (
        <span className="remind-wrap" ref={remindBox}>
          <button type="button" className="icon-only" aria-label="Set chat reminder" title="Set chat reminder" aria-expanded={reminding} onClick={() => { setReminding((v) => !v); setLib("closed"); }}><HourglassIcon /></button>
          {reminding && (
            <div className="remind-pop" role="dialog" aria-label="Set chat reminder">
              <b>Set chat reminder</b>
              <div className="remind-row">
                <span><HourglassIcon /> <b>Notify after</b></span>
                <input inputMode="numeric" aria-label="Notify after" value={after} onChange={(e) => setAfter(e.target.value.replace(/\D/g, "").slice(0, 4))} />
                <select aria-label="Unit" value={unit} onChange={(e) => setUnit(Number(e.target.value))}>
                  <option value={1}>minutes</option>
                  <option value={60}>hours</option>
                  <option value={1440}>days</option>
                </select>
              </div>
              <div className="remind-actions">
                <button type="button" className="ghost" onClick={() => setReminding(false)}>Cancel</button>
                <button type="button" className="start-btn" disabled={!Number(after)} onClick={async () => { await onRemind(Number(after) * unit); setReminding(false); }}>Start</button>
              </div>
            </div>
          )}
        </span>
        )}
        <button type="button" className="icon-only" disabled aria-label="GIF" title="GIF: not built yet">GIF</button>
        <button type="button" className="icon-only" disabled aria-label="Chat translation" title="Chat translation: not built yet">A&#25991;</button>
        <button type="button" className="icon-only" disabled aria-label="Tag collaborators" title="Attach media to tag collaborators (not built yet)">@</button>
      </div>
      {media.length > 0 && (
        <div className="media-sel">
          <div className="media-sel-head"><b>{media.length} media selected</b><button type="button" className="ghost" onClick={() => setMedia([])}>Deselect all</button></div>
          <div className="media-sel-box">
            <small className="muted">{Number(price) > 0 ? `Paid (${money(price)})` : `Free (${media.length})`}</small>
            <div className="media-sel-grid">
              {media.map((m) => (
                <span key={m.id} className="sel-thumb">
                  <img src={`${accountBase}/creator/vault-thumb?id=${encodeURIComponent(m.id)}`} alt="" loading="lazy" />
                  <button type="button" aria-label={`Remove ${m.type}`} onClick={() => setMedia((c) => c.filter((x) => x.id !== m.id))}><CloseIcon /></button>
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
      {picking && <VaultPicker accountId={accountId} selected={media} onDone={setMedia} onClose={() => setPicking(false)} />}
    </div>
  );
}

const TYPE_CHIPS = [["image", "Image", ImageIcon], ["video", "Video", VideoIcon], ["audio", "Audio", MicIcon], ["text", "Text", FileTextIcon]] as const;
const SHOWN = 20; // the list shows this many; the rest is found by searching

/** SuperCreator's Message Library: a panel above the reply box with type chips, All / Recent / folder tabs, a search box and one card per saved message. Picking one fills the box, the price and the media. */
function LibraryPanel({ lib, types, setTypes, tab, setTab, filter, setFilter, onClose, onPick }: {
  lib: LibraryView | null;
  types: string[];
  setTypes: (t: string[]) => void;
  tab: "all" | "recent" | number;
  setTab: (t: "all" | "recent" | number) => void;
  filter: string;
  setFilter: (v: string) => void;
  onClose: () => void;
  onPick: (m: LibraryMessage) => void;
}) {
  const q = filter.trim().toLowerCase();
  const kindOf = (m: LibraryMessage) => (m.media.length ? [...new Set(m.media.map((x) => (x.type === "gif" ? "video" : x.type)))] : ["text"]);
  const all = (lib?.messages ?? [])
    .filter((m) => tab === "all" || tab === "recent" || m.folderId === tab)
    .filter((m) => !types.length || kindOf(m).some((k) => types.includes(k)))
    .filter((m) => !q || `${m.title} ${m.text}`.toLowerCase().includes(q))
    .sort((x, y) => (tab === "recent" ? y.createdAt - x.createdAt : 0));
  const shown = q ? all : all.slice(0, SHOWN);
  return (
    <section className="lib-panel" aria-label="Message Library">
      <div className="lib-head">
        <b>Message Library</b>
        <Link className="icon-btn" href="/communications/message-library" aria-label="Add a message" title="Add a message"><PlusIcon /></Link>
        <span className="grow" />
        <label className="lib-search"><input type="search" aria-label="Search the library" placeholder="Search messages, tags, or titles" value={filter} onChange={(e) => setFilter(e.target.value)} /><SearchIcon /></label>
        <button type="button" className="icon-btn" aria-label="Close the library" onClick={onClose}><CloseIcon /></button>
      </div>
      <div className="lib-types" role="group" aria-label="Type">
        {TYPE_CHIPS.map(([id, label, Ic]) => <button key={id} type="button" className={types.includes(id) ? "on" : ""} aria-pressed={types.includes(id)} onClick={() => setTypes(types.includes(id) ? types.filter((t) => t !== id) : [...types, id])}><Ic /> {label}</button>)}
      </div>
      <div className="lib-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "all"} className={tab === "all" ? "on" : ""} onClick={() => setTab("all")}>All</button>
        <button type="button" role="tab" aria-selected={tab === "recent"} className={tab === "recent" ? "on" : ""} onClick={() => setTab("recent")}>Recent</button>
        {lib?.folders.map((f) => <button key={f.id} type="button" role="tab" aria-selected={tab === f.id} className={tab === f.id ? "on" : ""} onClick={() => setTab(f.id)}>{f.name}</button>)}
      </div>
      {lib === null ? <Loading /> : (
        <>
          {all.length > shown.length && <p className="muted lib-note">{all.length - shown.length} more not shown here - search to find them.</p>}
          <ul className="lib-list">
            {shown.map((m) => (
              <li key={m.id}>
                <button type="button" className="lib-card" onClick={() => onPick(m)}>
                  <b>{m.title || "Untitled"}</b>
                  <span className="lib-text">{m.text}</span>
                </button>
                <span className="lib-meta">
                  {m.media.length > 0 && <span className="lib-clip"><PaperclipIcon />{m.media.length}</span>}
                  {m.price > 0 && <span className="lib-price">{money(m.price)}</span>}
                  <Link className="icon-btn" href="/communications/message-library" aria-label={`Edit ${m.title}`} title="Edit"><PencilIcon /></Link>
                </span>
              </li>
            ))}
            {!shown.length && <li className="muted lib-note">{lib.messages.length ? "Nothing matches." : "No saved messages for this account yet. Add some with +."}</li>}
          </ul>
        </>
      )}
    </section>
  );
}
