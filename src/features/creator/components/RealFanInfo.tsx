"use client";
import { useCallback, useEffect, useState } from "react";
import { useSession } from "@/features/accounts/components/session.tsx";
import { FanPanel } from "@/features/inbox/components/FanPanel.tsx";
import type { FactView, FanView, FlowInfo, FlowRunView, MessageView, PaymentView } from "@/features/inbox/types.ts";
import { enc } from "@/lib/client/api.ts";
import { Loading } from "@/components/common/Loading.tsx";

type Detail = { fan: FanView; messages: MessageView[]; topPercent: number | null; facts: FactView[]; flows: FlowRunView[]; flowList: FlowInfo[]; payments: PaymentView[] };

/** The Inbox's fan panel (info, notes, purchases, flows) for the real fan chosen in Try Jazz. */
export function RealFanInfo({ accountId, fanId, only }: { accountId: string; fanId: string; only?: "insights" | "history" | "flows" }) {
  const { call } = useSession();
  const base = `/api/accounts/${enc(accountId)}/fans/${enc(fanId)}`;
  const [d, setD] = useState<Detail | null>(null);
  const load = useCallback(async () => setD(await call<Detail>("GET", base)), [call, base]);
  useEffect(() => {
    setD(null);
    void load().catch(() => {});
  }, [load]);
  if (!d) return <Loading label="Loading his info" />;
  return <div className="sim-fan-info"><FanPanel fan={d.fan} facts={d.facts} flows={d.flows} flowList={d.flowList} payments={d.payments} messages={d.messages} topPercent={d.topPercent} base={base} changed={load} thumbs={() => null} only={only} /></div>;
}
