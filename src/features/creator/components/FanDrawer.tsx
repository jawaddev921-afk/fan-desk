"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CloseIcon } from "@/components/common/icons.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { FanPanel } from "@/features/inbox/components/FanPanel.tsx";
import type { FactView, FanView, FlowInfo, FlowRunView, MessageView, PaymentView } from "@/features/inbox/types.ts";
import { enc } from "@/lib/client/api.ts";
import { Loading } from "@/components/common/Loading.tsx";

type Detail = { fan: FanView; messages: MessageView[]; topPercent: number | null; facts: FactView[]; flows: FlowRunView[]; flowList: FlowInfo[]; payments: PaymentView[] };

/** "Fan details" beside a fans table: the same panel as in an open chat (insights, purchase history, flows) and a link to the conversation. */
export function FanDrawer({ accountId, fanId, onClose }: { accountId: string; fanId: string; onClose: () => void }) {
  const { call } = useSession();
  const base = `/api/accounts/${enc(accountId)}/fans/${enc(fanId)}`;
  const [d, setD] = useState<Detail | null>(null);
  const load = useCallback(async () => setD(await call<Detail>("GET", base)), [call, base]);
  useEffect(() => {
    setD(null);
    void load().catch(() => {});
  }, [load]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <aside className="fan-drawer" role="dialog" aria-label="Fan details">
      <div className="row">
        <h3 className="grow">Fan details</h3>
        <button type="button" className="icon-link" aria-label="Close" onClick={onClose}><CloseIcon /></button>
      </div>
      {!d ? <Loading /> : (
        <>
          <div className="fan-drawer-who"><b>{d.fan.nickname || d.fan.name || d.fan.username || d.fan.fan_id}</b>{d.fan.username && <div className="muted">@{d.fan.username}</div>}</div>
          <FanPanel fan={d.fan} facts={d.facts} flows={d.flows} flowList={d.flowList} payments={d.payments} messages={d.messages} topPercent={d.topPercent} base={base} changed={load} thumbs={() => null} />
          <div className="fan-drawer-foot"><Link className="button-link" href={`/inbox/${enc(fanId)}`}>Open conversation</Link></div>
        </>
      )}
    </aside>
  );
}
