"use client";
import { useEffect, useState } from "react";
import { enc } from "@/lib/client/api.ts";
import { useSession } from "@/features/accounts/components/session.tsx";
import type { ShadowView } from "../types.ts";
import { Loading } from "@/components/common/Loading.tsx";

/** How far Jazz could be trusted on its own: its drafts of the last 30 days, and what the team did with the ones auto-send would have let go. */
export function ShadowCard() {
  const { account, call } = useSession();
  const accountId = account?.accountId;
  const [s, setS] = useState<ShadowView | null>(null);
  const [denied, setDenied] = useState(false); // a role without the monitoring or settings permission gets a 404: show nothing

  useEffect(() => {
    if (!accountId) return;
    let live = true;
    call<ShadowView>("GET", `/api/accounts/${enc(accountId)}/shadow`).then((v) => live && setS(v)).catch(() => live && setDenied(true));
    return () => {
      live = false;
    };
  }, [accountId, call]);

  if (denied) return null;
  const done = s ? s.same + s.edited + s.rejected : 0;
  return (
    <div className="card">
      <h2>Could Jazz send on its own? Last 30 days</h2>
      <div className="muted">
        {!s ? <Loading /> : !s.drafts ? "No drafts yet. This fills in while the account is in draft mode." : (
          <>
            <div>Jazz wrote {s.drafts} drafts. The safety checks would have let {s.would} of them go without a person.</div>
            {s.would > 0 && (
              <div>
                Of those {s.would}: {s.same} approved as written, {s.edited} edited first, {s.rejected} rejected, {s.open} still waiting.
                {done > 0 && <> <b>{Math.round((s.same / done) * 100)}% went out exactly as Jazz wrote them.</b></>}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
