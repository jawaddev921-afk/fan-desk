"use client";
import { useEffect, useState } from "react";
import { useSession } from "@/features/accounts/components/session.tsx";
import { enc } from "@/lib/client/api.ts";
import type { FanPreview } from "../types.ts";

const AUDIENCE_SHOWN = 100;
export type AudienceRule = { field: string; op: string; value: string };

/** The fans a mass message would reach: a ready-made segment's fans, or the fans of the chosen lists (none chosen: all fans). The first 100, or what the search finds; null while loading. */
export function useAudience(accountId: string, mode: "suggested" | "lists", rules: AudienceRule[], listIds: number[], q: string): FanPreview["fans"] | null {
  const { call, run } = useSession();
  const [fans, setFans] = useState<FanPreview["fans"] | null>(null);
  const key = JSON.stringify([mode, rules, listIds]);
  useEffect(() => {
    const t = setTimeout(() => void run(async () => {
      const ask = async (body: object) => (await call<FanPreview>("POST", `/api/accounts/${enc(accountId)}/creator/fan-preview`, { page: 1, size: AUDIENCE_SHOWN, desc: true, q, ...body })).fans;
      const blank = { match: "all", rules: [] };
      if (mode === "suggested") return setFans(await ask({ rules: { match: "all", rules } }));
      if (!listIds.length) return setFans(await ask({ rules: blank }));
      const seen = new Map<string, FanPreview["fans"][number]>(); // fans of several lists: put them together, each once
      for (const id of listIds.slice(0, 5)) for (const f of await ask({ rules: blank, listId: id })) seen.set(f.id, f);
      setFans([...seen.values()].slice(0, AUDIENCE_SHOWN));
    }), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, key, q, call, run]);
  return fans;
}
