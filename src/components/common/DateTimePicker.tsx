"use client";
import { useEffect, useRef, useState } from "react";
import { wallNow } from "@/lib/client/schedule.ts";
import { CalendarIcon } from "./icons.tsx";

const pad = (n: number) => String(n).padStart(2, "0");
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const toLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
/** "December 18th 2026, 12:03 am" */
const longDate = (d: Date) => `${d.toLocaleString("en-US", { month: "long" })} ${ordinal(d.getDate())} ${d.getFullYear()}, ${d.toLocaleString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase()}`;
const WEEK = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

/** A date and time field (value like `2026-12-18T00:03`, empty for none): a month calendar with an hour and a minute column, and OK. */
export function DateTimePicker({ value, onChange, label, disablePast = false, zone }: { value: string; onChange: (v: string) => void; label: string; /** days and times before now cannot be picked */ disablePast?: boolean; /** "now" is the wall clock of this time zone (the browser's if none) */ zone?: string }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => new Date());
  const [view, setView] = useState(() => new Date());
  const [floor, setFloor] = useState(() => new Date()); // now, when the box was opened: nothing earlier can be picked
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); } }; // closes this box only, not the dialog around it
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  useEffect(() => { // bring the chosen hour and minute into view
    if (!open) return;
    box.current?.querySelectorAll<HTMLElement>(".dtp-col .on").forEach((el) => { const col = el.parentElement!; col.scrollTop = el.offsetTop - col.clientHeight / 2; });
  }, [open]);
  const show = () => {
    const now = zone ? wallNow(zone) : new Date();
    setFloor(now);
    const d = value && (!disablePast || new Date(value) >= now) ? new Date(value) : now;
    setDraft(d);
    setView(new Date(d.getFullYear(), d.getMonth(), 1));
    setOpen(true);
  };
  const first = new Date(view.getFullYear(), view.getMonth(), 1);
  const days = Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay() + i));
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayPast = (d: Date) => disablePast && startOfDay(d) < startOfDay(floor);
  const sameFloorDay = disablePast && sameDay(draft, floor);
  const hourPast = (h: number) => sameFloorDay && h < floor.getHours();
  const minutePast = (m: number) => sameFloorDay && (draft.getHours() < floor.getHours() || (draft.getHours() === floor.getHours() && m < floor.getMinutes()));
  const tooEarly = (d: Date) => disablePast && d < new Date(floor.getFullYear(), floor.getMonth(), floor.getDate(), floor.getHours(), floor.getMinutes());
  const atFloor = (d: Date) => (tooEarly(d) ? new Date(floor.getFullYear(), floor.getMonth(), floor.getDate(), floor.getHours(), floor.getMinutes()) : d); // a pick that lands before now becomes now
  const canGoBack = (months: number) => !disablePast || new Date(view.getFullYear(), view.getMonth() + months + 1, 0) >= startOfDay(floor);
  const move = (months: number) => setView(new Date(view.getFullYear(), view.getMonth() + months, 1));
  const pick = (d: Date) => setDraft(atFloor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), draft.getHours(), draft.getMinutes())));
  const time = (h: number, m: number) => setDraft(atFloor(new Date(draft.getFullYear(), draft.getMonth(), draft.getDate(), h, m)));
  return (
    <div className="dtp" ref={box}>
      <button type="button" className="dtp-field" aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={show}>
        <span className="grow">{value ? longDate(new Date(value)) : <span className="muted">Select date</span>}</span><CalendarIcon />
      </button>
      {open && (
        <div className="dtp-pop" role="dialog" aria-label="Pick a date and time">
          <div className="dtp-body">
            <div className="dtp-cal">
              <div className="dtp-nav">
                <button type="button" aria-label="Previous year" disabled={!canGoBack(-12)} onClick={() => move(-12)}>&laquo;</button>
                <button type="button" aria-label="Previous month" disabled={!canGoBack(-1)} onClick={() => move(-1)}>&lsaquo;</button>
                <b className="grow">{view.toLocaleString("en-US", { month: "short" })} {view.getFullYear()}</b>
                <button type="button" aria-label="Next month" onClick={() => move(1)}>&rsaquo;</button>
                <button type="button" aria-label="Next year" onClick={() => move(12)}>&raquo;</button>
              </div>
              <div className="dtp-grid">
                {WEEK.map((w) => <span className="dtp-wd" key={w}>{w}</span>)}
                {days.map((d) => <button type="button" key={d.getTime()} disabled={dayPast(d)} className={`dtp-day${d.getMonth() !== view.getMonth() ? " off" : ""}${sameDay(d, draft) ? " on" : ""}`} onClick={() => pick(d)}>{d.getDate()}</button>)}
              </div>
            </div>
            <div className="dtp-time">
              <b>{pad(draft.getHours())}:{pad(draft.getMinutes())}</b>
              <div className="dtp-cols">
                <div className="dtp-col" role="listbox" aria-label="Hour">{Array.from({ length: 24 }, (_, h) => <button type="button" role="option" aria-selected={h === draft.getHours()} key={h} disabled={hourPast(h)} className={h === draft.getHours() ? "on" : ""} onClick={() => time(h, draft.getMinutes())}>{pad(h)}</button>)}</div>
                <div className="dtp-col" role="listbox" aria-label="Minute">{Array.from({ length: 60 }, (_, m) => <button type="button" role="option" aria-selected={m === draft.getMinutes()} key={m} disabled={minutePast(m)} className={m === draft.getMinutes() ? "on" : ""} onClick={() => time(draft.getHours(), m)}>{pad(m)}</button>)}</div>
              </div>
            </div>
          </div>
          <div className="dtp-foot"><button type="button" className="primary" disabled={tooEarly(draft)} onClick={() => { onChange(toLocal(draft)); setOpen(false); }}>OK</button></div>
        </div>
      )}
    </div>
  );
}
