"use client";
import { useEffect, useState } from "react";
import { enc } from "@/lib/client/api.ts";
import { useSession } from "@/features/accounts/components/session.tsx";
import type { EscalationReasonsView } from "../types.ts";
import { Loading } from "@/components/common/Loading.tsx";

/** For the Account Manager: why chats went to a person lately. A reason that comes back often is an answer Jazz does not have yet. */
export function EscalationCard() {
  const { account, call } = useSession();
  const accountId = account?.accountId;
  const [v, setV] = useState<EscalationReasonsView | null>(null);
  const [denied, setDenied] = useState(false); // a role without the monitoring or content permission gets a 404: show nothing

  useEffect(() => {
    if (!accountId) return;
    let live = true;
    call<EscalationReasonsView>("GET", `/api/accounts/${enc(accountId)}/escalation-reasons`).then((r) => live && setV(r)).catch(() => live && setDenied(true));
    return () => {
      live = false;
    };
  }, [accountId, call]);

  if (denied) return null;
  return (
    <div className="card">
      <h2>Why chats went to a person, last 30 days</h2>
      <div className="muted">
        {!v ? <Loading /> : !v.items.length ? "No chat was handed to a person lately." : (
          <>
            {v.items.map((i) => <div key={i.reason}>{i.count}× {i.reason}</div>)}
            <div>A reason that keeps coming back is an answer Jazz does not have yet: add it in the Creator tab (Bio or Train answers).</div>
          </>
        )}
      </div>
    </div>
  );
}
