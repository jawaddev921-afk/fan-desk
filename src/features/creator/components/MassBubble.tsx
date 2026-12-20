"use client";
import { HourglassIcon, LockIcon } from "@/components/common/icons.tsx";
import { enc } from "@/lib/client/api.ts";

type Media = { id: string; type: string; free?: boolean };
const MAX_SHOWN = 9;

/** A mass message the way it sits in a fan's chat (the inbox's bubble): the pictures in a collage (paid ones blurred and locked until bought), the text, and a bar that says if it was bought. Used by the Review screen and the mock send. */
export function MassBubble({ accountId, text, media, priced, amount, bought = false }: { accountId: string; text: string; media: Media[]; priced: boolean; amount: string; bought?: boolean }) {
  const n = media.length;
  const shown = media.slice(0, n > MAX_SHOWN ? MAX_SHOWN : n);
  return (
    <div className={`msg out mass-bubble${priced ? ` ppv ${bought ? "paid" : "unpaid"}` : ""}`}>
      {n > 0 && (
        <div className={`media-grid ${n > 4 ? "many" : `n${n}`}`}>
          {shown.map((m, i) => {
            const locked = !m.free && priced && !bought;
            return (
              <span key={m.id} className={`cell ${n === 1 ? "portrait" : n === 3 && i === 0 ? "wide" : "square"}`}>
                <img className={`mock-media${locked ? " locked" : ""}`} src={`/api/accounts/${enc(accountId)}/creator/vault-thumb?id=${enc(m.id)}`} alt="" loading="lazy" draggable={false} />
                {locked && <span className="cell-lock" aria-label="Not paid yet"><LockIcon /></span>}
              </span>
            );
          })}
        </div>
      )}
      {text && <span>{text}</span>}
      <span className="msg-foot"><span>Mass message</span><time>now</time></span>
      {priced && <div className="ppv-bar"><LockIcon /><b>{amount} {bought ? "paid" : "not paid yet"}</b>{!bought && <HourglassIcon />}</div>}
    </div>
  );
}
