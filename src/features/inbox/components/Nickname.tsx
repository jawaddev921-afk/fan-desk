"use client";
import { useState } from "react";
import { PencilIcon } from "@/components/common/icons.tsx";

/** "Add nickname" beside the fan's name: shows the nickname (or the prompt) and a pencil; editing saves on Enter or when the box loses focus. An empty box removes it. */
export function Nickname({ value, onSave }: { value: string; onSave(nickname: string): Promise<unknown> | void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const done = (save: boolean) => {
    setEditing(false);
    if (save && text.trim() !== value) void onSave(text.trim());
  };
  if (editing) {
    return (
      <input
        className="nick-input"
        autoFocus
        aria-label="Nickname"
        maxLength={40}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => done(true)}
        onKeyDown={(e) => { if (e.key === "Enter") done(true); else if (e.key === "Escape") done(false); }}
      />
    );
  }
  return (
    <button type="button" className="nick-btn" aria-label={value ? `Nickname ${value}, change` : "Add nickname"} onClick={() => { setText(value); setEditing(true); }}>
      <span className={value ? "" : "muted"}>{value || "Add nickname"}</span>
      <PencilIcon />
    </button>
  );
}
