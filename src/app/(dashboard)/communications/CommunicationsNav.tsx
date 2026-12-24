"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AI_NAME } from "@/config/ai.ts";
import { ClockIcon, FileTextIcon, FolderOpenIcon, ListIcon, SendIcon, WorkflowIcon } from "@/components/common/icons.tsx";
import { useSession } from "@/features/accounts/components/session.tsx";
import { can, type TeamPermission } from "@/features/accounts/types.ts";

const LINKS: { href: string; label: string; icon: ReactNode; perm: TeamPermission }[] = [
  { href: "/communications/fan-lists", label: "Fan Lists", icon: <ListIcon />, perm: "workspace.fan_lists" },
  { href: "/communications/flows", label: "Flows", icon: <WorkflowIcon />, perm: "workspace.automations" },
  { href: "/communications/scripts", label: `${AI_NAME} Scripts`, icon: <FileTextIcon />, perm: "izzy.setup_content" },
  { href: "/communications/message-library", label: "Message Library", icon: <FolderOpenIcon />, perm: "library.use" },
  { href: "/communications/expired-fans", label: "Expired Fans", icon: <ClockIcon />, perm: "workspace.super_mass" },
  { href: "/communications/super-mass", label: "Super Mass", icon: <SendIcon />, perm: "workspace.super_mass" },
];

/** The Communications sections (same entries and order as SuperCreator's menu), drawn like the Creator tab's pills. */
export function CommunicationsNav() {
  const path = usePathname();
  const { me } = useSession();
  const links = LINKS.filter((l) => !me || me.role !== "chatter" || can(me, l.perm));
  return (
    <nav className="tabs-row" aria-label="Communications">
      {links.map((l) => <Link key={l.href} href={l.href} prefetch className="tab-btn" aria-current={path.startsWith(l.href) ? "page" : undefined} aria-selected={path.startsWith(l.href)}>{l.icon}<span>{l.label}</span></Link>)}
    </nav>
  );
}
