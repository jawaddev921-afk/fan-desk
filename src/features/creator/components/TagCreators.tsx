"use client";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/common/Avatar.tsx";
import { CheckIcon, CloseIcon, SearchIcon } from "@/components/common/icons.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { enc } from "@/lib/client/api.ts";
import type { Following } from "../types.ts";
import { Loading } from "@/components/common/Loading.tsx";

export type Tag = { id: number; name: string };
const MAX_TAGS = 10;

/**
 * "Tag creator": the creators this account follows (OFMAPI's followings), to tag as collaborators in a message. Needs media, as OnlyFans does.
 * The list is read when the box is first opened and searched here.
 */
export function TagCreators({ accountId, enabled, value, onChange }: { accountId: string; enabled: boolean; value: Tag[]; onChange: (tags: Tag[]) => void }) {
  const { call, run } = useSession();
  const [all, setAll] = useState<Following[] | null>(null);
  const [failed, setFailed] = useState(false);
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
  const show = () => {
    if (!enabled) return;
    setOpen(true);
    if (all === null) { // not read yet (or it failed: opening the box again tries again)
      setFailed(false);
      void run(async () => {
        try { setAll((await call<{ followings: Following[] }>("GET", `/api/accounts/${enc(accountId)}/creator/followings`)).followings); } catch { setFailed(true); }
      });
    }
  };
  const has = (id: number) => value.some((t) => t.id === id);
  const toggle = (f: Following) => onChange(has(f.id) ? value.filter((t) => t.id !== f.id) : value.length < MAX_TAGS ? [...value, { id: f.id, name: f.name }] : value);
  const shown = (all ?? []).filter((f) => `${f.name} ${f.username ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="tagc" ref={box}>
      <label className={`tagc-field${enabled ? "" : " off"}`} title={enabled ? undefined : "Choose media first: OnlyFans only lets a message with media tag creators"}>
        <span aria-hidden="true">@</span>
        <input aria-label="Tag creator" placeholder="Tag creator" disabled={!enabled} value={q} onFocus={show} onChange={(e) => { setQ(e.target.value); show(); }} />
        <SearchIcon />
      </label>
      {open && (
        <div className="tagc-pop" role="listbox" aria-label="Creators you follow" aria-multiselectable="true">
          {all === null && !failed && <Loading label="Loading the creators you follow" />}
          {failed && <p className="muted">Could not read the creators you follow. Close this and try again.</p>}
          {all && shown.length === 0 && <p className="muted">{q ? "No creator matches that search." : "You do not follow any creators yet."}</p>}
          {shown.map((f) => (
            <button type="button" role="option" aria-selected={has(f.id)} key={f.id} className={has(f.id) ? "on" : ""} onClick={() => toggle(f)}>
              <Avatar name={f.name} id={String(f.id)} src={f.avatar} />
              <span className="grow">{f.name}{f.username && <small className="muted"> @{f.username}</small>}</span>
              {has(f.id) && <CheckIcon />}
            </button>
          ))}
        </div>
      )}
      {value.length > 0 && (
        <div className="choices tagc-chips">
          {value.map((t) => <span key={t.id} className="choice on tagc-chip">@{t.name}<button type="button" aria-label={`Remove ${t.name}`} onClick={() => onChange(value.filter((x) => x.id !== t.id))}><CloseIcon /></button></span>)}
        </div>
      )}
      {value.length >= MAX_TAGS && <p className="muted fine">You can tag up to {MAX_TAGS} creators.</p>}
    </div>
  );
}
