"use client";
import { useCallback, useEffect, useState } from "react";
import { useDialogs } from "@/components/common/Dialogs.tsx";
import { FlashNote } from "@/components/common/FlashNote.tsx";
import { PlusIcon, SearchIcon } from "@/components/common/icons.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { can } from "@/features/accounts/types.ts";
import { NewSuperMass } from "@/features/creator/components/NewSuperMass.tsx";
import type { MassSend } from "@/features/creator/types.ts";
import { enc } from "@/lib/client/api.ts";
import { money } from "@/lib/client/format.ts";

const LABEL: Record<MassSend["status"], string> = { scheduled: "Scheduled", sending: "Sending", sent: "Sent", failed: "Failed", unknown: "Not confirmed", cancelled: "Cancelled" };
const TABS = ["all", "scheduled", "sent", "failed", "unknown", "cancelled"] as const;

export default function SuperMassPage() {
  const { account, call, run, me } = useSession();
  const { confirm } = useDialogs();
  const [tab, setTab] = useState<(typeof TABS)[number]>("all");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [sends, setSends] = useState<MassSend[] | null>(null);
  const url = account ? `/api/accounts/${enc(account.accountId)}/creator/mass` : null;
  const load = useCallback(() => run(async () => { if (url) setSends((await call<{ sends: MassSend[] }>("GET", url)).sends); }), [url, call, run]);
  useEffect(() => { setSends(null); void load(); }, [load]);
  const maySend = !me || me.role !== "chatter" || can(me, "ofm.mass_message");
  const cancel = (s: MassSend) => run(async () => { if (!(await confirm(`Cancel this mass message to ${s.recipients.toLocaleString()} fans?`, "Cancel message"))) return; await call("DELETE", `${url}/${enc(s.id)}`); await load(); });
  const shown = (sends ?? []).filter((s) => (tab === "all" || s.status === tab) && s.text.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <div className="creator">
      <div className="row"><h2 className="grow">Super Mass</h2></div>
      <FlashNote />
      <div className="row">
        <label className="search-box"><SearchIcon /><input aria-label="Search campaigns" placeholder="Search campaigns..." value={search} onChange={(e) => setSearch(e.target.value)} /></label><span className="grow" />
        <button type="button" className="primary" disabled={!account} onClick={() => setOpen(true)}><PlusIcon /> New Super Mass</button>
      </div>
      <div className="seg" role="tablist" aria-label="Status">{TABS.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>{t === "all" ? "All" : LABEL[t]}</button>)}</div>
      <table className="data-table">
        <thead><tr><th>Message</th><th>Status</th><th>Audience</th><th>Fans</th><th>Price</th><th>When</th><th>By</th><th></th></tr></thead>
        <tbody>{shown.map((s) => (
          <tr key={s.id}>
            <td>{s.text.slice(0, 80) || "Media only"}{s.media > 0 && <small className="muted"> ({s.media} media)</small>}</td>
            <td>{LABEL[s.status]}{s.error && <small className="muted"> {s.error}</small>}{s.status === "unknown" && <small className="muted"> Look in OnlyFans before you send it again.</small>}</td>
            <td>{s.audience}</td><td>{s.recipients.toLocaleString()}</td><td>{s.price ? money(s.price) : "Free"}</td>
            <td>{new Date(s.scheduleAt ?? s.createdAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</td><td>{s.by}</td>
            <td>{s.status === "scheduled" && maySend && <button type="button" onClick={() => void cancel(s)}>Cancel</button>}</td>
          </tr>
        ))}</tbody>
      </table>
      {sends !== null && !shown.length && <div className="empty">{sends.length ? "Nothing here." : "No mass messages yet."}</div>}
      {open && account && <NewSuperMass accountId={account.accountId} onSent={() => void load()} onClose={() => setOpen(false)} />}
    </div>
  );
}
