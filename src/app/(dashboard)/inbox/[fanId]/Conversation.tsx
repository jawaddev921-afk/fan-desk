"use client";
import { money } from "@/lib/client/format.ts";
import { Loading } from "@/components/common/Loading.tsx";
import Link from "next/link";
import { AI_NAME } from "@/config/ai.ts";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Composer } from "@/features/assistant/components/Composer.tsx";
import { DraftCard } from "@/features/assistant/components/DraftCard.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { can } from "@/features/accounts/types.ts";
import { fanName, avatarSrc, inboxLink } from "@/features/inbox/components/FanListItem.tsx";
import { FanInsights } from "@/features/inbox/components/FanInsights.tsx";
import { FanPanel } from "@/features/inbox/components/FanPanel.tsx";
import { lockedLabel, readMessage } from "@/features/inbox/schema.ts";
import { CloseIcon, HourglassIcon, LinkIcon, LockIcon, SearchIcon, UsersIcon, VideoIcon, WorkflowIcon } from "@/components/common/icons.tsx";
import { Nickname } from "@/features/inbox/components/Nickname.tsx";
import { ManagerStrip } from "./ManagerStrip.tsx";
import type { FanDetail } from "@/app/api/_lib/views.ts";
import type { MediaView, MessageView } from "@/features/inbox/types.ts";
import { Avatar } from "@/components/common/Avatar.tsx";
import { Select } from "@/components/common/Select.tsx";
import { useDialogs } from "@/components/common/Dialogs.tsx";
import { ApiError, enc, keepSame } from "@/lib/client/api.ts";
import { useInbox } from "../inbox-context.tsx";

// One fan's chat: the messages, the AI's drafts waiting for approval, and the box to answer yourself.
// It mixes the inbox feature (messages) with the assistant feature (drafts, replies), so it lives in the app layer.
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const IDLE_AFTER_MS = 2 * 60_000;

