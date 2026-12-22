"use client";
import { money } from "@/lib/client/format.ts";
import { Avatar } from "@/components/common/Avatar.tsx";
import { CheckIcon, CloseIcon, SearchIcon } from "@/components/common/icons.tsx";
import { enc } from "@/lib/client/api.ts";
import type { FanPreview } from "../types.ts";

type RealFan = FanPreview["fans"][number];
const nameOf = (f: RealFan) => f.name || f.username || f.id;
const photo = (accountId: string, f: RealFan) => (f.avatar ? `/api/accounts/${enc(accountId)}/avatar?fan=${enc(f.id)}` : null);

/** Try Jazz: choose a real fan to practise on (profile, search with results, saved fans) and switch on real sending for a saved one. */
export function RealFanPicker({ accountId, picked, saved, results, q, setQ, onPick, onSave, onForget, onClear, live, setLive }: {
  accountId: string; picked: RealFan | null; saved: RealFan[]; results: RealFan[]; q: string; setQ: (q: string) => void;
  onPick: (f: RealFan) => void; onSave: (f: RealFan) => void; onForget: (id: string) => void; onClear: () => void; live: boolean; setLive: (on: boolean) => void;
}) {
  const isSaved = !!picked && saved.some((x) => x.id === picked.id);
  return (
    <div className="card sim-pick">
      {picked ? (
        <>
          <div className="pick-profile">
            <Avatar name={nameOf(picked)} id={picked.id} src={photo(accountId, picked)} />
            <div className="grow"><b>{nameOf(picked)}</b><small className="muted">{picked.username ? `@${picked.username}` : "no username"}</small></div>
            <button type="button" className="ghost" aria-label="Choose another fan" onClick={onClear}><CloseIcon /></button>
          </div>
        </>
      ) : <div className="pick-intro"><b>Practise on a real fan</b><small className="muted">His chat, name and spend load here. It stays a simulation until you switch real sending on.</small></div>}

      <label className="pick-search"><SearchIcon /><input placeholder={picked ? "Switch to another fan" : "Search a fan by name or username"} aria-label="Search a fan" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      {q.trim().length >= 2 && (
        <ul className="pick-results" role="listbox">
          {results.length === 0 && <li className="muted fine pick-none">No fan found</li>}
          {results.map((f) => (
            <li key={f.id}><button type="button" role="option" aria-selected={picked?.id === f.id} onClick={() => onPick(f)}>
              <Avatar name={nameOf(f)} id={f.id} src={photo(accountId, f)} />
              <span className="grow"><b>{nameOf(f)}</b><small className="muted">{f.username ? `@${f.username}` : ""}</small></span>
              <small className="muted">{money(f.spend)}</small>
            </button></li>
          ))}
        </ul>
      )}

      {saved.length > 0 && (
        <div className="pick-saved">
          <small className="muted">Saved fans</small>
          <ul className="pick-saved-list">{saved.map((f) => (
            <li key={f.id} className={picked?.id === f.id ? "on" : ""}>
              <button type="button" className="pick-row" onClick={() => onPick(f)}>
                <Avatar name={nameOf(f)} id={f.id} src={photo(accountId, f)} />
                <span className="grow"><b>{nameOf(f)}</b><small className="muted">{f.username ? `@${f.username}` : ""}</small></span>
              </button>
              <button type="button" className="ghost" aria-label={`Forget ${nameOf(f)}`} onClick={() => onForget(f.id)}><CloseIcon /></button>
            </li>
          ))}</ul>
        </div>
      )}

      {picked && (
        <div className={`pick-live${live ? " on" : ""}`}>
          {isSaved ? (
            <label className="inline sim-sw"><span>{live ? `${picked.username || nameOf(picked)} gets Jazz's messages for real` : "Send Jazz's messages to him for real"}</span><input type="checkbox" role="switch" aria-label="Send messages for real" checked={live} onChange={(e) => setLive(e.target.checked)} /></label>
          ) : (
            <button type="button" className="pick-save" onClick={() => onSave(picked)}><CheckIcon />Save this fan to allow real sending</button>
          )}
        </div>
      )}
    </div>
  );
}
