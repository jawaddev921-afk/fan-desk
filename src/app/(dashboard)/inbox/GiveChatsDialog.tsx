"use client";
import { useState } from "react";
import { Modal } from "@/components/common/Modal.tsx";

export type GiveChoice = { scope: "unassigned" | "shown"; kind: "one" | "even" | "group"; chatterId: number | null; groupId: number | null };

/** "Give chats to a chatter" without ticking chats one by one: which chats (the ones nobody holds, or the list as it is now) and to whom (one chatter, everybody evenly, or a group). The next step shows the plan before anything changes. */
export function GiveChatsDialog({ unassigned, shown, chatters, groups, onClose, onReview }: {
  unassigned: number;
  shown: number;
  chatters: { id: number; name: string }[];
  groups: { id: number; name: string; member_ids: number[] }[];
  onClose: () => void;
  onReview: (c: GiveChoice) => void;
}) {
  const [scope, setScope] = useState<GiveChoice["scope"]>(unassigned > 0 ? "unassigned" : "shown");
  const [kind, setKind] = useState<GiveChoice["kind"]>(chatters.length > 1 ? "even" : "one");
  const [chatterId, setChatterId] = useState(chatters[0]?.id ?? 0);
  const [groupId, setGroupId] = useState(groups[0]?.id ?? 0);
  const count = scope === "unassigned" ? unassigned : shown;
  const ready = count > 0 && (kind === "even" ? chatters.length > 0 : kind === "one" ? chatterId > 0 : groupId > 0);
  return (
    <Modal size="sm" title="Give chats to a chatter" onClose={onClose} footer={<><button type="button" onClick={onClose}>Cancel</button><button type="button" className="primary" disabled={!ready} onClick={() => onReview({ scope, kind, chatterId: kind === "one" ? chatterId : null, groupId: kind === "group" ? groupId : null })}>Review</button></>}>
      <fieldset className="give-set">
        <legend>Which chats</legend>
        <label className="give-opt"><input type="radio" name="scope" checked={scope === "unassigned"} onChange={() => setScope("unassigned")} /><span>Chats nobody holds <b>{unassigned.toLocaleString()}</b></span></label>
        <label className="give-opt"><input type="radio" name="scope" checked={scope === "shown"} onChange={() => setScope("shown")} /><span>The chats in the list now <b>{shown.toLocaleString()}</b></span></label>
      </fieldset>
      <fieldset className="give-set">
        <legend>Give them to</legend>
        <label className="give-opt"><input type="radio" name="kind" checked={kind === "even"} onChange={() => setKind("even")} disabled={chatters.length === 0} /><span>Everybody evenly <b>{chatters.length} {chatters.length === 1 ? "chatter" : "chatters"}</b></span></label>
        <label className="give-opt"><input type="radio" name="kind" checked={kind === "one"} onChange={() => setKind("one")} disabled={chatters.length === 0} /><span>One chatter</span></label>
        {kind === "one" && <select aria-label="Chatter" value={chatterId} onChange={(e) => setChatterId(Number(e.target.value))}>{chatters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
        {groups.length > 0 && <label className="give-opt"><input type="radio" name="kind" checked={kind === "group"} onChange={() => setKind("group")} /><span>A group</span></label>}
        {kind === "group" && <select aria-label="Group" value={groupId} onChange={(e) => setGroupId(Number(e.target.value))}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.member_ids.length})</option>)}</select>}
      </fieldset>
      {count > 500 && <p className="muted">Up to 500 chats go in one round: the newest 500 are taken, then do it again for the rest.</p>}
    </Modal>
  );
}