export const Conversation = memo(function Conversation({ fanId }: { fanId: string }) {
  const { me, account, call, run, refreshMe, setFlash } = useSession();
  const { reload, chats } = useInbox();
  const { confirm, prompt } = useDialogs();
  const accountId = account?.accountId;
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [find, setFind] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const accountBase = accountId ? `/api/accounts/${enc(accountId)}` : "";
  const base = accountId ? `${accountBase}/fans/${enc(fanId)}` : "";
  const [detail, setDetail] = useState<FanDetail | null>(chats.get(base) ?? null);

  const load = useCallback(async () => {
    if (!base) return;
    try {
      const next = await call<FanDetail>("GET", base);
      chats.set(base, next);
      if (chats.size > 30) chats.delete(chats.keys().next().value!);
      setDetail(next.fan.remind_at == null ? keepSame<FanDetail | null>(next) : next); // a reminder turns due by the clock, not by a change
      setMissing(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setMissing(true);
      else throw err;
    }
  }, [base, call, chats]);

  // Opening a chat reads that one chat again in the background (new messages, fresh media links); what is stored shows at once.
  useEffect(() => {
    if (!base) return;
    call<{ imported: number }>("POST", `${base}/refresh`).then(async (r) => { if (r.imported > 0) await load(); }).catch(() => {});
  }, [base, call, load]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const writing = !!detail?.jazzWriting;
  const active = writing || !!detail?.outbox.some((o) => o.status === "queued" || o.status === "sending");
  const lastId = detail?.messages.at(-1)?.id;
  const lastBusy = useRef(0); // the last time someone moved or typed here, or a message came in
  useEffect(() => { lastBusy.current = Date.now(); }, [lastId, active]);
  useEffect(() => {
    let asked = Date.now();
    const ask = () => { asked = Date.now(); load().catch(() => {}); };
    const t = setInterval(() => {
      const every = active ? 2000 : Date.now() - lastBusy.current < IDLE_AFTER_MS ? 4000 : 10_000; // a reply on its way shows as soon as it is there; a chat nobody touches asks less often
      if (!document.hidden && Date.now() - asked >= every - 100) ask();
    }, 2000);
    const back = () => {
      const was = lastBusy.current;
      lastBusy.current = Date.now();
      if (!document.hidden && lastBusy.current - was >= IDLE_AFTER_MS) ask(); // back after a while: up to date at once
    };
    const signs = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "focus"] as const;
    for (const s of signs) window.addEventListener(s, back, { passive: true });
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(t);
      for (const s of signs) window.removeEventListener(s, back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [load, active]);

  const pending = detail?.outbox.filter((o) => ["draft", "unknown", "failed"].includes(o.status)) ?? [];
  const leaving = detail?.outbox.filter((o) => o.source === "assistant" && (o.status === "queued" || o.status === "sending")) ?? []; // written, waiting its few seconds before it goes out
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight; // newest at the bottom, only when something new arrived
  }, [lastId, pending.length, leaving.length, writing, fanId]);

  // After any change: show it here, update the list, and refresh the waiting count in the top bar.
  async function afterChange() {
    reload();
    void refreshMe().catch(() => {});
    await load();
  }
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    await run(async () => {
      await fn();
      await afterChange();
    });
    setBusy(false);
  }

  const inBox = pending.filter((o) => o.status === "draft").at(-1); // the newest draft waits in the reply box, not as a card
  if (missing) return <div className="empty">This chat was not found for the selected account.</div>;
  if (!detail) return <Loading />;
  const { fan, messages } = detail;
  const perms = me?.team.permissions ?? [];
  const canTakeOver = perms.includes("inbox.take_over");
  const canAssign = perms.includes("team.assign_creators");
  const canReply = perms.includes("inbox.reply") || (canTakeOver && fan.assigned_user_id === me?.userId); // someone who only takes over answers a chat once it is theirs
  const myRole = me?.role === "owner" ? "Owner" : (me?.team.role ?? "");
  const nudgeTo = myRole === "Team Manager" ? "chatter" : myRole === "Supervisor" || myRole === "Owner" ? "manager" : null;
  const canJazz = perms.includes("jazz.use");
  const canNotes = perms.includes("inbox.notes");
  const canApprove = perms.includes("outbox.approve");
  const canLibrary = perms.includes("library.use");
  const canRelease = perms.includes("izzy.turn_on_escalated");

  const jazzOn = fan.mode === "assistant" && (!!account?.aiEnabled || !!fan.ai_on);
  const sendMode = fan.ai_mode ?? account?.sendMode ?? "draft";
  const jazz = fan.mode === "human" ? "paused: a person has this chat" : jazzOn ? (sendMode === "auto" ? (account?.autoPaused ? "auto-send is paused: replies wait as drafts" : "answers this chat by itself") : "writes drafts for this chat") : "is off for this chat";
  const setSendMode = async (to: string) => {
    if (to === sendMode || (to === "auto" && !(await confirm(`${AI_NAME} answers ${fanName(fan)} by itself. Nobody reads a message before it goes out.`, "Use auto-send")))) return;
    await act(() => call("POST", `${base}/jazz`, { on: true, sendMode: to }));
  };
  const mayJazz = jazzOn ? ["inbox.reply", "izzy.turn_off", "izzy.turn_on_escalated"].some((p) => (perms as string[]).includes(p)) : (account?.aiEnabled || perms.includes("izzy.setup_settings")) && (fan.mode === "assistant" || canRelease);
  return (
    <>
      <div className="chat-col">
      <div className="detail-head">
        <Link {...inboxLink("/inbox")} className="back" aria-label="Back to the list">&larr;<span className="back-label"> Inbox</span></Link>
        <Avatar name={fanName(fan)} id={fan.fan_id} src={avatarSrc(fan)} />
        <div className="who-fan">
          <div className="who-line">
            <h2 className="who-name" title={fanName(fan)}>{fanName(fan)}</h2>
            {canNotes && <Nickname value={fan.nickname ?? ""} onSave={(nickname) => act(() => call("PATCH", base, { nickname }))} />}
          </div>
          <div className="who-sub">
            {Number(fan.total_spend) > 0 && <b className="spend">{money(fan.total_spend)} spent</b>}
            {fan.mode === "human" && <span className="tag human">with a person</span>}
            {detail.cooling && <span className="tag ai" title="7 days without a message, mass messages aside">Cooling</span>}
            {fan.assigned_name && <span className="who-holder" title={fan.assigned_by_name ? `Assigned by ${fan.assigned_by_name}` : undefined}><UsersIcon /> <span>{fan.assigned_name}</span></span>}
            {fan.remind_at != null && (
              <span className={`tag ${fan.remind_at <= Date.now() ? "need" : "ai"}`}>
                {fan.remind_at <= Date.now() ? "Reminder" : `Reminder ${new Date(fan.remind_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
                {canNotes && <button type="button" className="tag-x" aria-label="Clear the reminder" onClick={() => void act(() => call("PATCH", base, { remindMinutes: null }))}>&times;</button>}
              </span>
            )}
          </div>
        </div>
        {(jazzOn || mayJazz) && <div className={`jazz-ctl${jazzOn ? " on" : ""}`}>
          <label className="chat-jazz" title={jazzOn ? `${AI_NAME} ${sendMode === "auto" ? "answers" : "writes drafts for"} this chat` : `Switch ${AI_NAME} on for this chat only`}><span className="jazz-av" aria-hidden="true">{AI_NAME.charAt(0)}</span><b>{AI_NAME}</b><input type="checkbox" role="switch" aria-label={`${AI_NAME} for this chat`} checked={jazzOn} disabled={busy || !mayJazz} onChange={(e) => { const on = e.target.checked; void act(() => call("POST", `${base}/jazz`, { on })); }} /></label>
          {jazzOn && perms.includes("izzy.setup_settings") && <span className="chat-mode"><Select ariaLabel="How replies go out in this chat" value={sendMode} disabled={busy} onChange={(v) => void setSendMode(v)} options={[{ value: "draft", label: "Draft" }, { value: "auto", label: "Auto-send" }]} /></span>}
        </div>}
        <div className="head-tools">
          {canReply && (
            <button type="button" className="help-btn" title="Ask for help: tell the Team Manager you need help with this chat" aria-label="Ask for help with this chat" onClick={() => void run(async () => {
              const note = await prompt("What do you need help with? (optional) The Team Manager is told about this chat.", { optional: true, title: "Ask for help" });
              if (note === null) return;
              await call("POST", `${base}/help`, { note });
              setFlash({ kind: "ok", text: "Asked. They will see it on the Team tab." });
            })}><UsersIcon /> <span>Help</span></button>
          )}
          {perms.includes("izzy.setup_content") && (
            <button type="button" className="icon-btn" aria-label="Let scripts start again" title="Let scripts start again for this fan (for testing)" disabled={busy} onClick={() => void act(async () => {
              if (!(await confirm(`${fanName(fan)} can get every script once more, from its first step. Use this on a test chat.`, "Let scripts start again"))) return;
              await call("POST", `${base}/reset-scripts`);
              setFlash({ kind: "ok", text: "Scripts can start again in this chat." });
            })}><WorkflowIcon /></button>
          )}
          <button className={`icon-btn${findOpen ? " on" : ""}`} aria-label="Search in this chat" aria-expanded={findOpen} title="Search in this chat" onClick={() => { setFindOpen((v) => !v); setFind(""); }}><SearchIcon /></button>
          <a className="icon-btn" href={`https://onlyfans.com/my/chats/chat/${encodeURIComponent(fan.fan_id)}`} target="_blank" rel="noreferrer" aria-label="Open this chat on OnlyFans" title="Open this chat on OnlyFans"><LinkIcon /></a>
          <Link className="icon-btn close-chat" {...inboxLink("/inbox")} aria-label="Close this chat" title="Close this chat"><CloseIcon /></Link>
        </div>
      </div>
      {findOpen && <div className="find-bar"><input autoFocus type="search" aria-label="Search in this chat" placeholder="Search in this chat" value={find} onChange={(e) => setFind(e.target.value)} /></div>}
      <div className="scroll" ref={scroller}>
        {(fan.ai_summary || fan.handoff_reason) && (
          <div className="ai-note">
            {fan.ai_summary && <><b>Summary:</b> {fan.ai_summary}</>}
            {fan.handoff_reason && <>{fan.ai_summary && <br />}<b>Handed to a person:</b> {fan.handoff_reason}</>}
          </div>
        )}
        <FanInsights facts={detail.facts} base={base} changed={load} />
        {messages.filter((m) => !find.trim() || m.text.toLowerCase().includes(find.trim().toLowerCase())).map((m) => {
          const note = readMessage(m.text);
          if (note.kind === "payment") return <div key={m.id} className="msg system"><span className="pay-chip">{note.label}{note.amount != null ? ` \u00b7 ${money(note.amount)}` : ""}</span></div>;
          return (
          <div key={m.id} className={`msg ${m.source === "system" ? "system" : m.direction}${ppv(m) ? (m.opened ? " ppv paid" : " ppv unpaid") : ""}`}>
            {!m.blurred && m.media.some((x) => x.locked) && <LockedMedia items={m.media.filter((x) => x.locked)} />}
            <MediaGrid lock={ppv(m) && !m.opened} hidden={m.blurred} items={m.blurred ? m.media : m.media.filter((x) => !x.locked)} srcOf={(x) => (x.viewable && !x.locked && !x.gone ? `${accountBase}/media?message=${m.id}&media=${encodeURIComponent(x.id)}${m.blurred ? "&blurred" : ""}` : null)} />
            {note.kind === "tip" && <span className="pay-chip">Tip{note.amount != null ? ` \u00b7 ${money(note.amount)}` : ""}</span>}
            {note.kind === "tip" ? (note.text && <div>{note.text}</div>) : note.kind === "text" ? note.text : null}
            {note.kind === "media-only" && m.media.length === 0 && <span className="media-tag">{note.count} media</span>}
            <span className="msg-foot"><span>{m.direction === "out" ? (m.sentBy ? `Sent by ${m.sentBy}` : m.source === "assistant" ? AI_NAME : "") : ""}</span><time dateTime={new Date(m.created_at).toISOString()}>{clock(m.created_at)}</time></span>
            {ppv(m) && <div className="ppv-bar"><LockIcon /><b>{money(m.price!)} {m.opened ? "paid" : "not paid yet"}</b>{!m.opened && <HourglassIcon />}</div>}
            {m.blurred && <div className="ppv-bar"><LockIcon /><b>Another creator&apos;s content{m.price ? ` \u00b7 ${money(m.price)}` : ""}</b></div>}
          </div>
          );
        })}
        {leaving.map((o) => <div key={o.id} className="msg out leaving" role="status">{o.text}<span className="msg-foot"><span>{AI_NAME} is about to send this</span></span></div>)}
        {writing && !leaving.length && <div className="msg out leaving" role="status"><span className="sim-typing" aria-hidden="true"><i /><i /><i /></span><span className="msg-foot"><span>{AI_NAME} is writing…</span></span></div>}
        {pending.filter((o) => !(canReply && canApprove && o === inBox)).map((o) => (
          <DraftCard
            key={o.id}
            item={o}
            busy={busy}
            onApprove={(text) => void act(() => call("POST", `/api/outbox/${o.id}/approve`, { text }))}
            onReject={() => void act(() => call("POST", `/api/outbox/${o.id}/reject`, {}))}
            canApprove={canApprove}
          />
        ))}
      </div>
      {canReply ? (
        <Composer
          status={jazz}
          mode={fan.mode}
          busy={busy}
          canConfigure={me?.role !== "chatter"}
          canJazz={canJazz}
          canNotes={canNotes}
          canLibrary={canLibrary}
          canRelease={canRelease}
          accountBase={accountBase}
          chatBase={base}
          fanName={fan.name || fan.username}
          onTakeover={() => void act(() => call("POST", `${base}/takeover`))}
          onRelease={() => void act(() => call("POST", `${base}/release`))}
          onWrite={async (hints) => {
            let text: string | null = null;
            await run(async () => { text = (await call<{ text: string }>("POST", `${base}/write`, hints)).text; });
            return text;
          }}
          accountId={accountId ?? ""}
          onRemind={(minutes) => act(() => call("PATCH", base, { remindMinutes: minutes }))}
          draft={canApprove ? inBox : undefined}
          onApprove={async (id, text) => {
            let ok = false;
            await run(async () => {
              await call("POST", `/api/outbox/${id}/approve`, { text });
              ok = true;
              await afterChange();
            });
            return ok;
          }}
          onReject={(id) => act(() => call("POST", `/api/outbox/${id}/reject`, {}))}
          onSend={async (text, extra) => {
            let sent = false;
            await run(async () => {
              await call("POST", `${base}/reply`, { text, ...extra });
              sent = true;
              await afterChange();
            });
            return sent;
          }}
        />
      ) : (
        canAssign || canTakeOver
          ? <ManagerStrip accountId={accountId ?? ""} fanId={fanId} base={base} holder={fan.assigned_name ?? null} holderId={fan.assigned_user_id ?? null} canAssign={canAssign} canTakeOver={canTakeOver} nudgeTo={nudgeTo} onChanged={afterChange} />
          : <div className="composer-locked">You can read this chat. Chatters answer chats.</div>
      )}
      </div>
      <FanPanel fan={fan} jazzOn={jazzOn} facts={detail.facts} flows={detail.flows} flowList={detail.flowList} payments={detail.payments} messages={messages} topPercent={detail.topPercent} base={base} changed={load}
        thumbs={(m) => m.media.slice(0, 3).map((x) => {
          const src = x.viewable && !x.locked && !x.gone ? `${accountBase}/media?message=${m.id}&media=${encodeURIComponent(x.id)}${m.blurred ? "&blurred" : ""}` : null; // only so that a clear copy in the browser's cache is not used: the server blurs by itself
          if (!src) return <span key={x.id} className="ph-thumb lock" aria-label={`${x.type} not available`}><LockIcon /></span>;
          return x.type === "video" || x.type === "gif" ? <span key={x.id} className="ph-thumb lock" aria-label={x.type}><VideoIcon /></span> : <img key={x.id} className="ph-thumb" src={src} alt="" loading="lazy" />;
        })}
      />
    </>
  );
});

const MAX_SHOWN = 9;
const ppv = (m: MessageView) => m.direction === "out" && (m.price ?? 0) > 0; // a paid message he was sent: a bar under it says if he bought it
const length = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const shapeOf = (x: MediaView) => (x.width && x.height ? (x.height / x.width > 1.15 ? "portrait" : x.height / x.width < 0.87 ? "landscape" : "square") : "square");

/**
 * The pictures and videos of one message in neat boxes (a collage): one picture keeps its shape (portrait, landscape or square) in a box of a fixed width;
 * two are side by side; three are one wide and two square; four a 2 x 2; more a grid of three columns with "+N" on the last one. Audio is a player under them.
 * `hidden` = another creator's content: the same boxes, a photo as the blur the server made, anything else (video, not bought) a frosted box.
 */
function MediaGrid({ items, srcOf, lock = false, hidden = false }: { items: MediaView[]; srcOf: (x: MediaView) => string | null; lock?: boolean; hidden?: boolean }) {
  const audio = items.filter((x) => x.type === "audio");
  const visual = items.filter((x) => x.type !== "audio");
  const n = visual.length;
  const shown = visual.slice(0, n > MAX_SHOWN ? MAX_SHOWN : n);
  return (
    <>
      {n > 0 && (
        <div className={`media-grid ${n > 4 ? "many" : `n${n}`}`}>
          {shown.map((x, i) => (
            <span key={x.id} className={`cell ${n === 1 ? shapeOf(x) : n === 3 && i === 0 ? "wide" : "square"}`}>
              {hidden && !srcOf(x) ? <span className="cell-frost" role="img" aria-label={`Hidden ${x.type}`}>{x.type === "photo" ? <LockIcon /> : <VideoIcon />}</span> : <MediaItem item={x} src={srcOf(x)} />}
              {(x.type === "video" || x.type === "gif") && x.duration ? <span className="dur"><VideoIcon /> {length(x.duration)}</span> : null}
              {lock && <span className="cell-lock" aria-label="Not paid yet"><LockIcon /></span>}
              {n > MAX_SHOWN && i === MAX_SHOWN - 1 && <span className="more-n">+{n - MAX_SHOWN + 1}</span>}
            </span>
          ))}
        </div>
      )}
      {audio.map((x) => <MediaItem key={x.id} item={x} src={srcOf(x)} />)}
    </>
  );
}

/**
 * A photo/gif/video/audio in a message. Locked (paid) media is only labelled; viewable media comes through our media route. Until the
 * file has loaded the page shows a shimmering box of the right size, then the picture sharpens in (blur-up). A file that does not load is
 * tried again by itself (a few times with growing pauses, about 40 seconds in all: a connection to the provider times out now and then, and an old picture can need a long search), then a "Retry" button appears. The
 * file is tried as what the message says it is; a "video" that is really a picture (a preview) is then tried as a picture.
 */
const RETRY_PAUSES = [1500, 3000, 6000, 10_000, 15_000];
function MediaItem({ item, src }: { item: MediaView; src: string | null }) {
  const asVideo = item.type === "video" || item.type === "gif";
  const [as, setAs] = useState<"first" | "picture" | "failed">("first");
  const [attempt, setAttempt] = useState(0); // 0 = first try; a changed address makes the browser fetch again
  const [loaded, setLoaded] = useState(false);
  const label = item.locked ? `Locked ${item.type}${item.price ? ` \u00b7 ${money(item.price)}` : ""}` : item.type;
  if (item.gone) return <span className="media-tag">{item.type} removed from the chat</span>; // the sender deleted it: nothing to retry
  if (!src) return <span className="media-tag">{label}</span>;
  if (as === "failed") {
    return (
      <button type="button" className="media-tag retry" onClick={() => { setAs("first"); setAttempt(0); setLoaded(false); }}>
        {item.type} unavailable &middot; Retry
      </button>
    );
  }
  const url = attempt ? `${src}&retry=${attempt}` : src;
  const onError = () => {
    if (as === "first" && asVideo && attempt === 0) setAttempt(1); // once more, sent by the site itself (`retry`)
    else if (as === "first" && asVideo) setAs("picture"); // a "video" that is really a picture
    else if (attempt < RETRY_PAUSES.length) window.setTimeout(() => setAttempt((n) => n + 1), RETRY_PAUSES[attempt]); // try again after a pause (an old picture may need a long search in the background)
    else setAs("failed");
  };
  const onLoad = () => setLoaded(true);
  const sized = item.width && item.height ? { width: item.width, height: item.height } : {};
  const box = `media-box${loaded ? " done" : ""}${sized.width ? "" : " unsized"}`;
  if (as === "first" && item.type === "audio") return <audio key={attempt} className="msg-audio" src={url} controls preload="none" onError={onError} />;
  // Nothing of a video is loaded until someone presses play: every byte passes through our server and is paid for. OnlyFans "gifs" are short mp4 videos.
  if (as === "first" && asVideo) return <span className={`media-box done${sized.width ? "" : " unsized"}`}><video key={attempt} className="msg-media" src={url} {...sized} controls loop={item.type === "gif"} playsInline preload="none" onError={onError} /></span>;
  return <span className={box}><img key={attempt} className="msg-media" src={url} {...sized} alt={label} loading="lazy" decoding="async" onError={onError} onLoad={onLoad} /></span>;
}

/** The paid media of a message: the provider gives no picture, so this is a frosted box of the right shape with a lock and the words. */
function LockedMedia({ items }: { items: MediaView[] }) {
  const one = items.length === 1 && items[0].width && items[0].height ? items[0] : null;
  return (
    <span className={`locked-box${one ? "" : " wide"}`} role="img" aria-label={lockedLabel(items)}>
      {one && <svg className="locked-shape" viewBox={`0 0 ${one.width} ${one.height}`} aria-hidden="true" />}
      <span className="locked-words"><LockIcon /> {lockedLabel(items)}</span>
    </span>
  );
}
