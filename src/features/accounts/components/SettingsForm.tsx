"use client";
import { useState, type FormEvent } from "react";
import { AI_NAME } from "@/config/ai.ts";
import { CheckIcon } from "@/components/common/icons.tsx";
import { Select } from "@/components/common/Select.tsx";
import { ApiError, enc } from "@/lib/client/api.ts";
import { can, type AccountView, type MeView } from "../types.ts";
import { useSession } from "./session.tsx";

type Status = { kind: "ok" | "err"; text: string } | null;

function Fields({ account }: { account: AccountView }) {
  const { call, run, setMe, me, refreshMe } = useSession();
  const s = account.settings;
  const [aiEnabled, setAiEnabled] = useState(account.aiEnabled);
  const [mode, setMode] = useState<"draft" | "auto">(account.sendMode);
  const [name, setName] = useState(s.name);
  const [persona, setPersona] = useState(s.persona);
  const [rules, setRules] = useState(s.rules.join("\n"));
  const [threshold, setThreshold] = useState(s.humanSpendThreshold == null ? "" : String(s.humanSpendThreshold));
  const [delayMin, setDelayMin] = useState(String(s.autoLimits.delayMinSec));
  const [delayMax, setDelayMax] = useState(String(s.autoLimits.delayMaxSec));
  const [perDay, setPerDay] = useState(String(s.autoLimits.perDay));
  const [perFan, setPerFan] = useState(String(s.autoLimits.perFanPerHour));
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    const body = {
      name,
      persona,
      menu: s.menu, // no longer edited here (the Creator tab's products are what is for sale); sent back as it was
      rules: rules.split("\n").map((x) => x.trim()).filter(Boolean),
      humanSpendThreshold: threshold.trim() === "" ? null : Number(threshold),
      autoLimits: { delayMinSec: Number(delayMin), delayMaxSec: Number(delayMax), perDay: Number(perDay), perFanPerHour: Number(perFan) },
      ai_enabled: aiEnabled,
      send_mode: mode,
    };
    await run(async () => {
      try {
        const r = await call<{ me: MeView }>("PUT", `/api/accounts/${enc(account.accountId)}`, body);
        setMe(r.me);
        setStatus({ kind: "ok", text: "Saved." });
      } catch (err) {
        if (err instanceof ApiError && err.handled) throw err;
        // shown next to the button: the form is long, a message at the top would be off-screen
        setStatus({ kind: "err", text: err instanceof Error ? err.message : "Could not save." });
      }
    });
    setSaving(false);
  }

  const setPaused = (paused: boolean) => run(async () => {
    await call("POST", `/api/accounts/${enc(account.accountId)}/auto-pause`, { paused });
    await refreshMe();
  });

  return (
    <>
    {account.autoPaused && (
      <div className="note" role="alert">
        <b>Auto-send is paused{account.autoPaused.bySystem ? " by the safety check" : ""}.</b> {account.autoPaused.reason}{" "}
        {can(me, "izzy.enable_auto") ? <button type="button" onClick={() => void setPaused(false)}>Resume auto-send</button> : <span className="muted">Only a Supervisor or the owner can resume it.</span>}
      </div>
    )}
    {!account.autoPaused && (account.sendMode === "auto" || account.bumpMode === "auto" || account.counts.autoChats > 0) && can(me, "izzy.turn_off") && (
      <div className="note">Auto-send is on. <button type="button" onClick={() => void setPaused(true)}>Pause auto-send</button></div>
    )}
    <form id="settingsForm" className="card" onSubmit={onSubmit}>
      <h3 className="first">{AI_NAME}</h3>
      <div className="switch">
        <input type="checkbox" id="aiEnabled" checked={aiEnabled} onChange={(e) => setAiEnabled(e.target.checked)} />
        <label htmlFor="aiEnabled" className="inline">{AI_NAME} is ON for this account</label>
      </div>
      <div className="two">
        <div>
          <label htmlFor="f-name">Creator name</label>
          <input id="f-name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label htmlFor="f-mode">When {AI_NAME} replies</label>
          <Select id="f-mode" value={mode} onChange={(v) => setMode(v === "auto" ? "auto" : "draft")} options={[{ value: "draft", label: "Draft: a person approves each reply" }, { value: "auto", label: "Auto: send by itself (holds risky replies)" }]} />
        </div>
      </div>

      <h3>Voice</h3>
      <label htmlFor="f-persona">Tone and style</label>
      <textarea id="f-persona" value={persona} onChange={(e) => setPersona(e.target.value)} />

      <h3>Rules and hand-off</h3>
      <label htmlFor="f-rules">Rules (one per line)</label>
      <textarea id="f-rules" value={rules} onChange={(e) => setRules(e.target.value)} />
      <label htmlFor="f-threshold">Send fans who already spent at least this much straight to a person ($, empty = off)</label>
      <input id="f-threshold" type="number" min="0" step="1" value={threshold} onChange={(e) => setThreshold(e.target.value)} />

      <h3>Auto-send limits</h3>
      <p className="muted">Used when replies or bumps go out without approval. {AI_NAME} never sends at once: it waits a random time inside this range.</p>
      <div className="two">
        <div>
          <label htmlFor="f-dmin">Shortest wait (seconds)</label>
          <input id="f-dmin" type="number" min="0" max="600" value={delayMin} onChange={(e) => setDelayMin(e.target.value)} />
        </div>
        <div>
          <label htmlFor="f-dmax">Longest wait (seconds)</label>
          <input id="f-dmax" type="number" min="0" max="600" value={delayMax} onChange={(e) => setDelayMax(e.target.value)} />
        </div>
      </div>
      <div className="two">
        <div>
          <label htmlFor="f-pday">Most auto replies a day (and as many bumps)</label>
          <input id="f-pday" type="number" min="1" max="5000" value={perDay} onChange={(e) => setPerDay(e.target.value)} />
        </div>
        <div>
          <label htmlFor="f-pfan">Most auto replies to one fan an hour</label>
          <input id="f-pfan" type="number" min="1" max="60" value={perFan} onChange={(e) => setPerFan(e.target.value)} />
        </div>
      </div>

      <div className="savebar">
        <button className="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save settings"}</button>
        <span className="muted" role="status">
          {status?.kind === "ok" && <span className="ok-text"><CheckIcon /> {status.text}</span>}
          {status?.kind === "err" && <span className="err">{status.text}</span>}
        </span>
      </div>
    </form>
    </>
  );
}

export function SettingsForm() {
  const { account } = useSession();
  if (!account) return <div className="empty">No account yet. Connect your OFMAPI key first.</div>;
  return <Fields key={account.accountId} account={account} />;
}
