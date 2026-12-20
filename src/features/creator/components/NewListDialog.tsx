"use client";
import { useState } from "react";
import { Modal } from "@/components/common/Modal.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { enc } from "@/lib/client/api.ts";

/** SuperCreator's "New list" dialog: a name and a description (optional) make a list to fill by hand. `onCreated` gets the new list's id (null if it could not be found). */
export function NewListDialog({ accountId, onClose, onCreated }: { accountId: string; onClose: () => void; onCreated: (list: { id: number | null; name: string }) => void }) {
  const { call, run, setFlash } = useSession();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const create = () => void run(async () => {
    const n = name.trim();
    const base = `/api/accounts/${enc(accountId)}/creator/items`;
    await call("POST", base, { kind: "fanlist", live: true, data: { name: n, ...(description.trim() && { description: description.trim() }), ofId: null, count: 0, updatedAt: Date.now() } });
    setFlash({ kind: "ok", text: `Created "${n}"` });
    const made = (await call<{ items: { id: number; data: { name: string } }[] }>("GET", `${base}?kind=fanlist`)).items.filter((i) => i.data.name === n);
    onClose();
    onCreated({ id: made.length ? made[made.length - 1]!.id : null, name: n });
  });
  return (
    <Modal title="New list" onClose={onClose} footer={<><button type="button" onClick={onClose}>Cancel</button><button type="button" className="primary" disabled={!name.trim()} onClick={create}>Create list</button></>}>
      <label className="field">List name<input autoFocus maxLength={60} placeholder="e.g. VIP fans" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field">Description (optional)<textarea rows={3} maxLength={500} placeholder="What this list is for, so teammates know when to use it" value={description} onChange={(e) => setDescription(e.target.value)} /><small className="muted">{description.length} / 500</small></label>
    </Modal>
  );
}
