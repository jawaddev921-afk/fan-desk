"use client";
import { useState, type ReactNode } from "react";
import { Modal } from "@/components/common/Modal.tsx";

/** Asks where a member's chats go (to another member, or back to the queue): when they are removed, or while they are away. */
export function MoveChatsDialog({ title, intro, confirmLabel, footnote, label = "Give their chats to", candidates, onCancel, onConfirm }: {
  title: string;
  intro: ReactNode;
  confirmLabel: string;
  footnote?: string;
  /** The text above the select ("Give this chat to" when it is one chat). */
  label?: string;
  candidates: { id: number; label: string }[];
  onCancel: () => void;
  onConfirm: (to: number | null) => void;
}) {
  const [to, setTo] = useState("");
  return (
    <Modal
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="button" className="tm-grad" onClick={() => onConfirm(to === "" ? null : Number(to))}>{confirmLabel}</button>
        </>
      }
    >
      <div className="tm-add-form">
        <p>{intro}</p>
        <label className="tm-field">
          <span>{label}</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Back to the queue (unassigned)</option>
            {candidates.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        {footnote && <p className="tm-muted-text">{footnote}</p>}
      </div>
    </Modal>
  );
}
