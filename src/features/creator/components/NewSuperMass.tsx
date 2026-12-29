"use client";
import { money } from "@/lib/client/format.ts";
import { useEffect, useState } from "react";
import { ConfirmBox } from "@/components/common/Dialogs.tsx";
import { ArrowLeftIcon, ArrowRightIcon, CalendarIcon, CheckIcon, CloseIcon, FileTextIcon, ImageIcon, InfoIcon, PlusIcon, RocketIcon, SendIcon, UploadCloudIcon, UserIcon, WarnIcon } from "@/components/common/icons.tsx";
import { DateTimePicker } from "@/components/common/DateTimePicker.tsx";
import { EmojiPicker } from "@/components/common/EmojiPicker.tsx";
import { Modal } from "@/components/common/Modal.tsx";
import { zoneOffset, ZonePicker } from "@/components/common/ZonePicker.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { can } from "@/features/accounts/types.ts";
import { enc } from "@/lib/client/api.ts";
import { inHowLong, wallNow, wallToEpoch } from "@/lib/client/schedule.ts";
import { ImportFromOnlyFans } from "./FanLists.tsx";
import { MassBubble } from "./MassBubble.tsx";
import { MockSend } from "./MockSend.tsx";
import { MassAudience, MAX_PRICE, MAX_REACH, MIN_PRICE } from "./MassAudience.tsx";
import { NewListDialog } from "./NewListDialog.tsx";
import { SavedMessagePicker } from "./SavedMessagePicker.tsx";
import { TagCreators, type Tag } from "./TagCreators.tsx";
import { VaultPicker } from "./VaultPicker.tsx";
import { useItems } from "./useItems.tsx";
import type { LibraryMessage } from "@/features/library/types.ts";
import type { ItemData, MassSend } from "../types.ts";

