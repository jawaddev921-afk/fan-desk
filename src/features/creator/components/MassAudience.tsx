"use client";
import { money } from "@/lib/client/format.ts";
import { useState } from "react";
import { Avatar } from "@/components/common/Avatar.tsx";
import { SearchIcon, WarnIcon } from "@/components/common/icons.tsx";
import { useAudience } from "./useAudience.tsx";
import { Loading } from "@/components/common/Loading.tsx";

export const MAX_REACH = 100_000; // what the recording's warning says one Super Mass can reach
export const MIN_PRICE = 3;
export const MAX_PRICE = 200;
type Rule = { field: string; op: string; value: string };
export type MassDraftFacts = { caption: string; mediaCount: number; price: string; personalized: boolean; needsPrice: boolean; later: boolean; when: string; reach: number | null };

/**
 * "Who gets it": the fans a mass message would reach, in a list that scrolls (the first 100, or what a search finds), each with the first words of their own copy of the message.
 * Under the heading, only what is wrong with the draft (nothing is shown when all is well). Nothing is sent.
 */
export function MassAudience({ accountId, caption, mediaCount, price, personalized, needsPrice, later, when, reach, mode, rules, listIds, excludeCount }: MassDraftFacts & { accountId: string; mode: "suggested" | "lists"; rules: Rule[]; listIds: number[]; excludeCount: number }) {
  const [q, setQ] = useState("");
  const n = Number(price);
  const warnings = [
    !caption.trim() && mediaCount === 0 && "There is no message or media to send.",
    needsPrice && !personalized && (!price || n < MIN_PRICE || n > MAX_PRICE) && `The price must be between $${MIN_PRICE} and $${MAX_PRICE}.`,
    reach != null && reach > MAX_REACH && `This audience is larger than one Super Mass can reach: only ${MAX_REACH.toLocaleString()} fans will be messaged.`,
    later && (!when || new Date(when).getTime() <= Date.now()) && "The send time is in the past.",
    reach === 0 && "The audience is empty: nobody would get this.",
  ].filter((x): x is string => !!x);

  const fans = useAudience(accountId, mode, rules, listIds, q);

  return (
    <section className="sm-card sm-audience">
      <div className="sm-aud-head">
        <h4>Who gets it</h4>
        <span className="muted grow">{reach == null ? "All fans" : `${reach.toLocaleString()} ${reach === 1 ? "fan" : "fans"}`}{fans && reach != null && fans.length < reach ? `, showing the first ${fans.length}` : ""}</span>
        <label className="search-box"><SearchIcon /><input aria-label="Search the audience" placeholder="Search fans" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
      {warnings.map((w) => <div className="sm-warn soft" role="alert" key={w}><WarnIcon /><span>{w}</span></div>)}
      <div className="sm-aud-list" role="list" aria-label="Fans who get this message">
        {fans === null && <Loading label="Loading fans" />}
        {fans?.length === 0 && <p className="muted">{q ? "No fan matches that search." : "No fans to show."}</p>}
        {fans?.map((f) => {
          const name = f.name || f.username || f.id;
          return (
            <div className="sm-aud-row" role="listitem" key={f.id}>
              <Avatar name={name} id={f.id} />
              <div className="grow"><b>{name}</b> {f.username && <span className="muted">@{f.username}</span>}<small>{caption.trim() ? Array.from(caption.replace(/\{name\}/g, name)).slice(0, 60).join("") : "Media only"}</small></div>
              <span className="sm-aud-spend">{f.spendKnown ? money(f.spend) : "-"}</span>
            </div>
          );
        })}
      </div>
      {excludeCount > 0 && <p className="muted fine">The count already leaves out your excluded lists; this list does not yet, so a fan on an excluded list can still appear here.</p>}
    </section>
  );
}
