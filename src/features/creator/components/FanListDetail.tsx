"use client";
import { ConfirmBox } from "@/components/common/Dialogs.tsx";
import { FlashNote } from "@/components/common/FlashNote.tsx";
import { useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, CloseIcon, InfoIcon, PlusIcon, SearchIcon, UserIcon } from "@/components/common/icons.tsx";
import { Modal } from "@/components/common/Modal.tsx";
import { Pager } from "@/components/common/Pager.tsx";
import { Select } from "@/components/common/Select.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { enc } from "@/lib/client/api.ts";
import { ago } from "@/lib/client/format.ts";
import { blankGroup, blankRule, FAN_FIELDS, NUMBER_OPS, type Rule, type RuleGroup } from "../schema.ts";
import type { FanPreview } from "../types.ts";
import { FanDrawer } from "./FanDrawer.tsx";
import { useItems } from "./useItems.tsx";

const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `$${(n / 1e3).toFixed(1)}K` : `$${Math.round(n).toLocaleString("en-US")}`);
const isGroup = (x: Rule | RuleGroup): x is RuleGroup => "rules" in x;
const BUCKETS = ["$0 or less", "Over $0, under $50", "$50 to under $200", "$200+"];
type SortKey = "spend" | "joined" | "last" | "name";
type Tab = "all" | "subscribed" | "expired";
/** The rules plus the tab: Subscribed and Expired are one more rule on the subscription. */
const withTab = (rules: RuleGroup, tab: Tab): RuleGroup => (tab === "all" ? rules : { match: "all", rules: [...(rules.rules.length ? [rules] : []), { field: "expired", op: "=", value: tab === "expired" ? "yes" : "no" }] });
const day = (t: number | null) => (t ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "–");
const csvCell = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;

function MatchToggle({ value, onChange }: { value: RuleGroup["match"]; onChange: (m: RuleGroup["match"]) => void }) {
  return <div className="seg small" role="group" aria-label="Match"><button type="button" aria-pressed={value === "all"} className={value === "all" ? "active" : ""} onClick={() => onChange("all")}>Require all</button><button type="button" aria-pressed={value === "any"} className={value === "any" ? "active" : ""} onClick={() => onChange("any")}>Require any</button></div>;
}

function RuleRow({ rule, onChange, onRemove }: { rule: Rule; onChange: (r: Rule) => void; onRemove: () => void }) {
  const f = FAN_FIELDS.find((x) => x.key === rule.field)!;
  const set = (key: Rule["field"]) => { const next = FAN_FIELDS.find((x) => x.key === key)!; onChange(next.kind === "select" ? { field: key, op: "=", value: next.options[0][0] } : { field: key, op: ">", value: "0" }); };
  return (
    <div className="rule-row">
      <div className="rule-line">
        <Select ariaLabel="Field" value={rule.field} onChange={(v) => set(v as Rule["field"])} options={FAN_FIELDS.map((x) => ({ value: x.key, label: x.label }))} />
        <span className="info-tip" title={f.tip}><InfoIcon /></span>
        {f.kind === "number" ? <Select ariaLabel="Operator" value={rule.op} onChange={(op) => onChange({ ...rule, op: op as Rule["op"] })} options={NUMBER_OPS.map(([value, label]) => ({ value, label }))} /> : <Select ariaLabel="Value" value={rule.value} onChange={(value) => onChange({ ...rule, value })} options={f.options.map(([value, label]) => ({ value, label }))} />}
      </div>
      <div className="rule-line">
        {f.kind === "number" && <span className="num-field">{rule.field === "spend" && <span className="muted">$</span>}<input type="number" min={0} aria-label="Value" value={rule.value} onChange={(e) => onChange({ ...rule, value: e.target.value })} /></span>}
        <button type="button" className="ghost" aria-label="Remove rule" onClick={onRemove}><CloseIcon /></button>
      </div>
    </div>
  );
}