const STEPS = ["Target", "Refine", "Message", "Pricing"];
type Rule = { field: string; op: ">" | "<" | "="; value: string };
/** A segment's rules: All Fans takes only the active fans unless "Active and Expired" is chosen. */
const rulesOf = (x: { key: string; rules: Rule[] | null }, expiredToo: boolean): Rule[] => [...(x.rules ?? []), ...(x.key === "all" && !expiredToo ? [{ field: "expired", op: "=" as const, value: "no" }] : [])];
/** SuperCreator's "Suggested audiences": ready-made segments, each a rule over the fans we know (spend, days since subscribed, days since the last message). `rules` null: not known from our data. */
const SEGMENTS: { key: string; name: string; info?: string; use: string; why: string; rules: Rule[] | null; off?: string }[] = [
  { key: "all", name: "All Fans", use: "Send one mass message to your entire fanbase.", why: "Reaches every fan on the account in one send.", rules: [] },
  { key: "expired", name: "Expired Fans", info: "Fans whose subscription has ended.", use: "Bring back expired fans with exclusive offers or a warm message.", why: "Increase your fans' spending and retention by messaging them after they have left.", rules: [{ field: "expired", op: "=", value: "yes" }] },
  { key: "new", name: "New Fans", info: "Fans who subscribed in the last 30 days.", use: "Reuse old or basic content, or just say hello.", why: "Keep the new or premium content for a later stage of their subscription. Catch them while they're engaged and curious about your content.", rules: [{ field: "subscribed", op: "<", value: "30" }] },
  { key: "spenders", name: "Spenders", info: "Fans who have spent money.", use: "Send premium content with higher prices.", why: "Maximize earnings with special content and prices for those willing to pay extra.", rules: [{ field: "spend", op: ">", value: "0" }] },
  { key: "former", name: "Former Spenders", info: "Fans who spent money but have not written for 60 days.", use: "Attract spenders who disappeared with premium content or bundles, special prices, or a warm message.", why: "Make your biggest supporters spend again.", rules: [{ field: "spend", op: ">", value: "0" }, { field: "lastMessage", op: ">", value: "60" }] },
  { key: "freeloaders", name: "Freeloaders", info: "Fans who have never spent.", use: "Send cheaper content for your freeloaders.", why: "Increase earnings from the long-tail of your fanbase.", rules: [{ field: "spend", op: "=", value: "0" }] },
];
type Media = ItemData["product"]["media"][number];
type Draft = {
  step: number;
  mode: "suggested" | "lists"; // a ready-made segment, or fan lists
  segment: string; // the segment (mode suggested)
  audience: number[]; // fan list ids (mode lists); none = all fans
  expired: boolean; // "Active and Expired" instead of "Active"
  exclude: number[];
  caption: string;
  media: Media[]; // `free` = sent for free; the rest is paid
  tags: Tag[]; // creators tagged as collaborators (needs media)
  price: string;
  personalized: boolean;
  later: boolean;
  when: string; // datetime-local
  zone: string;
};
const blank = (): Draft => ({ step: 0, mode: "suggested", segment: "all", audience: [], expired: false, exclude: [], caption: "", media: [], tags: [], price: "", personalized: false, later: false, when: "", zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
/** In an hour, as a wall time in the zone (`2026-12-18T00:03`). */
const inOneHour = (zone: string) => {
  const d = wallNow(zone, Date.now() + 3_600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * "New Super Mass" (SuperCreator's wizard: Target, Refine, Message, Pricing, then Review). "Start sending" first asks the server how many fans it reaches,
 * then sends only after a yes to that number. The draft is saved in this browser by itself and picked up again ("Picking up the draft you left").
 */
export function NewSuperMass({ accountId, onClose, onSent, embedded = false }: { accountId: string; onClose: () => void; onSent?: () => void; /** inside the Try Jazz playground: no dialog, its own draft */ embedded?: boolean }) {
  const key = `fan-desk:super-mass-draft:${accountId}${embedded ? ":practice" : ""}`;
  const { call, run, setFlash, me } = useSession();
  const { items, reload } = useItems(accountId, "fanlist", () => {});
  const [d, setD] = useState<Draft>(blank);
  const [resumed, setResumed] = useState(false);
  const [review, setReview] = useState(false);
  const [sent, setSent] = useState(false); // the mock send screen (Try Jazz only)
  const [vault, setVault] = useState(false);
  const [newList, setNewList] = useState(false);
  const [saved, setSaved] = useState(false); // choosing a saved message
  const [tpl, setTpl] = useState<LibraryMessage | null>(null); // a saved message waiting for a yes, because it would replace what is written
  const [importing, setImporting] = useState(false);
  const [counts, setCounts] = useState<Record<string, number> | null>(null); // how many fans each suggested segment has
  const [switching, setSwitching] = useState<"suggested" | "lists" | null>(null); // asking before the audience mode changes
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));

  const [ready, setReady] = useState(false); // the saved draft has been read: only then is the draft written back (writing the blank one first would erase it)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(key);
      if (saved) { const p = JSON.parse(saved) as Partial<Draft>; setD({ ...blank(), ...(p.mode ? {} : { mode: p.audience?.length ? "lists" : "suggested" }), ...p }); setResumed(true); }
    } catch { /* an unreadable draft is simply not used */ }
    setReady(true);
  }, [key]);
  useEffect(() => { if (ready) window.localStorage.setItem(key, JSON.stringify(d)); }, [key, d, ready]);

  useEffect(() => {
    void run(async () => {
      const found = await Promise.all(SEGMENTS.filter((x) => x.rules).map(async (x) => [x.key, (await call<{ total: number }>("POST", `/api/accounts/${enc(accountId)}/creator/fan-preview`, { rules: { match: "all", rules: rulesOf(x, d.expired) }, page: 1, size: 5, desc: true })).total] as const));
      setCounts(Object.fromEntries(found));
    });
  }, [accountId, d.expired, call, run]);
  const lists = items ?? [];
  const size = (ids: number[]) => lists.filter((l) => ids.includes(l.id)).reduce((s, l) => s + (l.data.count ?? 0), 0);
  const segment = SEGMENTS.find((x) => x.key === d.segment) ?? SEGMENTS[0]!;
  const reach = d.mode === "suggested" ? (counts?.[d.segment] ?? null) : d.audience.length ? Math.max(0, size(d.audience) - size(d.exclude)) : null; // lists can overlap: this is an upper bound
  const sendingTo = d.mode === "suggested" ? segment.name : reach == null ? "All Fans" : `${reach.toLocaleString()} fans`;
  const audienceName = d.mode === "suggested" ? segment.name : d.audience.length ? `${d.audience.length} ${d.audience.length === 1 ? "list" : "lists"}` : "All Fans";
  const switchMode = (m: "suggested" | "lists") => { setSwitching(null); set({ mode: m, segment: "all", audience: [], exclude: [], price: "", personalized: false }); }; // message and media stay
  const free = d.media.filter((m) => m.free);
  const paid = d.media.filter((m) => !m.free);
  const needsPrice = paid.length > 0; // a price is for paid media: all free (or no media) means nothing to charge
  const price = Number(d.price);
  const priceBad = needsPrice && !d.personalized && (!d.price || price < MIN_PRICE || price > MAX_PRICE);
  const when = d.later && d.when ? `${new Date(d.when).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ${zoneOffset(d.zone).replace("UTC", "GMT")}` : "now";
  const startOver = () => { window.localStorage.removeItem(key); setD(blank()); setResumed(false); setReview(false); setSent(false); };
  const lastStep = d.step === 3 || (d.step === 2 && !needsPrice); // with nothing paid there is no price to set: the Message step goes straight to the review
  const next = () => (lastStep ? setReview(true) : set({ step: d.step + 1 }));
  useEffect(() => { if (!d.media.length && d.tags.length) setD((x) => ({ ...x, tags: [] })); }, [d.media.length, d.tags.length]); // a message without media cannot tag anyone
  const sendAt = d.later && d.when ? wallToEpoch(d.when, d.zone) : null; // the moment, in the chosen time zone
  const scheduleBad = d.later && (sendAt === null || !(sendAt >= Date.now() - 60_000)); // a time that has already passed (a minute of grace)
  /** Starts the message from a saved one: its text, its pictures (free when it has no price, paid when it has) and its price. All of it can still be changed. */
  const useSaved = (m: LibraryMessage) => set({ caption: m.text, media: m.media.map((x) => ({ ...x, free: m.price <= 0 && !m.aiPricing })), price: m.price > 0 ? String(m.price) : "", personalized: m.aiPricing });
  const [ask, setAsk] = useState<{ id: string; count: number } | null>(null); // the yes before it goes out
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null); // why it did not go out: said in the dialog, which hides the page's own note
  const cannotSend = me && me.role === "chatter" && !can(me, "ofm.mass_message") ? "Your role cannot send mass messages"
    : /\{name\}/i.test(d.caption) ? "Take {name} out of the caption: everyone gets the same words"
    : d.personalized && needsPrice ? "Personalized prices cannot be sent yet: choose one price"
    : priceBad ? "Set a price first" : !d.caption.trim() && !d.media.length ? "There is no message or media to send" : scheduleBad ? "The send time has already passed" : null;
  const massBody = (id: string) => ({ id, text: d.caption.trim(), media: d.media.map((m) => ({ id: m.id, free: !!m.free })), tags: d.tags.map((t) => t.id), price: needsPrice ? price : 0, rules: { match: "all", rules: rulesOf(segment, d.expired) }, lists: d.mode === "lists" ? d.audience : [], exclude: d.exclude, audience: audienceName, scheduleAt: sendAt });
  const post = <T,>(body: object) => call<T>("POST", `/api/accounts/${enc(accountId)}/creator/mass`, body);
  const startSending = () => run(async () => {
    setBusy(true);
    setProblem(null);
    try {
      const id = crypto.randomUUID();
      const { count } = await post<{ count: number }>(massBody(id));
      if (count) setAsk({ id, count }); else setProblem("The audience is empty: nobody would get this.");
    } catch (err) { setProblem(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  });
  const reallySend = () => run(async () => {
    if (!ask || busy) return;
    const { id, count } = ask;
    setAsk(null);
    setBusy(true);
    try {
      const r = await post<{ status: MassSend["status"]; recipients: number; error: string | null }>({ ...massBody(id), expected: count });
      const fans = `${r.recipients.toLocaleString()} ${r.recipients === 1 ? "fan" : "fans"}`;
      onSent?.();
      if (r.status === "failed") return setProblem(`Not sent: ${r.error ?? "OnlyFans refused it"}`);
      startOver();
      onClose();
      setFlash(r.status === "unknown" ? { kind: "err", text: "OnlyFans did not confirm this message. Look in OnlyFans before you send it again." } : { kind: "ok", text: r.status === "scheduled" ? `Scheduled for ${fans}.` : `Sent to ${fans}. OnlyFans delivers it in the next minutes.` });
    } catch (err) { setProblem(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  });
  const touched = d.step > 0 || !!d.caption.trim() || d.media.length > 0 || d.audience.length > 0;
  const close = () => { if (touched && !embedded) setFlash({ kind: "ok", text: "Draft saved. It will be here when you come back." }); onClose(); };
  const move = (id: string, toFree: boolean) => set({ media: d.media.map((m) => (m.id === id ? { ...m, free: toFree } : m)) });
  const zone = (toFree: boolean, rows: Media[]) => (
    <div className="sm-zone" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/plain"); if (id) move(id, toFree); }}>
      <b>{toFree ? "Free" : "Paid"} ({rows.length})</b>
      {rows.length ? <div className="sm-zone-items">{rows.map((m) => (
        <span key={m.id} className="sel-thumb" draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", m.id)}>
          <img src={`/api/accounts/${enc(accountId)}/creator/vault-thumb?id=${enc(m.id)}`} alt="" loading="lazy" />
          <button type="button" aria-label={`Remove ${m.type}`} onClick={() => set({ media: d.media.filter((x) => x.id !== m.id) })}><CloseIcon /></button>
          <button type="button" className="sel-move" aria-label={toFree ? "Move to Paid" : "Move to Free"} title={toFree ? "Move to Paid" : "Move to Free"} onClick={() => move(m.id, !toFree)}>{toFree ? <ArrowRightIcon /> : <ArrowLeftIcon />}</button>
        </span>
      ))}</div> : <span className="muted">{toFree ? "Drag media here to send it for free" : "Drag media here to require payment for it"}</span>}
    </div>
  );

  const preview = (
    <aside className="sm-preview">
      <h4>Message preview</h4>
      <p className="muted">Sending to: {sendingTo}</p>
      <div className="sm-bubble">
        {d.media[0] && <img src={`/api/accounts/${enc(accountId)}/creator/vault-thumb?id=${enc(d.media[0].id)}`} alt="" />}
        {d.caption ? <p>{d.caption}</p> : <p className="muted">Your message will appear here.</p>}
      </div>
      <p className="sm-when-row"><CalendarIcon /> Scheduled for {when}</p>
    </aside>
  );

  const footer = (
    <>
      {(d.step > 0 || review) && <button type="button" onClick={() => (sent ? setSent(false) : review ? setReview(false) : set({ step: d.step - 1 }))}>{review && !sent ? <><ArrowLeftIcon /> Back to edit</> : "Back"}</button>}
      <span className="grow" />
      {review ? (sent ? <button type="button" className="primary" onClick={startOver}>New mass message</button> : embedded ? <button type="button" className="primary" disabled={priceBad || (!d.caption.trim() && !d.media.length)} onClick={() => setSent(true)}><SendIcon /> Start sending (mock)</button> : <>{cannotSend && <span className="muted">{cannotSend}</span>}<button type="button" className="primary" disabled={!!cannotSend || busy} onClick={() => void startSending()}><SendIcon /> {busy ? "One moment..." : d.later ? "Schedule" : "Start sending"}</button></>) : <button type="button" className="primary sm-next" disabled={(d.step === 3 && priceBad) || (d.step === 2 && ((!d.caption.trim() && !d.media.length) || scheduleBad))} onClick={next}>{lastStep ? <><FileTextIcon /> Review</> : <><ArrowRightIcon /> Next</>}</button>}
    </>
  );

  const body = (
    <>
      {resumed && <div className="sm-resume"><span>Picking up the draft you left</span><button type="button" className="ghost" onClick={startOver}>Start over</button></div>}
      <ol className="sm-steps" aria-label="Steps">{STEPS.map((s, i) => { const done = i < d.step || review; const on = i === d.step && !review; return <li key={s} className={done ? "done" : on ? "on" : ""} aria-current={on ? "step" : undefined}><span className="sm-dot">{done ? <CheckIcon /> : i + 1}</span><b>{s}</b></li>; })}</ol>

      {review && sent ? (
        <MockSend accountId={accountId} caption={d.caption} media={d.media} price={d.price} personalized={d.personalized} when={when} sendAt={sendAt} zone={d.zone} audience={audienceName} count={reach} mode={d.mode} rules={rulesOf(segment, d.expired)} listIds={d.audience} tagged={d.tags.map((t) => t.name)} />
      ) : review ? (
        <div className="sm-cols">
          <div className="sm-main">
            <div className="sm-ready"><span className="sm-ready-ic"><RocketIcon /></span><h3>Your message is ready to go</h3><p className="muted">{embedded ? "Start sending (mock) shows it in a few chats; nothing leaves Fan Desk." : "Check who gets it and what they see. You are asked once more before it goes out."}</p></div>
            {problem && <div className="sm-warn" role="alert"><WarnIcon /><span>{problem}</span></div>}
            <div className="sm-tiles">
              <div className="sm-tile"><small>Audience</small><b>{audienceName}</b><span>{reach == null ? "All fans" : `${reach.toLocaleString()} fans`}{d.exclude.length ? `, excluding ${d.exclude.length}` : ""}</span></div>
              <div className="sm-tile"><small>Price</small><b>{!needsPrice ? "Free" : d.personalized ? "Personalized" : money(price)}</b><span>{paid.length} paid, {free.length} free</span></div>
              <div className="sm-tile"><small>Send</small><b>{d.later && d.when ? when : "Right away"}</b><span>{d.later && d.when ? `${d.zone}, ${inHowLong(sendAt ?? 0)}` : "Now"}</span></div>
            </div>
            <MassAudience accountId={accountId} caption={d.caption} mediaCount={d.media.length} price={d.price} personalized={d.personalized} needsPrice={needsPrice} later={d.later} when={d.when} reach={reach} mode={d.mode} rules={rulesOf(segment, d.expired)} listIds={d.audience} excludeCount={d.exclude.length} />
          </div>
          <aside className="sm-preview">
            <h4>What the fan sees</h4>
            <MassBubble accountId={accountId} text={d.caption.replace(/\{name\}/g, "babe")} media={d.media} priced={needsPrice && (d.personalized || price > 0)} amount={d.personalized ? "Personalized price" : money(price)} />
            {d.tags.length > 0 && <p className="sm-when-row"><UserIcon /> Tagged: {d.tags.map((t) => t.name).join(", ")}</p>}
            <p className="sm-when-row"><CalendarIcon /> Scheduled for {when}</p>
          </aside>
        </div>
            ) : d.step === 0 ? (
        <div className="sm-main">
          <div className="seg" role="tablist">
            <button type="button" role="tab" aria-selected={d.mode === "suggested"} className={d.mode === "suggested" ? "active" : ""} onClick={() => d.mode !== "suggested" && setSwitching("suggested")}>Suggested audiences</button>
            <button type="button" role="tab" aria-selected={d.mode === "lists"} className={d.mode === "lists" ? "active" : ""} onClick={() => d.mode !== "lists" && setSwitching("lists")}>Fan Lists</button>
          </div>
          {d.mode === "suggested" ? (
            <>
              <p className="muted">Ready-made segments built from spend and activity.</p>
              <div className="sm-segs" role="radiogroup" aria-label="Suggested audiences">
                {SEGMENTS.map((x) => (
                  <button type="button" role="radio" aria-checked={d.segment === x.key} disabled={!!x.off} key={x.key} className={`sm-seg${d.segment === x.key ? " on" : ""}`} onClick={() => set({ segment: x.key })}>
                    <b className="sm-seg-t">{x.name}{x.info && <span title={x.info} className="sm-seg-i"><InfoIcon /></span>}</b>
                    <span><i>Use for</i>{x.use}</span>
                    <span><i>Why?</i>{x.why}</span>
                    {x.off && <small className="muted">{x.off}</small>}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <p className="muted">Sends to everyone in the lists you pick, as they stand when you send. Sizes are this creator&apos;s share, and lists can overlap - the total is what will actually be messaged. Pick none to take all fans.</p>
              {lists.length ? <div className="choices">{lists.map((l) => <button type="button" className={`choice${d.audience.includes(l.id) ? " on" : ""}`} aria-pressed={d.audience.includes(l.id)} key={l.id} onClick={() => set({ audience: toggle(d.audience, l.id), exclude: d.exclude.filter((x) => x !== l.id) })}>{l.data.name}{l.data.count != null ? ` (${l.data.count})` : ""}</button>)}</div> : <div className="empty">No lists yet. Create a fan list to target specific groups - like VIPs, non-spenders, or time-wasters.</div>}
              <div className="sm-box-actions"><button type="button" className="link-btn" onClick={() => setNewList(true)}><PlusIcon /> Create new list</button><button type="button" className="link-btn" onClick={() => setImporting(true)}><UploadCloudIcon /> Import from OnlyFans...</button></div>
            </>
          )}
        </div>
      ) : d.step === 1 ? (
        <div className="sm-main">
          <h3>Refine your target</h3>
          {reach != null && reach > MAX_REACH && (
            <div className="sm-warn" role="alert"><WarnIcon /><div className="grow"><b>This audience is larger than one Super Mass can reach</b><p>Only {MAX_REACH.toLocaleString()} fans will be messaged. Narrow it with exclude lists, or continue with the reduced list.</p></div><button type="button" onClick={() => void reload()}>Recheck audience size</button></div>
          )}
          {(d.mode === "lists" || d.segment === "all") && <div className="row">Take <b>{d.mode === "lists" && d.audience.length ? "the chosen lists" : "All Fans"}</b> from my
            <span className="seg small" role="group" aria-label="Which fans"><button type="button" className={d.expired ? "" : "active"} aria-pressed={!d.expired} onClick={() => set({ expired: false })}>Active</button><button type="button" className={d.expired ? "active" : ""} aria-pressed={d.expired} onClick={() => set({ expired: true })}>Active and Expired</button></span> fans</div>}
          {d.expired && (d.mode === "lists" || d.segment === "all") && <div className="sm-warn soft"><InfoIcon /><span>Expired fans may have limited engagement. Consider targeting them separately with the Expired Fans preset for better results.</span></div>}
          <p className="muted">{d.mode === "suggested" && counts === null ? "Counting this creator's fans..." : `${reach == null ? "All" : Math.min(reach, MAX_REACH).toLocaleString()} fans will be messaged`}</p>
          <h4>Exclude Fan Lists (optional)</h4>
          <div className="sm-box">
            {lists.length ? <div className="choices">{lists.filter((l) => !d.audience.includes(l.id)).map((l) => <button type="button" className={`choice${d.exclude.includes(l.id) ? " on" : ""}`} aria-pressed={d.exclude.includes(l.id)} key={l.id} onClick={() => set({ exclude: toggle(d.exclude, l.id) })}>{l.data.name}{l.data.count != null ? ` (${l.data.count})` : ""}</button>)}</div> : <p className="muted sm-box-empty">No lists yet. Create a fan list to target specific groups - like VIPs, non-spenders, or time-wasters.</p>}
            <div className="sm-box-actions"><button type="button" className="link-btn" onClick={() => setNewList(true)}><PlusIcon /> Create new list</button><button type="button" className="link-btn" onClick={() => setImporting(true)}><UploadCloudIcon /> Import from OnlyFans...</button></div>
          </div>
          <p className="muted fine">Fans whose OnlyFans accounts have gone are left out automatically. A few of the rest may still be unreachable at send time.</p>
        </div>
      ) : d.step === 2 ? (
        <div className="sm-cols">
          <div className="sm-main">
            <div><h3>Create your message</h3><p className="muted">Write a caption and add any media. The price is set at the next step.</p></div>
            <section className="sm-card">
              <div className="sm-card-head"><h4>Caption</h4><button type="button" className="link-btn" onClick={() => setSaved(true)}>Use a saved message</button></div>
              <span className="sm-caption"><textarea rows={3} aria-label="Caption" placeholder="Write your message..." value={d.caption} onChange={(e) => set({ caption: e.target.value })} /><EmojiPicker onPick={(e) => set({ caption: d.caption + e })} /></span>
            </section>
            <section className="sm-card">
              <h4>Media &amp; content</h4>
              <div><button type="button" className="sm-pick" onClick={() => setVault(true)}><ImageIcon /> Select Media from Vault</button></div>
              {d.media.length > 0 && (
                <div className="sm-media-panel">
                  <div className="sm-media-head"><b>{d.media.length} media selected</b><button type="button" className="link-btn" onClick={() => set({ media: [] })}>Deselect all</button></div>
                  <div className="sm-zones">{zone(true, free)}{zone(false, paid)}</div>
                </div>
              )}
            </section>
            <section className="sm-card">
              <h4><UserIcon /> Tag Collaborators</h4>
              <TagCreators accountId={accountId} enabled={d.media.length > 0} value={d.tags} onChange={(tags) => set({ tags })} />
              <p className="muted fine"><InfoIcon /> If this content features other creators, they should be tagged.</p>
            </section>
            <section className="sm-card">
              <h4>Schedule</h4>
              <p className="muted">Your message will be queued and sent at the scheduled time.</p>
              <div className="row">
                <button type="button" className={`sm-pill${d.later ? "" : " on"}`} aria-pressed={!d.later} onClick={() => set({ later: false })}>Now</button>
                <button type="button" className="sm-pill" onClick={() => set({ later: true, when: inOneHour(d.zone) })}>In 1 hour</button>
              </div>
              <div className="sm-when">
                <DateTimePicker label="Send at" disablePast zone={d.zone} value={d.when} onChange={(v) => set({ later: true, when: v })} />
                <ZonePicker value={d.zone} onChange={(z) => set({ zone: z })} />
              </div>
              {scheduleBad && <p className="err sm-price-note">{d.when ? "That time has already passed. Pick a time that is still ahead." : "Pick the date and time to send, or choose Now."}</p>}
            </section>
          </div>
          {preview}
        </div>
      ) : (
        <div className="sm-cols">
          <div className="sm-main">
            <div><h3>Set pricing</h3><p className="muted">{needsPrice ? <>Choose your own price, or use Personalized Pricing&trade; to match each fan&apos;s spending behaviour.</> : "This message is free."}</p></div>
            {needsPrice ? (
            <section className="sm-card sm-pricing">
              <div className={`sm-opt${d.personalized ? " off" : ""}`}>
                <label htmlFor="sm-price">Choose price:</label>
                <span className={`sm-price${d.price && priceBad ? " bad" : ""}`}><span aria-hidden="true">$</span><input id="sm-price" inputMode="decimal" placeholder="10" disabled={d.personalized} value={d.price} onChange={(e) => set({ price: e.target.value.replace(/[^0-9.]/g, "").slice(0, 6) })} /></span>
              </div>
              <span className="sm-or" aria-hidden="true">OR</span>
              <label className="sm-opt sm-opt-sw">
                <input type="checkbox" role="switch" checked={d.personalized} onChange={(e) => set({ personalized: e.target.checked })} />
                <span><b>Use Personalized Pricing&trade;</b><small className="muted">Target each fan with a price that matches their spending behaviour.</small></span>
              </label>
              <div className="sm-pricing-note">{!d.personalized && (d.price && priceBad ? <p className="err sm-price-note">The price must be between {money(MIN_PRICE)} and {money(MAX_PRICE)}.</p> : <p className="muted fine sm-price-note">From ${MIN_PRICE.toFixed(2)} to ${MAX_PRICE.toFixed(2)}.</p>)}</div>
            </section>
            ) : (
            <section className="sm-card"><h4>No price needed</h4><p className="muted">Nothing in this message is paid: {d.media.length ? "all of the media is free" : "it has no media"}, so there is nothing to charge for. To charge for a picture or video, move it to Paid in the Message step.</p></section>
            )}
          </div>
          {preview}
        </div>
      )}
      {ask && <ConfirmBox title={d.later ? "Schedule this mass message?" : "Send this mass message?"} text={`It goes to ${ask.count.toLocaleString()} ${ask.count === 1 ? "fan" : "fans"} ${d.later ? `at ${when}` : "right now"}, ${needsPrice ? `for ${money(price)}` : "for free"}.`} sub={d.later ? "You can cancel it here until it goes out." : "It cannot be taken back from Fan Desk."} yes={`${d.later ? "Schedule for" : "Send to"} ${ask.count.toLocaleString()} ${ask.count === 1 ? "fan" : "fans"}`} no="Not yet" onYes={() => void reallySend()} onNo={() => setAsk(null)} />}
      {switching && <ConfirmBox title="Switch audience mode?" text="Your selected audience and prices are cleared." sub="Message and media stay." yes="Switch" no="Keep current audience" danger={false} onYes={() => switchMode(switching)} onNo={() => setSwitching(null)} />}
      {saved && <SavedMessagePicker accountId={accountId} onClose={() => setSaved(false)} onPick={(m) => { setSaved(false); if (d.caption.trim() || d.media.length) setTpl(m); else useSaved(m); }} />}
      {tpl && <ConfirmBox title="Replace what you wrote?" text={`"${tpl.title || "This saved message"}" will replace your caption, media and price.`} sub="You can still change all of it afterwards." yes="Replace" no="Keep mine" danger={false} onYes={() => { useSaved(tpl); setTpl(null); }} onNo={() => setTpl(null)} />}
      {vault && <VaultPicker accountId={accountId} selected={d.media} onDone={(m) => set({ media: m })} onClose={() => setVault(false)} />}
      {newList && <NewListDialog accountId={accountId} onClose={() => setNewList(false)} onCreated={(l) => { void reload(); if (l.id !== null && d.step === 0) set({ audience: [...d.audience, l.id] }); }} />}
      {importing && <ImportFromOnlyFans accountId={accountId} onClose={() => setImporting(false)} onImport={(n, l) => run(async () => { await call("POST", `/api/accounts/${enc(accountId)}/creator/lists/import`, { name: n, ofId: l.id }); await reload(); })} />}
    </>
  );
  return embedded ? (
    <div className="sm-embed">
      <div className="sm-embed-body">{body}</div>
      <div className="sm-embed-foot">{footer}</div>
    </div>
  ) : (
    <Modal size="xl" title="New Super Mass" onClose={close} footer={footer}>
      <div className="sm-modal-body">{body}</div>
    </Modal>
  );
}
