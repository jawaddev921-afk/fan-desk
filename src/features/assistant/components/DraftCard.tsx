"use client";
import { AI_NAME } from "@/config/ai.ts";
import { money } from "@/lib/client/format.ts";
import { useRef } from "react";
import type { OutboxView } from "../types.ts";

/** What goes out with a draft: "8 photos and videos, locked for $14.99". Empty when it is only words. */
export const attachedTo = (item: OutboxView): string => {
  const files = item.media?.length ?? 0;
  return [files && `${files} ${files === 1 ? "photo or video" : "photos and videos"}`, item.price ? `locked for ${money(item.price)}` : files && "free"].filter(Boolean).join(", ");
};

/** An AI draft waiting for approval that is not in the reply box (a second one, or for someone who cannot reply), or a send that failed / has an unknown result. */
export function DraftCard({ item, busy, onApprove, onReject, canApprove = true }: { item: OutboxView; busy: boolean; onApprove(text: string): void; onReject(): void; canApprove?: boolean }) {
  const text = useRef<HTMLTextAreaElement>(null);
  const draft = item.status === "draft";
  const attached = attachedTo(item) ? <div className="muted">{attachedTo(item)}</div> : null;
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
          {!canApprove && <div className="msg out">{item.text}</div>}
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
