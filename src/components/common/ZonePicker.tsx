"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDownIcon, SearchIcon } from "./icons.tsx";

/** "UTC+5" for a time zone name, now (daylight saving included). */
export const zoneOffset = (z: string): string => {
  try {
    const p = new Intl.DateTimeFormat("en", { timeZone: z, timeZoneName: "shortOffset" }).formatToParts(new Date()).find((x) => x.type === "timeZoneName")?.value ?? "";
    return p.replace("GMT", "UTC") || "UTC";
  } catch { return ""; }
};
/** "Asia/Karachi" -> "Karachi" */
const zoneCity = (z: string) => (z.split("/").pop() ?? z).replace(/_/g, " ");

/** The time zone field: shows "Karachi · UTC+5"; opens a searchable list of every zone with its offset. */
export function ZonePicker({ value, onChange }: { value: string; onChange: (z: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); } }; // closes this box only, not the dialog around it
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const all = useMemo(() => (open ? (typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [value]).map((z) => ({ z, off: zoneOffset(z) })) : []), [open, value]);
  const shown = all.filter((x) => `${x.z} ${x.off}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="zp" ref={box}>
      <button type="button" className="zp-field" aria-label="Time zone" aria-haspopup="listbox" aria-expanded={open} onClick={() => { setQ(""); setOpen(!open); }}>
        <span className="grow">{zoneCity(value)} &middot; {zoneOffset(value)}</span><ChevronDownIcon />
      </button>
      {open && (
        <div className="zp-pop">
          <label className="zp-search"><SearchIcon /><input autoFocus aria-label="Search time zones" placeholder="Search time zones" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <div className="zp-list" role="listbox" aria-label="Time zones">
            {shown.length === 0 && <p className="muted">No time zone found.</p>}
            {shown.map(({ z, off }) => <button type="button" role="option" aria-selected={z === value} key={z} className={z === value ? "on" : ""} onClick={() => { onChange(z); setOpen(false); }}><span className="grow">{zoneCity(z)} <small className="muted">({z})</small></span><small className="muted">{off}</small></button>)}
          </div>
        </div>
      )}
    </div>
  );
}
