"use client";
import { createContext, useContext } from "react";
import { ago } from "@/lib/client/format.ts";
import type { Presence } from "../types.ts";

/** Team member id to their status, refreshed with the alerts poll in Shell. Empty for someone who does not manage the team. */
export const PresenceContext = createContext<Record<number, Presence>>({});
/** Unread team alerts of this person, read by the same poll in Shell.tsx. */
export const AlertsContext = createContext(0);
export const usePresence = () => useContext(PresenceContext);

const NAMES = { online: "Online", idle: "Idle", away: "Away" } as const;
export const presenceText = (p: Presence): string => (p.state === "offline" ? (p.seenAt ? `Last seen ${ago(p.seenAt)} ago` : "Not seen yet") : NAMES[p.state]);

/** A dot and a word: in Fan Desk now, idle, away, or when they were last here. */
export function PresenceTag({ userId }: { userId: number }) {
  const p = usePresence()[userId];
  if (!p) return null;
  return <span className={`presence is-${p.state}`} title="Status in this app, up to 30 seconds old">{presenceText(p)}</span>;
}
