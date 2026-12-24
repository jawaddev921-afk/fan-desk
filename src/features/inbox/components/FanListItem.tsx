import Link from "next/link";
import type { ReactNode } from "react";
import { Avatar } from "@/components/common/Avatar.tsx";
import { ago, money } from "@/lib/client/format.ts";
import type { FanView } from "../types.ts";

/** Where the page loads a fan's photo from (our own route), or null when we have none. */
export const avatarSrc = (f: { account_id: string; fan_id: string; avatar_url: string | null }): string | null =>
  f.avatar_url ? `/api/accounts/${encodeURIComponent(f.account_id)}/avatar?fan=${encodeURIComponent(f.fan_id)}` : null;

export const fanName = (f: { name: string | null; username: string | null; fan_id: string }): string => f.name || f.username || f.fan_id;

/** Props for a link from one chat to another (or back to the list): the inbox layout draws the chat from the address, so the server is not asked for a page first. */
export const inboxLink = (href: string) => ({
  href,
  prefetch: false,
  onNavigate: (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (window.location.pathname !== href) window.history.pushState(null, "", href);
  },
});

/** One fan in a list: opens that fan's conversation. `tags` are the small labels (to review, with a human, ...). The purple dot = his last message has no answer yet. */
export function FanListItem({ fan, summary, tags, selected = false, unread = false }: { fan: FanView; summary: string; tags?: ReactNode; selected?: boolean; unread?: boolean }) {
  return (
    <Link {...inboxLink(`/inbox/${fan.fan_id}`)} className={`fan${selected ? " sel" : ""}`} aria-current={selected ? "true" : undefined}>
      <Avatar name={fanName(fan)} id={fan.fan_id} src={avatarSrc(fan)} />
      <span>
        <span className="fan-top">
          <span className="name">{fanName(fan)}</span>
          {fan.nickname && <span className="nick">&ldquo;{fan.nickname}&rdquo;</span>}
          <span className={`when${unread ? " new" : ""}`}>{ago(fan.last_message_at)}</span>
        </span>
        <span className="fan-tags">
          {tags}
          {fan.assigned_name && <span className="tag ai">Assigned: {fan.assigned_name}</span>}
        </span>
        <span className="fan-sum">
          {Number(fan.total_spend) > 0 && <b className="spend">{money(fan.total_spend)}</b>}
          <span>{summary}</span>
          {unread && <i className="unread-dot" aria-label="Unread" />}
        </span>
      </span>
    </Link>
  );
}
