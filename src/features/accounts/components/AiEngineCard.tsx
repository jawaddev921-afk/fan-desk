"use client";
import { useState, type FormEvent } from "react";
import { useDialogs } from "@/components/common/Dialogs.tsx";
import { EyeIcon, EyeOffIcon, LockIcon, SparkIcon } from "@/components/common/icons.tsx";
import { Select } from "@/components/common/Select.tsx";
import { AI_MODELS, AI_NAME, OPENROUTER_MODELS, VENICE_MODELS, isOpenRouterKey, isOpenRouterModel } from "@/config/ai.ts";
import type { MeView } from "../types.ts";
import { useSession } from "./session.tsx";
import { can } from "../types.ts";

/** Where a user adds their own Venice or OpenRouter key. With a key, every draft for their accounts is written with it; without one, nothing writes. */
export function AiEngineCard() {
  const { me, call, run, setMe, setFlash } = useSession();
  const { confirm } = useDialogs();
  const [model, setModel] = useState<string>(VENICE_MODELS[0].id);
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!me) return null;
  if (me.role === "chatter") return null;

  const mine = me.aiKey;
  const service = (id: string | null) => (id && isOpenRouterModel(id) ? "OpenRouter" : "Venice");
  // the key says which service it is for: pick a model that goes with it
  const typeKey = (v: string) => {
    setKey(v);
    if (v.trim() && isOpenRouterKey(v) !== isOpenRouterModel(model)) setModel((isOpenRouterKey(v) ? OPENROUTER_MODELS : VENICE_MODELS)[0].id);
  };
  const local = me.aiProvider === "ollama" ? `Local model (${me.aiModel})` : me.aiProvider === "demo" ? `Free demo model (${me.aiModel})` : "No key yet";
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return;
    setBusy(true);
    await run(async () => {
      const r = await call<{ me: MeView }>("PUT", "/api/ai-key", { apiKey: key, model });
      setKey("");
      setShow(false);
      setMe(r.me);
      setFlash({ kind: "ok", text: `${service(model)} key saved. ${AI_NAME} now writes with it.` });
    });
    setBusy(false);
  };
  const remove = async () => {
    if (!(await confirm(`Remove your ${service(mine?.model ?? null)} key? ${AI_NAME} stops writing drafts until you add one again.`, "Remove key"))) return;
    await run(async () => {
      const r = await call<{ me: MeView }>("DELETE", "/api/ai-key");
      setMe(r.me);
      setFlash({ kind: "ok", text: "Key removed." });
    });
  };

  return (
    <section className="card engine" aria-labelledby="engine-title">
      {!mine && me.aiProvider !== "ollama" && <div className="note" role="status">{me.aiProvider === "demo" ? `Try ${AI_NAME} uses a free demo model for now: good for seeing the workflow, but it refuses explicit chats and it never writes for real fans. Add your Venice or OpenRouter key below for the real thing.` : `${AI_NAME} cannot write drafts yet. Add your Venice or OpenRouter key below to turn it on.`}</div>}
      <div className="engine-head">
        <span className="engine-icon" aria-hidden="true"><SparkIcon /></span>
        <div className="grow">
          <h3 id="engine-title">{AI_NAME} writes with</h3>
          <p className="muted">Add your Venice or OpenRouter API key and every draft for your accounts is written with it. The models listed here do not refuse explicit chats. Venice keeps no prompt or reply; on OpenRouter only providers that do not collect chats are used.</p>
        </div>
        {mine ? <span className="pill ok">{service(mine.model)} · your key</span> : <span className="pill warn">{local}</span>}
      </div>

      {mine ? (
        <div className="engine-key">
          <div className="grow">
            <b>Key ending <code>…{mine.last4}</code></b>
            <p className="muted">Stored encrypted. It is never shown again. Model: <code>{mine.model}</code></p>
          </div>
          <button type="button" className="danger" onClick={() => void remove()}>Remove key</button>
        </div>
      ) : null}

      <form className="engine-form" onSubmit={save}>
        <label htmlFor="venice-model">Model</label>
        <Select id="venice-model" value={model} onChange={setModel} options={AI_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
        <label htmlFor="ai-key">{mine ? "Replace your key" : "Your Venice or OpenRouter API key"}</label>
        <div className="engine-input">
          <input id="ai-key" type={show ? "text" : "password"} autoComplete="off" spellCheck={false} placeholder="Venice or OpenRouter API key" value={key} onChange={(e) => typeKey(e.target.value)} />
          <button type="button" className="ghost" aria-label={show ? "Hide the key" : "Show the key"} onClick={() => setShow(!show)}>{show ? <EyeOffIcon /> : <EyeIcon />}</button>
          <button type="submit" className="primary" disabled={busy || !key.trim()}>{busy ? "Checking…" : mine ? "Replace key" : "Save key"}</button>
        </div>
        <p className="muted fine">Get a key at venice.ai/settings/api or openrouter.ai/settings/keys and add some credits there. We check the key before saving.</p>
      </form>

      <ul className="engine-facts">
        <li><LockIcon /> <span>Your key is encrypted on our server and only its last 4 characters are ever shown.</span></li>
        <li><LockIcon /> <span>The chat of an account is sent to {service(mine?.model ?? model)} only to write that account&apos;s drafts. Nothing is sent without a draft being asked for.</span></li>
        <li><LockIcon /> <span>A person approves every draft. Remove the key any time and {AI_NAME} stops writing.</span></li>
      </ul>
    </section>
  );
}