function Group({ group, onChange, nested, onRemove }: { group: RuleGroup; onChange: (g: RuleGroup) => void; nested?: boolean; onRemove?: () => void }) {
  const [menu, setMenu] = useState(false);
  const setAt = (i: number, x: Rule | RuleGroup) => onChange({ ...group, rules: group.rules.map((r, k) => (k === i ? x : r)) });
  return (
    <div className={nested ? "rule-group card" : "rule-top"}>
      <div className="row">{nested && <b className="grow">Rule group</b>}<MatchToggle value={group.match} onChange={(match) => onChange({ ...group, match })} />{onRemove && <button type="button" className="ghost" aria-label="Remove group" onClick={onRemove}><CloseIcon /></button>}</div>
      {group.rules.map((x, i) => (
        <div key={i}>
          {i > 0 && <div className="rule-and">{group.match === "all" ? "AND" : "OR"}</div>}
          {isGroup(x) ? <Group nested group={x} onChange={(g) => setAt(i, g)} onRemove={() => onChange({ ...group, rules: group.rules.filter((_, k) => k !== i) })} /> : <RuleRow rule={x} onChange={(r) => setAt(i, r)} onRemove={() => onChange({ ...group, rules: group.rules.filter((_, k) => k !== i) })} />}
        </div>
      ))}
      <div className="rule-add">
        <button type="button" onClick={() => onChange({ ...group, rules: [...group.rules, blankRule()] })}><PlusIcon /> Add rule</button>
        {!nested && <span className="menu"><button type="button" aria-label="More ways to add" aria-expanded={menu} onClick={() => setMenu(!menu)}>⌄</button>{menu && <div className="menu-list" role="menu"><button type="button" role="menuitem" onClick={() => { setMenu(false); onChange({ ...group, rules: [...group.rules, { ...blankGroup(), rules: [blankRule()] }] }); }}>Add group</button></div>}</span>}
      </div>
    </div>
  );
}

