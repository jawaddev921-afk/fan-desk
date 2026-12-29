"use client";
import { Loading } from "@/components/common/Loading.tsx";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/client/api.ts";
import { useSession } from "@/features/accounts/components/session.tsx";
import { AlertsContext, PresenceContext } from "@/features/accounts/components/presence.tsx";
import { can, managesTeam, type Presence, type TeamPermission } from "@/features/accounts/types.ts";
import { ProfileMenu } from "./ProfileMenu.tsx";
import { TABS } from "@/config/navigation.ts";

const TAB_PERMS: Record<string, TeamPermission[]> = {
  "/inbox": ["inbox.view"],
  "/communications": ["workspace.fan_lists", "workspace.automations", "library.use", "workspace.super_mass", "izzy.setup_content"],
  "/creator": ["izzy.setup_settings", "izzy.setup_content", "izzy.turn_off", "izzy.turn_on_time_wasters", "izzy.chat_monitoring"],
  "/assistant": ["izzy.chat_monitoring", "jazz.use", "izzy.setup_settings"],
  "/team": ["team.add_remove_creators", "team.approve_remove_members", "team.assign_creators", "team.roles_management", "team.edit_member_settings"],
  "/connection": ["team.add_remove_creators"],
};

const IDLE_MS = 5 * 60_000; // no mouse or key for this long: the team sees "Idle"

/** The top bar and the page area shared by every dashboard page. */
export function Shell({ children }: { children: ReactNode }) {
  const { me, loading, call } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const [alerts, setAlerts] = useState(0); // chats that waited too long for a reply and were reported to this person
  const [presence, setPresence] = useState<Record<number, Presence>>({}); // who of the team is here now (managers only)
  useEffect(() => {
    if (!me || me.pendingTeam) return;
    let live = true;
    let touched = Date.now();
    const touch = () => { touched = Date.now(); };
    const events = ["pointermove", "pointerdown", "keydown", "wheel"] as const;
    for (const e of events) window.addEventListener(e, touch, { passive: true });
    const load = () => void api<{ unread: number; presence: Record<number, Presence> }>("GET", `/api/team/alerts${Date.now() - touched < IDLE_MS ? "?active" : ""}`)
      .then((r) => { if (live) { setAlerts(r.unread); setPresence(r.presence); } }).catch(() => {});
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 30_000);
    return () => { live = false; clearInterval(t); for (const e of events) window.removeEventListener(e, touch); };
  }, [me?.userId, me?.pendingTeam]); // eslint-disable-line react-hooks/exhaustive-deps
  const chatter = me?.role === "chatter" || !!me?.pendingTeam; // a chatter, or someone waiting to be approved: inbox and team only
  const allowed = (href: string) => {
    if (!me || !chatter) return true;
    if (me.pendingTeam) return href === "/inbox" || href === "/team";
    const perms = TAB_PERMS[href];
    return !perms || perms.some((p) => can(me, p));
  };
  const visibleTabs = TABS.filter((t) => allowed(t.href));
  const needsKey = !!me && !me.connection && !chatter && pathname !== "/connection" && pathname !== "/team" && pathname !== "/settings";
  // A chatter can open settings, the inbox/team (always visible to team members), and any tab their permissions allow.
  const tab = Object.keys(TAB_PERMS).find((h) => pathname === h || pathname.startsWith(`${h}/`));
  const lost = chatter && !/^\/(inbox|team|settings)(\/|$)/.test(pathname) && !(tab && allowed(tab));

  // Nothing works before a OFMAPI key is connected, so every other page sends the user to the connection page.
  useEffect(() => {
    if (needsKey) router.replace("/connection");
    else if (lost) router.replace("/inbox");
  }, [needsKey, lost, router]);

  if (loading || !me || needsKey) return <Loading full />;

  const waiting = me.accounts.reduce((n, a) => n + a.counts.pending, 0);
  const credits = me.connection?.creditsBalance;

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand"><span className="logo" aria-hidden="true" />Fan Desk</span>
        <nav className="tabs" aria-label="Main">
          {visibleTabs.map((t) => {
            const active = pathname === t.href || pathname.startsWith(`${t.href}/`);
            const count = t.href === "/inbox" ? waiting : t.href === "/team" && !managesTeam(me) ? alerts : 0; // who manages the team sees it on the Work tab of that page
            return (
              <Link key={t.href} href={t.href} prefetch className={`tab${active ? " active" : ""}`} aria-current={active ? "page" : undefined}>
                {t.label}
                {count > 0 && <span className="count" aria-label={t.href === "/team" ? `${count} alerts` : `${count} waiting`}>{count}</span>}
              </Link>
            );
          })}
        </nav>
        <span className="grow" />
        {credits != null && <span className="chip" title="OFMAPI credits left">{credits} credits</span>}
        <ProfileMenu name={me.name} email={me.email} credits={credits} onLogout={async () => { await call("POST", "/api/auth/logout").catch(() => {}); router.replace("/login"); }} />
      </header>
      <PresenceContext value={presence}><AlertsContext value={alerts}><div className="content">{children}</div></AlertsContext></PresenceContext>
    </div>
  );
}
