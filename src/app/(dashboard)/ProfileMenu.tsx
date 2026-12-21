"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/common/Avatar.tsx";

const SAFE_KEY = "fan-desk:safe-mode";

/** The round profile picture in the top bar; opens a small card with who is logged in and Log out. */
export function ProfileMenu({ name, email, credits, onLogout }: { name: string | null; email: string; credits?: number | null; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [safe, setSafe] = useState(false); // Safe Mode: blur pictures and videos on screen (kept in this browser)
  useEffect(() => { setSafe(window.localStorage.getItem(SAFE_KEY) === "1"); }, []);
  useEffect(() => {
    if (safe) document.documentElement.dataset.safe = "1";
    else delete document.documentElement.dataset.safe;
  }, [safe]);
  const chooseSafe = (on: boolean) => { setSafe(on); window.localStorage.setItem(SAFE_KEY, on ? "1" : "0"); }; // saved only when chosen: saving on load wrote the default over the saved choice
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="profile" ref={box}>
      <button type="button" className="profile-btn" aria-label="Your profile" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Avatar name={name || email} id={email} />
      </button>
      {open && (
        <div className="profile-card" role="menu">
          <div className="profile-who"><Avatar name={name || email} id={email} /><div><b>{name || "Your account"}</b><span className="muted">{email}</span></div></div>
          {credits != null && <div className="profile-row"><span className="muted">OFMAPI credits</span><b>{credits}</b></div>}
          <div className="profile-row"><span><b>Safe Mode</b><br /><small className="muted">Blur explicit content</small></span>
            <span className="seg" role="group" aria-label="Safe Mode"><button type="button" className={safe ? "" : "active"} aria-pressed={!safe} onClick={() => chooseSafe(false)}>Off</button><button type="button" className={safe ? "active" : ""} aria-pressed={safe} onClick={() => chooseSafe(true)}>Safe</button></span>
          </div>
          <Link href="/settings" role="menuitem" className="profile-link" onClick={() => setOpen(false)}>Settings</Link>
          <button type="button" role="menuitem" className="danger" onClick={onLogout}>Log out</button>
        </div>
      )}
    </div>
  );
}