/** A fan list: its rules on the left, and on the right who matches them right now (a live preview over the fans we know). */
export function FanListDetail({ accountId, listId, name, initial, onBack, onSaved }: { accountId: string; listId: number | null; name: string; initial: RuleGroup | null; onBack: () => void; onSaved: (name: string | null, rules: RuleGroup, count: number) => Promise<void> }) {
  const { call, run, setFlash } = useSession();
  const { items: lists, reload: reloadLists } = useItems(accountId, "fanlist", () => {});
  const base = useRef<RuleGroup>(initial ?? blankGroup());
  const [rules, setRules] = useState<RuleGroup>(base.current);
  const [search, setSearch] = useState("");
  const [desc, setDesc] = useState(true);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(50);
  const [tab, setTab] = useState<"all" | "subscribed" | "expired">("all"); // SuperCreator's All fans / Subscribed / Expired
  const [sortKey, setSortKey] = useState<SortKey>("spend");
  const [shown, setShown] = useState<string | null>(null); // the fan whose details are open
  const [exporting, setExporting] = useState(false);
  const [data, setData] = useState<FanPreview | null>(null);
  const [intro, setIntro] = useState(true);
  const [discard, setDiscard] = useState<"reset" | "leave" | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const dirty = JSON.stringify(rules) !== JSON.stringify(base.current);
  const members = listId !== null && !initial?.rules.length; // a list made by hand (or copied from OnlyFans): its members, not a rule match
  const [picked, setPicked] = useState<string[]>([]); // fans ticked, kept across pages and searches
  const [adding, setAdding] = useState(false);
  const [tick, setTick] = useState(0); // bumped after the members change, to read the list again
  const manual = (lists ?? []).filter((l) => !l.data.ofId && !l.data.rules?.rules.length);
  const byHand = listId !== null && manual.some((l) => l.id === listId); // this list's fans are added by hand (not copied from OnlyFans, no rules)
  const [pickingFans, setPickingFans] = useState(false);
  const change = (list: number, name: string, action: "add" | "remove") => void run(async () => {
    const r = await call<{ changed: number; count: number }>("POST", `/api/accounts/${enc(accountId)}/creator/lists/${list}/members`, { fanIds: picked, action });
    setFlash({ kind: "ok", text: r.changed ? `${action === "add" ? "Added" : "Removed"} ${r.changed} ${r.changed === 1 ? "fan" : "fans"} ${action === "add" ? "to" : "from"} ${name}.` : action === "add" ? `All of the selected fans were already in ${name}.` : `None of the selected fans were in ${name}.` });
    setTick((t) => t + 1);
    await reloadLists();
  });

  useEffect(() => {
    const t = setTimeout(() => void run(async () => setData(await call<FanPreview>("POST", `/api/accounts/${enc(accountId)}/creator/fan-preview`, { rules: withTab(rules, tab), q: search, page, size, desc, sort: sortKey, ...(members ? { listId } : {}) }))), 300);
    return () => clearTimeout(t);
  }, [accountId, rules, tab, sortKey, search, page, size, desc, members, listId, tick, call, run]);
  useEffect(() => { if (data && page > 1 && data.fans.length === 0) setPage(Math.max(1, Math.ceil(data.total / size))); }, [data, page, size]);

  const sortBy = (k: SortKey) => { if (k === sortKey) setDesc(!desc); else { setSortKey(k); setDesc(k !== "name"); } setPage(1); };
  const head = (k: SortKey, label: string) => <button type="button" className="sort-btn" aria-label={`Sort by ${label}`} onClick={() => sortBy(k)}>{label}{sortKey === k ? (desc ? " ↓" : " ↑") : ""}</button>;
  /** The whole list (or the search) as a CSV file, read 500 fans at a time (at most 20,000). */
  const exportCsv = () => run(async () => {
    setExporting(true);
    try {
      const rows: string[] = [["Name", "Username", "Joined", "Last message", "Total spend", "Last paid", "Subscription ends", "Lists"].map(csvCell).join(",")];
      for (let p = 1; p <= 40; p++) {
        const r = await call<FanPreview>("POST", `/api/accounts/${enc(accountId)}/creator/fan-preview`, { rules: withTab(rules, tab), q: search, page: p, size: 500, desc, sort: sortKey, ...(members ? { listId } : {}) });
        for (const f of r.fans) rows.push([f.name, f.username, f.subscribedAt && new Date(f.subscribedAt).toISOString().slice(0, 10), f.lastMessageAt && new Date(f.lastMessageAt).toISOString().slice(0, 10), f.spendKnown ? f.spend : "", f.lastPaidAt && new Date(f.lastPaidAt).toISOString().slice(0, 10), f.expiresAt && new Date(f.expiresAt).toISOString().slice(0, 10), f.lists.join("; ")].map(csvCell).join(","));
        if (r.fans.length < 500) break;
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv" }));
      a.download = `${name.replace(/[^\w-]+/g, "-").toLowerCase() || "fans"}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } finally {
      setExporting(false);
    }
  });
  const fans = data ? data.fans : [];
  const total = data?.buckets.reduce((a, b) => a + b, 0) || 1;
  const stats: [string, string][] = [["Total fans", data ? data.total.toLocaleString("en-US") : "–"], ["Total spend", data ? money(data.spend) : "–"], ["Average spend", data && data.total ? money(data.spend / data.total) : "–"], ["Active rate", "N/A"]];
  let x = 0;

  return (
    <div className="fan-detail">
      <div className="row"><button type="button" className="icon-link" aria-label="Back to the fan lists" onClick={() => (dirty ? setDiscard("leave") : onBack())}><ArrowLeftIcon /></button><UserIcon /><h2 className="grow">{name}</h2></div>
      <FlashNote />
      <div className="fan-cols">
        <section className="card rules-panel">
          <h3 className="sec">Rules</h3>
          {intro && <div className="note rules-note"><span>Rules automatically add fans that match. Combine multiple rules with &quot;Require all&quot; (AND) or &quot;Require any&quot; (OR) to build precise segments.</span><button type="button" className="ghost" aria-label="Dismiss" onClick={() => setIntro(false)}><CloseIcon /></button></div>}
          <Group group={rules} onChange={(r) => { setRules(r); setPage(1); }} />
          <div className="rules-foot">
            <button type="button" disabled={!dirty} onClick={() => setDiscard("reset")}>Discard changes</button>
            <button type="button" className="primary" disabled={rules.rules.length === 0} onClick={() => (listId === null ? setNaming("") : void onSaved(null, rules, data?.total ?? 0).then(() => { base.current = rules; setRules({ ...rules }); }))}>{listId === null ? "New list from these rules" : "Save changes"}</button>
          </div>
        </section>
        <section className="fan-main">
          <div className="fan-stats">{stats.map(([k, v]) => <div className="card" key={k}><span className="muted">{k}</span><b className="big">{v}</b></div>)}</div>
          <div className="card spend-dist">
            <span className="muted">Spend distribution</span>
            <svg viewBox="0 0 100 3" preserveAspectRatio="none" className="dist-bar" role="img" aria-label="Spend distribution">
              {(data?.buckets ?? [0, 0, 0, 0]).map((n, i) => { const w = (n / total) * 100; const el = <rect key={i} x={x} y="0" width={w} height="3" className={`b${i}`} />; x += w; return el; })}
            </svg>
            <div className="dist-legend">{BUCKETS.map((b, i) => <span key={b}><i className={`b${i}`} /> {b} <b>{(data?.buckets[i] ?? 0).toLocaleString("en-US")}</b></span>)}</div>
          </div>
          {members && byHand && <div className="row"><span className="grow muted">This list has no rules: its fans are added by hand.</span><button type="button" className="primary" onClick={() => setPickingFans(true)}>Add fans</button></div>}
          <div className="row"><label className="search-box grow"><SearchIcon /><input aria-label="Search fans" placeholder="Search fans" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></label><button type="button" disabled={exporting} onClick={() => void exportCsv()}>{exporting ? "Preparing…" : "Download CSV"}</button></div>
          <div className="seg small" role="group" aria-label="Show">{(["all", "subscribed", "expired"] as const).map((t) => <button key={t} type="button" aria-pressed={tab === t} className={tab === t ? "active" : ""} onClick={() => { setTab(t); setPage(1); }}>{t === "all" ? "All fans" : t === "subscribed" ? "Subscribed" : "Expired"}</button>)}</div>
          {dirty && <div className="note live-note">Live preview of unsaved rules - save to apply filters, sort and write actions</div>}
          {data && fans.length === 0 && <div className="empty">{members && !search ? <>No fans in this list yet. Add fans manually, or tick them in All Fans and choose Add/remove from list.{byHand && <><br /><button type="button" className="primary" onClick={() => setPickingFans(true)}>Add fans</button></>}</> : tab !== "all" && !search ? `No ${tab} fans.` : "No fan matches these rules."}</div>}
          {fans.length > 0 && (
            <div className="table-scroll">
              <table className="data-table fans-table">
                <thead>
                  <tr>
                    <th aria-label="Select" />
                    <th>{head("name", "Fan")}</th><th>Tags</th><th>Lists</th><th>{head("joined", "Joined")}</th><th>{head("last", "Last message")}</th><th>{head("spend", "Total spend")}</th><th>Tips</th><th>Last paid</th><th>Subscription</th>
                    {members && byHand && listId !== null && <th aria-label="Remove" />}
                  </tr>
                </thead>
                <tbody>
                  {fans.map((f) => (
                    <tr key={f.id} className={`click-row${shown === f.id ? " on" : ""}`} onClick={() => setShown(f.id)}>
                      <td onClick={(e) => e.stopPropagation()}><input type="checkbox" className="tbl-check" aria-label={`Select ${f.name || f.username || f.id}`} checked={picked.includes(f.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, f.id] : picked.filter((x) => x !== f.id))} /></td>
                      <td><span className="avatar-s">{(f.name || f.username || "?").slice(0, 1).toUpperCase()}</span> <b>{f.name || f.username || f.id}</b>{f.username && <div className="muted">@{f.username}</div>}</td>
                      <td>{f.human && <span className="chip">Person</span>}{f.tier && <span className="chip">{f.tier}</span>}{!f.human && !f.tier && "–"}</td>
                      <td>{f.lists.length ? `${f.lists.slice(0, 2).join(", ")}${f.lists.length > 2 ? ` +${f.lists.length - 2}` : ""}` : "–"}</td>
                      <td>{day(f.subscribedAt)}</td>
                      <td>{f.lastMessageAt ? `${ago(f.lastMessageAt)} ago` : "No messages yet"}</td>
                      <td><b>{f.spendKnown ? money(f.spend) : "–"}</b>{!f.spendKnown && <div className="muted">not read yet</div>}</td>
                      <td>{f.tips == null ? "–" : money(f.tips)}</td>
                      <td>{day(f.lastPaidAt)}</td>
                      <td>{f.expiresAt == null ? "–" : f.expiresAt > Date.now() ? "Active" : "Expired"}</td>
                      {members && byHand && listId !== null && <td onClick={(e) => e.stopPropagation()}><button type="button" className="icon-link" aria-label={`Remove ${f.name || f.username || f.id} from the list`} onClick={() => void run(async () => { await call("POST", `/api/accounts/${enc(accountId)}/creator/lists/${listId}/members`, { fanIds: [f.id], action: "remove" }); setFlash({ kind: "ok", text: "Removed from the list." }); setTick((t) => t + 1); await reloadLists(); })}><CloseIcon /></button></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager total={data?.total ?? 0} page={page} onPage={setPage} size={size} onSize={(n) => { setSize(n); setPage(1); }} />
          {picked.length > 0 && (
            <div className="sel-bar">
              <span>{picked.length} selected</span>
              <button type="button" className="ghost" onClick={() => setPicked([])}>Clear</button>
              <span className="grow" />
              <div className="sel-wrap">
                <button type="button" className="primary" aria-expanded={adding} onClick={() => setAdding(!adding)}>Add/remove from list</button>
                {adding && (
                  <div className="sel-pop" role="menu">
                    {manual.length === 0 && <p className="muted">No lists yet. Make one with New list on the Fan Lists page.</p>}
                    {manual.map((l) => (
                      <div className="sel-row" key={l.id}>
                        <span className="grow"><b>{l.data.name}</b><small className="muted">{l.data.count ?? 0} {l.data.count === 1 ? "fan" : "fans"}</small></span>
                        <button type="button" aria-label={`Add to ${l.data.name}`} onClick={() => change(l.id, l.data.name, "add")}>+</button>
                        <button type="button" aria-label={`Remove from ${l.data.name}`} onClick={() => change(l.id, l.data.name, "remove")}>&minus;</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
      {shown && <FanDrawer accountId={accountId} fanId={shown} onClose={() => setShown(null)} />}
      {discard && <ConfirmBox title="Discard changes?" text="You'll lose your unsaved rule edits." yes="Discard changes" no="Keep editing" onNo={() => setDiscard(null)} onYes={() => { const leave = discard === "leave"; setDiscard(null); setRules(base.current); if (leave) onBack(); }} />}
      {pickingFans && listId !== null && <AddFans accountId={accountId} listId={listId} name={(lists ?? []).find((l) => l.id === listId)?.data.name ?? name} onClose={() => setPickingFans(false)} onDone={() => { setPickingFans(false); setTick((t) => t + 1); void reloadLists(); }} />}
      {naming !== null && (
        <Modal title="New list from these rules" onClose={() => setNaming(null)} footer={<><button type="button" onClick={() => setNaming(null)}>Cancel</button><button type="button" className="primary" disabled={!naming.trim()} onClick={() => void onSaved(naming.trim(), rules, data?.total ?? 0).then(onBack)}>Create list</button></>}>
          <label htmlFor="fl-name">List name</label>
          <input id="fl-name" autoFocus placeholder="e.g. VIP fans" value={naming} onChange={(e) => setNaming(e.target.value)} />
        </Modal>
      )}
    </div>
  );
}

/** "Add fans to <list>": search the creator's fans, tick some, add them. The first 100 (most spent) or the search results are shown. */
function AddFans({ accountId, listId, name, onClose, onDone }: { accountId: string; listId: number; name: string; onClose: () => void; onDone: () => void }) {
  const { call, run, setFlash } = useSession();
  const [q, setQ] = useState("");
  const [fans, setFans] = useState<FanPreview["fans"]>([]);
  const [pick, setPick] = useState<string[]>([]);
  useEffect(() => {
    const t = setTimeout(() => void run(async () => setFans((await call<FanPreview>("POST", `/api/accounts/${enc(accountId)}/creator/fan-preview`, { rules: blankGroup(), q, page: 1, size: 100, desc: true })).fans)), 250);
    return () => clearTimeout(t);
  }, [accountId, q, call, run]);
  return (
    <Modal title={`Add fans to "${name}"`} onClose={onClose} footer={<><span className="muted grow">{pick.length ? `${pick.length} selected` : "Pick fans to add"}</span><button type="button" onClick={onClose}>Cancel</button><button type="button" className="primary" disabled={!pick.length} onClick={() => void run(async () => { const r = await call<{ changed: number }>("POST", `/api/accounts/${enc(accountId)}/creator/lists/${listId}/members`, { fanIds: pick, action: "add" }); setFlash({ kind: "ok", text: r.changed ? `Added ${r.changed} ${r.changed === 1 ? "fan" : "fans"} to ${name}.` : `Those fans were already in ${name}.` }); onDone(); })}>Add</button></>}>
      <label className="search-box add-fans-search"><SearchIcon /><input aria-label="Search fans to add" placeholder="Search fans" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <div className="add-fans-list">
        {fans.length === 0 && <p className="muted">No fans found.</p>}
        {fans.map((f) => (
          <label className="fan-row" key={f.id}>
            <input type="checkbox" className="tbl-check" checked={pick.includes(f.id)} onChange={(e) => setPick(e.target.checked ? [...pick, f.id] : pick.filter((x) => x !== f.id))} />
            <span className="avatar-s">{(f.name || f.username || "?").slice(0, 1).toUpperCase()}</span>
            <div className="grow"><b>{f.name || f.username || f.id}</b> {f.username && <span className="muted">@{f.username}</span>}<div className="muted">{f.lastMessageAt ? `Last message ${ago(f.lastMessageAt)} ago` : "No messages yet"}</div></div>
          </label>
        ))}
      </div>
    </Modal>
  );
}
