"use client";
import { useState } from "react";
import { DownloadIcon, PlusIcon, SearchIcon } from "@/components/common/icons.tsx";
import { FlashNote } from "@/components/common/FlashNote.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { NewSuperMass } from "@/features/creator/components/NewSuperMass.tsx";

const STATUSES = ["All", "Scheduled", "Sending", "Sent", "Partially failed", "Stopped", "Unsent"];

export default function SuperMassPage() {
  const { account } = useSession();
  const [status, setStatus] = useState("All");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  return (
    <div className="creator">
      <div className="row"><h2 className="grow">Super Mass</h2></div>
      <FlashNote />
      <div className="row">
        <label className="search-box"><SearchIcon /><input aria-label="Search campaigns" placeholder="Search campaigns..." value={search} onChange={(e) => setSearch(e.target.value)} /></label><span className="grow" />
        <button type="button" className="primary" disabled={!account} onClick={() => setOpen(true)}><PlusIcon /> New Super Mass</button>
      </div>
      <div className="seg" role="tablist" aria-label="Status">{STATUSES.map((s) => <button key={s} type="button" role="tab" aria-selected={status === s} className={status === s ? "active" : ""} onClick={() => setStatus(s)}>{s}</button>)}</div>
      <div className="row"><span className="grow" /><span className="link-btn"><DownloadIcon /> Export</span></div>
      <table className="data-table">
        <thead><tr><th>Message</th><th>Status</th><th>Progress</th><th>Audience</th><th>Reach</th><th>Sent</th><th>Earnings</th><th></th></tr></thead>
      </table>
      <div className="empty">No campaigns yet. Mass messages are not sent from Fan Desk yet.</div>
      {open && account && <NewSuperMass accountId={account.accountId} onClose={() => setOpen(false)} />}
    </div>
  );
}
