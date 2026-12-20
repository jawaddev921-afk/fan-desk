"use client";
import { useState, type ReactNode } from "react";
import { useSession } from "@/features/accounts/components/session.tsx";
import { Avatar } from "@/components/common/Avatar.tsx";
import { ChatIcon } from "@/components/common/icons.tsx";
import { AI_NAME } from "@/config/ai.ts";
import { enc } from "@/lib/client/api.ts";
import { ago } from "@/lib/client/format.ts";
import { readMessage } from "../schema.ts";
import type { FactView, FanView, FlowInfo, FlowRunView, MessageView, PaymentView } from "../types.ts";
import { FillActions, InsightsBody } from "./FanInsights.tsx";
import { Nickname } from "./Nickname.tsx";

const day = (t: number | null | undefined) => (t ? new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "-");
const LANGUAGES = ["English", "Spanish", "Portuguese", "French", "German", "Italian", "Dutch", "Russian", "Turkish", "Arabic", "Hindi", "Urdu", "Japanese", "Korean", "Chinese"];
const dayLabel = (t: number) => {
  const d = new Date(t);
  return d.toLocaleDateString(undefined, d.getFullYear() === new Date().getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
};
const KINDS: Record<string, string> = { tip: "Tip", message: "PPV", post: "Post", stream: "Stream", new_subscription: "Subscription", recurring_subscription: "Renewal" };
const TABS = [["insights", "Fan info"], ["history", "Purchases"], ["flows", "Flows"]] as const;

/**
 * The right-hand panel of an open chat (SuperCreator's layout): Insights (what is known, then the numbers), Purchase History (his tips and unlocks in this chat)
 * and Flows. A "-" is a value we do not have (where he came from, his location and language are not read from the provider yet).
 */
export function FanPanel({ fan, facts, flows, flowList, only, payments, messages, topPercent, base, changed, thumbs }: { fan: FanView; facts: FactView[]; flows: FlowRunView[]; flowList: FlowInfo[]; only?: (typeof TABS)[number][0]; payments: PaymentView[]; messages: MessageView[]; topPercent: number | null; base: string; changed: () => Promise<void> | void; thumbs: (m: MessageView) => ReactNode }) {
  const shown = fan.name || fan.username || fan.fan_id;
  const [picked, setTab] = useState<(typeof TABS)[number][0]>("insights");
  const tab = only ?? picked; // `only` fixes the tab (Try Jazz has its own tab bar)
  const { call } = useSession();
  const [saved, setSaved] = useState(false);
  const saveLanguage = async (language: string) => {
    await call("PATCH", base, { language: language || null });
    setSaved(true);
    await changed();
  };
  const [status, setStatus] = useState<"all" | "bought" | "not">("all");
  const ppvs = messages.filter((m) => m.direction === "out" && (m.price ?? 0) > 0).map((m) => ({ id: m.id, at: m.created_at, amount: Number(m.price), bought: !!m.opened, msg: m }));
  const noted = messages.flatMap((m) => {
    const n = readMessage(m.text);
    if (n.kind === "payment") return ppvs.length && n.label === "PPV unlocked" ? [] : [{ id: m.id, at: m.created_at, amount: n.amount as number, bought: true, msg: undefined }]; // the PPVs above already say it
    return n.kind === "tip" && n.amount != null ? [{ id: m.id, at: m.created_at, amount: n.amount, bought: true, msg: undefined }] : [];
  });
  // The ledger (every payment, read from OnlyFans) says what he bought; the chat adds the PPVs he did not buy. Without a ledger yet, the chat alone.
  const ledger = payments.map((p) => ({ id: p.id as number | string, at: p.created_at, amount: p.amount, bought: true, msg: undefined as MessageView | undefined, kind: KINDS[p.type] ?? "Other", pending: p.status === "loading" }));
  const fromChat = (payments.length ? ppvs.filter((r) => !r.bought) : [...ppvs, ...noted]).map((r) => ({ ...r, id: r.id as number | string, kind: undefined as string | undefined, pending: false }));
  const rows = [...ledger, ...fromChat].filter((r) => status === "all" || (status === "bought") === r.bought).sort((x, y) => y.at - x.at);
  const tipTotal = payments.filter((p) => p.type === "tip").reduce((t, p) => t + p.amount, 0);
  const groups = rows.reduce<{ label: string; rows: typeof rows }[]>((out, r) => {
    const label = dayLabel(r.at);
    if (out.at(-1)?.label === label) out.at(-1)!.rows.push(r);
    else out.push({ label, rows: [r] });
    return out;
  }, []);
  return (
    <aside className="fan-panel" aria-label="About this fan">
      {!only && <div className="panel-tabs" role="tablist">
        {TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{label}</button>)}
      </div>}
      {tab === "insights" && (
        <div className="panel-body">
          <div className="fi-hero">
            <Avatar name={shown} id={fan.fan_id} src={fan.avatar_url ? `/api/accounts/${enc(fan.account_id)}/avatar?fan=${enc(fan.fan_id)}` : null} />
            <div className="grow">
              <b className="fi-name">{shown}</b>
              {fan.username && <span className="muted fi-user">@{fan.username}</span>}
            </div>
          </div>
          <div className="fi-tags">
            <span className={`chip${fan.mode === "human" ? " warn" : " on"}`}>{fan.mode === "human" ? "With a person" : `${AI_NAME} handles the chat`}</span>
            {fan.expires_at != null && <span className="chip">{fan.expires_at < Date.now() ? "Subscription ended" : "Subscribed"}</span>}
          </div>
          <div className="fi-nick" title={`Messages greet him by this nickname ({name}).`}><span className="muted">Nickname</span><Nickname value={fan.nickname ?? ""} onSave={async (nickname) => { await call("PATCH", base, { nickname }); await changed(); }} /></div>
          <FillActions base={base} changed={changed} />
          <div className="stat-tiles">
            <div><small className="muted">Total spend</small><b>${Number(fan.total_spend).toFixed(2)}</b>{topPercent != null && <small className="muted">top {topPercent}%</small>}</div>
            <div><small className="muted">Tips</small><b>${tipTotal.toFixed(2)}</b><small className="muted">{payments.filter((p) => p.type === "tip").length} tips</small></div>
            <div><small className="muted">Last paid</small><b>{day(fan.last_paid_at)}</b></div>
            <div><small className="muted">Fan since</small><b>{day(fan.subscribed_at)}</b></div>
          </div>
          <InsightsBody facts={facts} base={base} changed={changed} hideFill />
          <h3>Info</h3>
          <dl className="fan-info">
            <dt>Language</dt>
            <dd>
              <select aria-label="Language" value={fan.language ?? ""} onChange={(e) => void saveLanguage(e.target.value)}>
                <option value="">No known language yet</option>
                {LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
              {saved && <small className="muted"> Saved</small>}
            </dd>
            <dt>Last message</dt><dd>{fan.last_message_at ? ago(fan.last_message_at) : "-"}</dd>
            {fan.expires_at != null && <><dt>Subscription {fan.expires_at < Date.now() ? "ended" : "ends"}</dt><dd>{day(fan.expires_at)}</dd></>}
          </dl>
          <p className="muted fine">Where he came from, his location and campaigns are not read from OnlyFans yet.</p>
        </div>
      )}
      {tab === "history" && (
        <div className="panel-body">
          <div className="ph-filters">
            <span className="chips" role="group" aria-label="Show">
              {([["all", "All"], ["bought", "Purchased"], ["not", "Not Purchased"]] as const).map(([v, label]) => <button key={v} type="button" className={status === v ? "on" : ""} aria-pressed={status === v} onClick={() => setStatus(v)}>{label}</button>)}
            </span>
            <span className="chips" role="group" aria-label="Kind">
              <button type="button" className="on" aria-pressed="true">All</button>
              <button type="button" disabled title="Mass messages are not told apart from direct ones yet">Mass</button>
              <button type="button" disabled title="Every message here is a direct one for now">Direct</button>
            </span>
          </div>
          {groups.length ? (
            <div className="ph-list">
              {groups.map((g) => (
                <section key={g.label}>
                  <h4>{g.label}</h4>
                  <ul>
                    {g.rows.map((r) => (
                      <li key={r.id}>
                        {r.kind ? <span className="chip">{r.kind}</span> : <span className="ph-kind" aria-label="Direct message"><ChatIcon /></span>}
                        <span className={`ph-price${r.bought ? " bought" : " not"}`} title={r.bought ? (r.pending ? "Pending" : "Purchased") : "Not purchased"}>${r.amount.toFixed(2)}{r.pending && <small className="muted"> pending</small>}</span>
                        <span className="ph-thumbs">{r.msg && thumbs(r.msg)}</span>
                        <time>{new Date(r.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <p className="muted ph-end">That&apos;s all folks!</p>
            </div>
          ) : (
            <div className="muted">Nothing here yet. (Press Sync in the Inbox to read what he was sent and bought before.)</div>
          )}
        </div>
      )}
      {tab === "flows" && (
        <div className="panel-body">
          <div className="sec-head"><h3>Flows</h3></div>
          {flowList.length ? (
            <ul className="flow-runs">
              {flowList.map((f) => {
                const run = flows.find((r) => r.flow_name === f.title);
                return (
                  <li key={f.id}>
                    <span className="grow"><b>{f.title}</b><small className="muted"> starts on {f.trigger || "-"}</small></span>
                    <span className={`chip${f.status === "active" ? " on" : ""}`}>{f.status === "active" ? "on" : f.status}</span>
                    {run && <span className="chip">{run.status === "running" ? "he is in it" : run.status}</span>}
                  </li>
                );
              })}
            </ul>
          ) : <div className="empty-art muted">This creator has no flows yet. Build one in Communications → Flows.</div>}
          <div className="sec-head"><h3>This fan&apos;s flow history</h3></div>
          {flows.length ? (
            <ul className="flow-runs">
              {flows.map((f) => (
                <li key={f.id}>
                  <b className="grow">{f.flow_name}</b>
                  <span className={`chip${f.status === "running" ? " on" : ""}`}>{f.status}</span>
                  <small className="muted">{f.step ? `${f.step} · ` : ""}{day(f.started_at)}</small>
                </li>
              ))}
            </ul>
          ) : <p className="muted fine">He has not been in a flow yet. Flows he joins will appear here.</p>}
        </div>
      )}
    </aside>
  );
}
