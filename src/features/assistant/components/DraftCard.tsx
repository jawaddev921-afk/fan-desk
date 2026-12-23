"use client";
import { AI_NAME } from "@/config/ai.ts";
import { money } from "@/lib/client/format.ts";
import { useRef } from "react";
import type { OutboxView } from "../types.ts";

/** An AI draft waiting for approval, or a send that failed / has an unknown result. */
export function DraftCard({ item, busy, onApprove, onReject, canApprove = true }: { item: OutboxView; busy: boolean; onApprove(text: string): void; onReject(): void; canApprove?: boolean }) {
  const text = useRef<HTMLTextAreaElement>(null);
  const draft = item.status === "draft";
  const files = item.media?.length ?? 0;
  const attached = files || item.price ? <div className="muted">{[files && `${files} ${files === 1 ? "photo or video" : "photos and videos"}`, item.price ? `locked for ${money(item.price)}` : files && "free"].filter(Boolean).join(", ")}</div> : null;
  return (
    <div className="draft">
      <div className="label">
        {draft ? (
          <>
            {item.campaign ? "Bump draft" : `${AI_NAME}'s draft`}: not sent until you approve
            {item.error && <span className="warn"> · {item.error}</span>}
          </>
        ) : (
          `${item.status}: ${item.error} (check OnlyFans before resending)`
        )}
      </div>
      {draft ? (
        <>
          <div className="msg out">{item.text}</div>
          {attached}
          {canApprove ? (
            <>
              <textarea ref={text} defaultValue={item.text} aria-label={`Edit ${AI_NAME}'s draft`} />
              <div className="row">
                <button className="primary" disabled={busy} onClick={() => onApprove(text.current?.value ?? item.text)}>Approve &amp; send</button>
                <button className="ghost" disabled={busy} onClick={onReject}>Reject</button>
              </div>
            </>
          ) : (
            <div className="row"><span className="muted">Approve or reject needs the “Approve or reject drafts” permission.</span></div>
          )}
        </>
      ) : (
        <>
          <div className="msg out">{item.text}</div>
          {attached}
          {canApprove && <div className="row"><button disabled={busy} onClick={onReject}>Dismiss</button></div>}
        </>
      )}
    </div>
  );
}
