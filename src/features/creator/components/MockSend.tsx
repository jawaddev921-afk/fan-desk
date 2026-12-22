"use client";
import { money } from "@/lib/client/format.ts";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/common/Avatar.tsx";
import { ClockIcon, SearchIcon } from "@/components/common/icons.tsx";
import { clockText, inHowLong } from "@/lib/client/schedule.ts";
import { MassBubble } from "./MassBubble.tsx";
import { useAudience, type AudienceRule } from "./useAudience.tsx";
import type { FanPreview } from "../types.ts";

type Media = { id: string; type: string; free?: boolean };
type Fan = FanPreview["fans"][number];
const nameOf = (f: Fan) => f.name || f.username || "babe";

/**
 * What a Super Mass looks like once it is "sent", without sending anything: one line that says what went to whom and when, a few fans' chats with the message as it
 * lands (their name filled in, the pictures locked behind the price), and for the open chat what happened (bought or not), with a button to make the fan buy.
 * For the Try Jazz playground.
 */
export function MockSend({ accountId, caption, media, price, personalized, when, sendAt, zone, audience, count, mode, rules, listIds, tagged }: { accountId: string; caption: string; media: Media[]; price: string; personalized: boolean; when: string; /** when it goes out (ms), null = right away */ sendAt: number | null; zone: string; audience: string; count: number | null; mode: "suggested" | "lists"; rules: AudienceRule[]; listIds: number[]; tagged: string[] }) {
  const [phase, setPhase] = useState<"sending" | "done">("sending");
  const [q, setQ] = useState("");
  const fans = useAudience(accountId, mode, rules, listIds, q) ?? [];
  const [open, setOpen] = useState(0);
  const [bought, setBought] = useState<string[]>([]); // the sample fans who bought it
  const [clock, setClock] = useState(() => Date.now()); // the practice clock: starts now, the buttons move it on
  const delivered = sendAt === null || clock >= sendAt; // a scheduled message is not in the chats until the clock reaches its time
  useEffect(() => {
    const t = setTimeout(() => setPhase("done"), 1100);
    return () => clearTimeout(t);
  }, []);

  const fan = fans[Math.min(open, Math.max(0, fans.length - 1))];
  const priced = media.some((m) => !m.free) && (personalized || Number(price) > 0);
  const amount = personalized ? "Personalized price" : money(price);
  const textFor = (f: Fan | undefined) => caption.replace(/\{name\}/g, f ? nameOf(f) : "babe");
  const has = !!fan && bought.includes(fan.id);
  const toggle = () => fan && setBought(has ? bought.filter((x) => x !== fan.id) : [...bought, fan.id]);
  const paidCount = fans.filter((f) => bought.includes(f.id)).length;

  if (phase === "sending") return <div className="mock-send"><div className="mock-status"><span className="mock-spin" aria-hidden="true" /> Sending to {audience}...</div></div>;
  return (
    <div className="mock-send">
      <div className="mock-status done">
        <span className="grow"><b>{delivered ? "Delivered." : "Scheduled."}</b> {delivered ? "Sent" : "Will go"} to {count == null ? "all fans" : `${count.toLocaleString()} ${count === 1 ? "fan" : "fans"}`} ({audience}), {priced ? `${amount}, ` : ""}{sendAt === null ? "right away" : delivered ? `on schedule (${when})` : `at ${when}, ${inHowLong(sendAt, clock)}`}.</span>
        <span className="chip">Nothing was sent to anyone</span>
      </div>
      <div className="mock-clock" aria-label="Practice clock">
        <span className="mock-clock-t"><ClockIcon /><b>{clockText(clock, zone)}</b><small className="muted">{zone}</small></span>
        {[["+1 min", 60_000], ["+10 min", 600_000], ["+1 hr", 3_600_000], ["+8 hr", 28_800_000], ["+1 day", 86_400_000]].map(([label, ms]) => <button type="button" className="sm-pill" key={String(label)} onClick={() => setClock(clock + Number(ms))}>{label}</button>)}
        {sendAt !== null && !delivered && <button type="button" onClick={() => setClock(sendAt)}>Skip to the send time</button>}
      </div>
      <div className="mock-cols">
        <div className="mock-side">
          <label className="search-box mock-search"><SearchIcon /><input aria-label="Search the fans" placeholder="Search fans" value={q} onChange={(e) => { setQ(e.target.value); setOpen(0); }} /></label>
          <div className="mock-fans" role="tablist" aria-label="Fans who got it">
          {fans.length === 0 && <p className="muted">{q ? "No fan matches that search." : "No fans to show."}</p>}
          {fans.map((f, i) => (
            <button type="button" role="tab" aria-selected={i === open} key={f.id} className={`mock-fan${i === open ? " on" : ""}`} onClick={() => setOpen(i)}>
              <Avatar name={nameOf(f)} id={f.id} />
              <span className="grow"><b>{nameOf(f)}</b><small>{caption.trim() ? Array.from(textFor(f)).slice(0, 38).join("") : "Media"}</small></span>
              <small className="muted">now</small>
            </button>
          ))}
          </div>
          {count != null && fans.length > 0 && fans.length < count && <small className="muted">Showing the first {fans.length} of {count.toLocaleString()}</small>}
        </div>
        <div className="mock-chat" aria-label="Mock chat">
          <div className="mock-chat-head">{fan ? <><Avatar name={nameOf(fan)} id={fan.id} /><b>{nameOf(fan)}</b></> : <b>Chat</b>}<span className="chip">Mock</span></div>
          <div className="mock-log">{!delivered && <p className="muted mock-wait">Not delivered yet. It goes out {sendAt !== null ? inHowLong(sendAt, clock) : "soon"}: move the clock on to see it arrive.</p>}{delivered && <MassBubble accountId={accountId} text={textFor(fan)} media={media} priced={priced} amount={amount} bought={has} />}{delivered && tagged.length > 0 && <p className="mock-tagged muted">Tagged: {tagged.join(", ")}</p>}</div>
        </div>
        <aside className="mock-result" aria-label="What happened">
          <h4>{fan ? nameOf(fan) : "This chat"}</h4>
          {!delivered ? <p className="muted fine">It reaches the fans when the clock reaches the send time.</p> : priced ? (
            <>
              <span className={`mock-state${has ? " paid" : ""}`}>{has ? "Bought it" : "Has not bought it yet"}</span>
              <button type="button" onClick={toggle}>{has ? "Undo" : "Fan buys it"}</button>
              <p className="muted fine">Shows this chat after the fan pays.</p>
            </>
          ) : <p className="muted fine">There is no price on this message, so there is nothing to buy.</p>}
          {priced && fans.length > 0 && <p className="mock-tally"><b>{paidCount} of {fans.length}</b> fans shown bought it</p>}
        </aside>
      </div>
    </div>
  );
}
