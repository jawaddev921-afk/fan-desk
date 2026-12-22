"use client";
import { money } from "@/lib/client/format.ts";
import { useEffect, useState } from "react";
import { ImageIcon, LockIcon, SearchIcon } from "@/components/common/icons.tsx";
import { Loading } from "@/components/common/Loading.tsx";
import { Modal } from "@/components/common/Modal.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import type { LibraryMessage, LibraryView } from "@/features/library/types.ts";

/** "Use a saved message": the Message Library's messages (the ones for this creator, or for all), to start a mass message from one. Searches the title and the text. */
export function SavedMessagePicker({ accountId, onPick, onClose }: { accountId: string; onPick: (m: LibraryMessage) => void; onClose: () => void }) {
  const { call, run } = useSession();
  const [lib, setLib] = useState<LibraryView | null>(null);
  const [q, setQ] = useState("");
  const [folder, setFolder] = useState<number | "all">("all");
  useEffect(() => { void run(async () => setLib(await call<LibraryView>("GET", "/api/library"))); }, [call, run]);
  const mine = (lib?.messages ?? []).filter((m) => !m.accountIds.length || m.accountIds.includes(accountId));
  const shown = mine.filter((m) => (folder === "all" || m.folderId === folder) && `${m.title} ${m.text}`.toLowerCase().includes(q.trim().toLowerCase()));
  const folders = (lib?.folders ?? []).filter((f) => mine.some((m) => m.folderId === f.id));
  return (
    <Modal size="lg" title="Use a saved message" onClose={onClose}>
      <label className="search-box saved-search"><SearchIcon /><input autoFocus aria-label="Search saved messages" placeholder="Search saved messages" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      {folders.length > 0 && (
        <div className="choices" role="group" aria-label="Folders">
          <button type="button" className={`choice${folder === "all" ? " on" : ""}`} aria-pressed={folder === "all"} onClick={() => setFolder("all")}>All</button>
          {folders.map((f) => <button type="button" key={f.id} className={`choice${folder === f.id ? " on" : ""}`} aria-pressed={folder === f.id} onClick={() => setFolder(f.id)}>{f.name}</button>)}
        </div>
      )}
      <div className="saved-list">
        {lib === null && <Loading />}
        {lib && shown.length === 0 && <p className="muted">{mine.length ? "No saved message matches that." : "No saved messages yet. Add some in Communications > Message Library."}</p>}
        {shown.map((m) => (
          <button type="button" className="saved-row" key={m.id} onClick={() => onPick(m)}>
            <span className="grow"><b>{m.title || "Untitled"}</b><small>{m.text.slice(0, 120) || "Media only"}</small></span>
            {m.media.length > 0 && <span className="chip"><ImageIcon /> {m.media.length}</span>}
            <span className="chip">{m.aiPricing ? "Personalized" : m.price > 0 ? <><LockIcon /> {money(m.price)}</> : "Free"}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
