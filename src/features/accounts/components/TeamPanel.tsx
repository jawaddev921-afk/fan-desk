"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/common/Avatar.tsx";
import { useDialogs } from "@/components/common/Dialogs.tsx";
import { Loading } from "@/components/common/Loading.tsx";
import { Modal } from "@/components/common/Modal.tsx";
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, CopyIcon, FilterIcon, InfoIcon, ListIcon, LockIcon, PencilIcon, PlusIcon, SearchIcon, SortIcon, TrashIcon, UserIcon, UsersIcon } from "@/components/common/icons.tsx";
import { can, defaultSection, PERMISSION_GROUPS, rolePurpose, TEAM_PERMISSIONS, teamSections, type AccountView, type MeView, type PermissionColumn, type TeamAccess, type TeamPermission, type TeamRole, type TeamSection } from "../types.ts";
import { MoveChatsDialog } from "./MoveChatsDialog.tsx";
import { TeamAlerts } from "./TeamAlerts.tsx";
import { TeamNeedsYou } from "./TeamNeedsYou.tsx";
import { TeamTimeOff } from "./TeamTimeOff.tsx";
import { MyNumbers, TeamInsights } from "./TeamInsights.tsx";
import { useSession } from "./session.tsx";

type Member = {
  user_id: number;
  status: "pending" | "active";
  email: string;
  name: string | null;
  display_name: string | null;
  role: string;
  permissions: TeamPermission[];
  account_ids: string[];
  tags: string[];
  commission_pct: number | null; // null = this viewer may not see it
  hourly_rate: number | null;
  removed_at: number | null;
};
type TeamGroup = { id: number; owner_id: number; name: string; created_at: number; member_ids: number[]; weights?: { userId: number; weight: number }[] };
type TeamData = { invite: string; members: Member[]; removed: Member[]; roles: TeamRole[]; groups?: TeamGroup[] };
type Tab = "all" | "pending" | "removed";

const sorted = (perms: readonly TeamPermission[]): TeamPermission[] => TEAM_PERMISSIONS.filter((p) => perms.includes(p));

function initials(name: string | null, email: string): string {
  const base = (name?.trim() || email.split("@")[0] || "?").trim();
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts[1]?.[0] ?? "";
  return `${first}${second}`.toUpperCase();
}

function accountName(a: AccountView): string {
  return a.settings.name || a.displayName || a.username || a.accountId;
}

const whoOf = (m: { name: string | null; email: string }) => m.name || m.email.split("@")[0];

/** A light input box with its unit, saved on blur (Supercreator's commission / hourly rate cells). */
function MoneyField({ value, kind, onSave, label }: { value: number; kind: "pct" | "rate"; onSave: (n: number) => void; label: string }) {
  const [draft, setDraft] = useState(String(value ?? 0));
  useEffect(() => setDraft(String(value ?? 0)), [value]);
  const commit = () => {
    const n = Number(draft);
    if (draft.trim() === "" || !Number.isFinite(n) || n < 0 || (kind === "pct" && n > 100)) {
      setDraft(String(value ?? 0));
      return;
    }
    if (n === value) return;
    onSave(n);
  };
  return (
    <div className={`tm-num tm-num-${kind}`}>
      {kind === "rate" && <span className="tm-unit pre">$</span>}
      <input
        type="number"
        inputMode="decimal"
        min={0}
        max={kind === "pct" ? 100 : undefined}
        step="any"
        value={draft}
        aria-label={label}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      />
      {kind === "pct" && <span className="tm-unit post">%</span>}
    </div>
  );
}

/** Role dropdown with the lock mark (permissions come from the Role Permissions Table). */
function RoleSelect({ value, roles, onChange }: { value: string; roles: TeamRole[]; onChange: (name: string) => void }) {
  const names = roles.filter((r) => r.name !== "Owner").map((r) => r.name);
  const options = names.includes(value) ? names : [value, ...names];
  return (
    <div className="tm-role-select">
      <select value={value} aria-label={`Role for ${value}`} onChange={(e) => onChange(e.target.value)}>
        {options.map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
      <LockIcon />
    </div>
  );
}

/** Creator accounts multi-select: "All Accounts" or any subset of the owner's accounts. */
function AccountPicker({ accounts, selected, onChange, disabled }: { accounts: AccountView[]; selected: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const all = accounts.length > 0 && accounts.every((a) => selected.includes(a.accountId));
  const label = all ? "All Accounts" : selected.length === 0 ? "Select..." : selected.length === 1 ? accountName(accounts.find((a) => a.accountId === selected[0]) ?? accounts[0]) : `${selected.length} Accounts`;
  const pickAll = () => onChange(all ? [] : accounts.map((a) => a.accountId));
  const pick = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="tm-picker">
      <button type="button" className="tm-picker-btn tm-account-btn" aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen((v) => !v)}>
        <span className="tm-picker-label">{label}</span>
        <UsersIcon />
      </button>
      {open && (
        <>
          <button type="button" className="tm-pop-backdrop" aria-label="Close accounts" onClick={() => setOpen(false)} />
          <div className="tm-pop" role="listbox" aria-multiselectable="true" aria-label="Creator accounts">
            <label className="tm-pop-row">
              <input type="checkbox" checked={all} onChange={pickAll} />
              <span>All Accounts</span>
            </label>
            {accounts.map((a) => (
              <label key={a.accountId} className="tm-pop-row">
                <input type="checkbox" checked={selected.includes(a.accountId)} onChange={() => pick(a.accountId)} />
                <span>{accountName(a)}</span>
              </label>
            ))}
            {!accounts.length && <span className="tm-pop-empty">No accounts connected yet.</span>}
          </div>
        </>
      )}
    </div>
  );
}

/** Tags multi-select with an add box. */
function TagPicker({ tags, knownTags, onChange, disabled }: { tags: string[]; knownTags: string[]; onChange: (tags: string[]) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const options = [...new Set([...knownTags, ...tags])].sort((a, b) => a.localeCompare(b));
  const add = () => {
    const t = draft.trim().replace(/,+$/, "");
    if (!t) return;
    if (!tags.includes(t)) onChange([...tags, t]);
    setDraft("");
  };
  const toggle = (t: string) => onChange(tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t]);
  return (
    <div className="tm-picker tm-tag-picker">
      <button type="button" className="tm-picker-btn tm-tags-btn" aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen((v) => !v)}>
        {tags.length ? (
          <span className="tm-tag-chips">{tags.map((t) => <span key={t} className="tm-tag-chip">{t}</span>)}</span>
        ) : (
          <span className="tm-picker-placeholder">Select...</span>
        )}
        <ChevronDownIcon />
      </button>
      {open && (
        <>
          <button type="button" className="tm-pop-backdrop" aria-label="Close tags" onClick={() => setOpen(false)} />
          <div className="tm-pop tm-tag-pop" role="listbox" aria-multiselectable="true" aria-label="Tags">
            {options.length ? options.map((t) => (
              <label key={t} className="tm-pop-row">
                <input type="checkbox" checked={tags.includes(t)} onChange={() => toggle(t)} />
                <span>{t}</span>
              </label>
            )) : <span className="tm-pop-empty">No tags yet. Add one below.</span>}
            <div className="tm-tag-add">
              <input value={draft} placeholder="Add a tag" aria-label="Add a tag" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
              <button type="button" className="tm-mini" disabled={!draft.trim()} onClick={add}>Add</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function NameCell({ m, pending, editable, onPatch }: { m: Member; pending?: boolean; editable: boolean; onPatch: (userId: number, body: Record<string, unknown>, okText?: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.name ?? "");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) ref.current?.select(); }, [editing]);
  const start = () => { setDraft(m.display_name?.trim() || m.name || ""); setEditing(true); };
  const save = () => {
    setEditing(false);
    const v = draft.trim();
    if (v === (m.name ?? "")) return;
    void onPatch(m.user_id, { displayName: v || null }, "Name saved.");
  };
  return (
    <div className="tm-who">
      <span className={`tm-av tone-${m.user_id % 6}`} aria-hidden="true">{initials(m.name, m.email)}</span>
      <div className="tm-who-text">
        {editing ? (
          <input
            ref={ref}
            className="tm-name-input"
            aria-label="Display name"
            maxLength={60}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <div className="tm-name-row">
            <b className="tm-name">{whoOf(m)}</b>
            {editable && (
              <button type="button" className="tm-icon-btn tm-pencil" aria-label={`Edit name for ${whoOf(m)}`} title="Edit name" onClick={start}>
                <PencilIcon />
              </button>
            )}
            {pending && <span className="tm-pending-badge">Pending</span>}
          </div>
        )}
        <span className="tm-email">{m.email}</span>
      </div>
    </div>
  );
}

type RowProps = {
  m: Member;
  mode: "active" | "pending" | "removed";
  accounts: AccountView[];
  roles: TeamRole[];
  knownTags: string[];
  busy: boolean;
  onPatch: (userId: number, body: Record<string, unknown>, okText?: string) => Promise<void>;
  onRemove: (m: Member) => void;
  onRestore: (m: Member) => void;
  onApprove: (m: Member, accountIds: string[]) => Promise<void>;
};

function MemberRow({ m, mode, accounts, roles, knownTags, busy, onPatch, onRemove, onRestore, onApprove }: RowProps) {
  const { me } = useSession();
  const { confirm } = useDialogs();
  const self = !!me && me.userId === m.user_id;
  const canApprove = can(me, "team.approve_remove_members");
  const canAssign = can(me, "team.assign_creators") || canApprove;
  const canEditMember = can(me, "team.edit_member_settings") || canApprove;
  const [picked, setPicked] = useState<string[]>(() => (m.account_ids.length ? m.account_ids : mode === "pending" ? accounts.map((a) => a.accountId) : []));
  const [approving, setApproving] = useState(false);
  const removed = mode === "removed";
  const pending = mode === "pending";
  const work = busy || approving;
  const setAccounts = (ids: string[]) => {
    if (!canAssign || self) return;
    setPicked(ids);
    if (!pending && !removed) void onPatch(m.user_id, { accountIds: ids }, "Accounts saved.");
  };
  const approve = () => {
    if (!canApprove || self) return;
    setApproving(true);
    void onApprove(m, picked).finally(() => setApproving(false));
  };
  const allSelected = accounts.length > 0 && accounts.every((a) => picked.includes(a.accountId));
  const accountText = allSelected ? "All Accounts" : picked.length === 0 ? "No accounts" : picked.length === 1 ? accountName(accounts.find((a) => a.accountId === picked[0]) ?? accounts[0]) : `${picked.length} Accounts`;
  return (
    <tr className={`tm-row${pending ? " is-pending" : ""}`}>
      <td className="tm-cell-name" data-label="Name">
        <NameCell m={m} pending={pending} editable={!removed && canEditMember && !self} onPatch={onPatch} />
      </td>
      <td data-label="Role">
        {removed ? (
          <span className="tm-role-static disabled"><span>{m.role}</span><LockIcon /></span>
        ) : (
          <RoleSelect value={m.role} roles={roles} onChange={(name) => { if (!canEditMember || self) return; void (async () => { if (!pending && !(await confirm(`Change ${m.name || m.email} from ${m.role} to ${name}? ${rolePurpose(name)}`, "Change role"))) return; await onPatch(m.user_id, { role: name }, "Role saved."); })(); }} />
        )}
      </td>
      <td data-label="Creator accounts">
        {removed ? (
          <span className="tm-static-box"><span className="tm-static-label">{accountText}</span><UsersIcon /></span>
        ) : (
          <AccountPicker accounts={accounts} selected={picked} onChange={setAccounts} />
        )}
      </td>
      <td data-label="Tags">
        {removed ? (
          <span className="tm-tag-static">{m.tags.length ? m.tags.map((t) => <span key={t} className="tm-tag-chip">{t}</span>) : <span className="tm-dash">—</span>}</span>
        ) : (
          <TagPicker tags={m.tags} knownTags={knownTags} onChange={(tags) => { if (!canEditMember || self) return; void onPatch(m.user_id, { tags }, "Tags saved."); }} />
        )}
      </td>
      <td className="tm-cell-num" data-label="Commission (%)">
        {m.commission_pct === null ? (
          <span className="tm-num-static">Hidden</span>
        ) : removed ? (
          <span className="tm-num-static">{m.commission_pct}%</span>
        ) : (
          <MoneyField value={m.commission_pct} kind="pct" label={`Commission (%) for ${whoOf(m)}`} onSave={(n) => { if (!canEditMember || self) return; void onPatch(m.user_id, { commissionPct: n }, "Commission saved."); }} />
        )}
      </td>
      <td className="tm-cell-num" data-label="Hourly rate ($)">
        {m.hourly_rate === null ? (
          <span className="tm-num-static">Hidden</span>
        ) : removed ? (
          <span className="tm-num-static">${m.hourly_rate}</span>
        ) : (
          <MoneyField value={m.hourly_rate} kind="rate" label={`Hourly rate ($) for ${whoOf(m)}`} onSave={(n) => void onPatch(m.user_id, { hourlyRate: n }, "Hourly rate saved.")} />
        )}
      </td>
      <td className="tm-cell-actions" data-label="">
        {removed ? (
          <button type="button" className="tm-restore" disabled={busy} onClick={() => onRestore(m)}>Restore</button>
        ) : pending ? (
          <div className="tm-row-actions">
            <button type="button" className="tm-grad tm-approve" disabled={work || !picked.length} title={picked.length ? "Approve this request" : "Pick at least one account first"} onClick={approve}>Approve</button>
            <button type="button" className="tm-remove" disabled={work} onClick={() => onRemove(m)}><TrashIcon /> Remove</button>
          </div>
        ) : (
          <button type="button" className="tm-remove" disabled={work} onClick={() => onRemove(m)}><TrashIcon /> Remove</button>
        )}
      </td>
    </tr>
  );
}

function OwnerRow({ me, accounts }: { me: MeView; accounts: AccountView[] }) {
  const name = me.name || "You";
  return (
    <tr className="tm-row tm-owner-row">
      <td className="tm-cell-name" data-label="Name">
        <div className="tm-who">
          <span className="tm-av tone-owner" aria-hidden="true">{initials(me.name, me.email)}</span>
          <div className="tm-who-text">
            <div className="tm-name-row"><b className="tm-name">{name}</b></div>
            <span className="tm-email">{me.email}</span>
          </div>
        </div>
      </td>
      <td data-label="Role">
        <span className="tm-role-static disabled" title="The creator of the account"><span>Creator</span><LockIcon /></span>
      </td>
      <td data-label="Creator accounts">
        <span className="tm-static-box" title={`${accounts.length} connected account${accounts.length === 1 ? "" : "s"}`}>
          <span className="tm-static-label">All Accounts</span><UsersIcon />
        </span>
      </td>
      <td data-label="Tags"><span className="tm-dash">—</span></td>
      <td className="tm-cell-num" data-label="Commission (%)"><span className="tm-dash">—</span></td>
      <td className="tm-cell-num" data-label="Hourly rate ($)"><span className="tm-dash">—</span></td>
      <td className="tm-cell-actions" data-label="">
        <button type="button" className="tm-remove" disabled title="You cannot remove yourself"><TrashIcon /> Remove</button>
      </td>
    </tr>
  );
}

type AssignmentData = { total: number; assigned: number; unassigned: number; by: { id: number; name: string; count: number }[] };

/** Who holds how many of an account's chats, counted by the server over every chat. */
function AssignmentOverview() {
  const { me, call, run } = useSession();
  const accounts = me?.accounts ?? [];
  const [accountId, setAccountId] = useState(accounts[0]?.accountId ?? "");
  const [data, setData] = useState<AssignmentData | null>(null);
  const load = useCallback(() => run(async () => {
    if (accountId) setData(await call<AssignmentData>("GET", `/api/accounts/${encodeURIComponent(accountId)}/assignment`));
  }), [accountId, call, run]);
  useEffect(() => { void load(); }, [load]);
  const share = (n: number) => (data && data.total ? Math.round((n / data.total) * 100) : 0);

  return (
    <section className="tm-card" aria-labelledby="tm-assign-overview">
      <div className="tm-card-head tm-card-title">
        <span className="tm-group-icon" aria-hidden="true"><ListIcon /></span>
        <div className="grow">
          <h3 id="tm-assign-overview">Assignment overview</h3>
          <p>Who holds how many chats, and how many nobody holds yet.</p>
        </div>
        <div className="tm-target">
          {accounts.length > 1 && (
            <select aria-label="Creator account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {accounts.map((a) => <option key={a.accountId} value={a.accountId}>{a.displayName || a.username || a.accountId}</option>)}
            </select>
          )}
          <button type="button" className="tm-outline-btn" onClick={() => void load()}>Refresh</button>
        </div>
      </div>
      {!data ? <Loading /> : data.total === 0 ? (
        <div className="tm-empty"><b>No chats yet.</b><span>Chats show up here once fans have written to this account.</span></div>
      ) : (
        <>
          <dl className="tm-numbers">
            <div><dt>Chats</dt><dd>{data.total}</dd></div>
            <div><dt>Held by a chatter</dt><dd>{data.assigned}</dd></div>
            <div className={data.unassigned > 0 ? "is-warn" : ""}><dt>Nobody holds</dt><dd>{data.unassigned}</dd></div>
          </dl>
          {data.by.length === 0 ? (
            <div className="tm-empty"><b>No chatters yet.</b><span>Approve a member who works chats, then hand out the chats.</span></div>
          ) : (
            <ul className="tm-ao-rows">
              {data.by.map((r) => (
                <li key={r.id}>
                  <span className="tm-person"><Avatar name={r.name} id={String(r.id)} /><b>{r.name}</b></span>
                  <progress max={Math.max(1, data.total)} value={r.count} aria-label={`${r.name} holds ${r.count} of ${data.total} chats`} />
                  <span className="tm-ao-count">{r.count}<small>{share(r.count)}%</small></span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function GroupsPanel({ groups, members, reload }: { groups: TeamGroup[]; members: Member[]; reload: () => Promise<void> }) {
  const { call, run, setFlash, me } = useSession();
  const { confirm, prompt } = useDialogs();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<number | "new" | null>(null);
  const [assignGroup, setAssignGroup] = useState<TeamGroup | null>(null);
  const [editGroup, setEditGroup] = useState<TeamGroup | null>(null);
  const [lists, setLists] = useState<{ id: number; name: string; count: number }[]>([]);
  const [listId, setListId] = useState("");
  const [accountId, setAccountId] = useState(me?.accounts[0]?.accountId ?? "");
  const [weights, setWeights] = useState<Record<number, number>>({});
  const [previewFans, setPreviewFans] = useState<{ id: string; name: string | null; username: string | null }[]>([]);
  const [previewOpen, setPreviewOpen] = useState<{ chatter: string; fans: { id: string; name: string | null; username: string | null }[] } | null>(null);
  const [onlyUnassigned, setOnlyUnassigned] = useState(true);

  const create = () => void run(async () => {
    const n = name.trim();
    if (!n) return;
    setBusy("new");
    try {
      await call("POST", "/api/team/groups", { name: n });
      setName("");
      setFlash({ kind: "ok", text: `Group "${n}" created.` });
      await reload();
    } finally {
      setBusy(null);
    }
  });

  const saveMembers = (g: TeamGroup, memberIds: number[]) => void run(async () => {
    await call("PATCH", `/api/team/groups/${g.id}`, { memberIds });
    await reload();
  });

  const remove = (g: TeamGroup) => void run(async () => {
    if (!(await confirm(`Delete group "${g.name}"?`, "Delete"))) return;
    setBusy(g.id);
    try {
      await call("DELETE", `/api/team/groups/${g.id}`);
      setFlash({ kind: "ok", text: "Group deleted." });
      await reload();
    } finally {
      setBusy(null);
    }
  });

  const rename = (g: TeamGroup) => void run(async () => {
    const n = (await prompt(`New name for "${g.name}"`, { initial: g.name }))?.trim();
    if (!n || n === g.name) return;
    setBusy(g.id);
    try {
      await call("PATCH", `/api/team/groups/${g.id}`, { name: n });
      await reload();
    } finally {
      setBusy(null);
    }
  });

  const loadLists = async (aid: string) => {
    if (!aid) { setLists([]); setPreviewFans([]); return; }
    const res = await call<{ items: { id: number; data: { name?: string; count?: number } }[] }>("GET", `/api/accounts/${encodeURIComponent(aid)}/creator/items?kind=fanlist`);
    const next = res.items.map((it) => ({ id: it.id, name: it.data.name || `List ${it.id}`, count: Number(it.data.count ?? 0) }));
    setLists(next);
    if (next.length > 0) setListId((prev) => prev && next.some((l) => String(l.id) === prev) ? prev : String(next[0]!.id));
  };

  const loadPreviewFans = async (aid: string, lid: number) => {
    const res = await call<{ fans: { id: string; name: string | null; username: string | null }[] }>("POST", `/api/accounts/${encodeURIComponent(aid)}/creator/fan-preview`, { rules: {}, listId: lid, size: 500, page: 1, sort: "name", desc: false });
    setPreviewFans(res.fans.map((f) => ({ id: String(f.id), name: f.name, username: f.username })));
  };

  const openAssign = (g: TeamGroup) => void run(async () => {
    const aid = accountId || me?.accounts[0]?.accountId || "";
    setAccountId(aid);
    setAssignGroup(g);
    setListId("");
    const next: Record<number, number> = {};
    for (const id of g.member_ids) {
      const saved = (g.weights ?? []).find((w) => w.userId === id)?.weight;
      next[id] = saved ?? weights[id] ?? 1;
    }
    setWeights(next);
    await loadLists(aid);
  });

  const assignFanList = () => void run(async () => {
    if (!assignGroup || !accountId || !listId) return;
    if (!assignGroup.member_ids.length) { setFlash({ kind: "err", text: "Add chatters to this group first." }); return; }
    setBusy(assignGroup.id);
    try {
      const payload = { listId: Number(listId), onlyUnassigned, weights: assignGroup.member_ids.map((id) => ({ userId: id, weight: Math.max(1, Math.min(100, Number(weights[id] ?? 1) || 1)) })) };
      await call("PATCH", `/api/team/groups/${assignGroup.id}`, { weights: payload.weights }); // save default rates
      const res = await call<{ count: number; skipped?: number }>("POST", `/api/accounts/${encodeURIComponent(accountId)}/fans/assign-list`, payload);
      setFlash({ kind: "ok", text: `Assigned ${res.count} fan(s) to group "${assignGroup.name}".${onlyUnassigned ? " (already assigned fans were skipped)" : ""}` });
      setAssignGroup(null);
      await reload();
    } finally {
      setBusy(null);
    }
  });

  return (
    <section className="tm-card" id="tm-groups" aria-labelledby="tm-groups-title">
      <div className="tm-card-head tm-card-title">
        <span className="tm-group-icon" aria-hidden="true"><UsersIcon /></span>
        <div className="grow">
          <h3 id="tm-groups-title">Chatter Groups</h3>
          <p>Group chatters (Night team, VIP team), then hand a fan list or chosen chats to a whole group.</p>
        </div>
        <form className="tm-target" onSubmit={(e) => { e.preventDefault(); create(); }}>
          <input id="tm-new-group" aria-label="New group name" placeholder="New group, e.g. Night team" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="tm-grad" disabled={busy === "new" || !name.trim()}>Create group</button>
        </form>
      </div>
      {groups.length === 0 ? (
        <div className="tm-empty"><b>No groups yet.</b><span>Create a group and add chatters to it.</span></div>
      ) : (
        <div className="tm-groups">
          {groups.map((g) => {
            const rows = g.member_ids.map((id) => members.find((x) => x.user_id === id)).filter((m): m is Member => !!m);
            const rate = (id: number) => (g.weights ?? []).find((w) => w.userId === id)?.weight ?? 1;
            return (
              <article key={g.id} className="tm-group" aria-label={g.name}>
                <header className="tm-group-head">
                  <div className="tm-group-title">
                    <div>
                      <b>{g.name}</b>
                      <div className="tm-muted-text">{rows.length} chatter{rows.length === 1 ? "" : "s"}</div>
                    </div>
                  </div>
                  <span className="grow" />
                  <button type="button" className="tm-icon-btn" title="Rename group" aria-label={`Rename ${g.name}`} disabled={busy === g.id} onClick={() => rename(g)}><PencilIcon /></button>
                  <button type="button" className="tm-icon-btn" title="Delete group" aria-label={`Delete ${g.name}`} disabled={busy === g.id} onClick={() => remove(g)}><TrashIcon /></button>
                </header>
                {rows.length === 0 ? (
                  <p className="tm-muted-text tm-group-empty">No chatters yet. Add some, then hand this group a fan list.</p>
                ) : (
                  <ul className="tm-group-people">
                    {rows.slice(0, 5).map((m) => (
                      <li key={m.user_id}>
                        <span className="tm-person"><Avatar name={m.name || m.email} id={String(m.user_id)} />{m.name || m.email}</span>
                        {rate(m.user_id) !== 1 && <span className="tm-rate" title="Share of the chats handed to this group">x{rate(m.user_id)}</span>}
                      </li>
                    ))}
                    {rows.length > 5 && <li className="tm-muted-text">and {rows.length - 5} more</li>}
                  </ul>
                )}
                <footer className="tm-group-foot">
                  <button type="button" className="tm-outline-btn" disabled={busy === g.id} onClick={() => setEditGroup(g)}>Manage chatters</button>
                  <button type="button" className="tm-grad" disabled={busy === g.id || rows.length === 0} onClick={() => openAssign(g)} title={rows.length === 0 ? "Add chatters first" : undefined}>Assign fan list</button>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      {editGroup && (
        <Modal
          title={`Select chatters for ${editGroup.name}`}
          onClose={() => setEditGroup(null)}
          footer={<button type="button" className="tm-grad" onClick={() => setEditGroup(null)}>Done</button>}
        >
          <div className="tm-add-form">
            <p className="tm-muted-text">Pick chatters for this group. Only chat-eligible members are shown.</p>
            {members.length === 0 && <div className="tm-empty"><b>No active chatters yet.</b><span>Approve chatters in Team first.</span></div>}
            <div className="tm-member-pick-list">
              {members.map((m) => {
                const on = editGroup.member_ids.includes(m.user_id);
                return (
                  <label key={m.user_id} className={`tm-member-pick ${on ? "on" : ""}`}>
                    <input className="tm-check" type="checkbox" checked={on} onChange={() => {
                      const next = on ? editGroup.member_ids.filter((id) => id !== m.user_id) : [...editGroup.member_ids, m.user_id];
                      setEditGroup({ ...editGroup, member_ids: next });
                      saveMembers(editGroup, next);
                    }} />
                    <span className="tm-member-pick-avatar" aria-hidden="true"><UserIcon /></span>
                    <span className="tm-member-pick-meta">
                      <b>{m.name || m.email}</b>
                      <span>{m.email}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </Modal>
      )}

      {assignGroup && (() => {
        const selectedList = lists.find((l) => String(l.id) === listId);
        const total = selectedList?.count ?? 0;
        const rows = assignGroup.member_ids.map((id) => {
          const m = members.find((x) => x.user_id === id);
          const label = m ? (m.name || m.email) : `User ${id}`;
          const weight = Math.max(1, Math.min(100, Number(weights[id] ?? 1) || 1));
          return { id, label, weight };
        });
        const sum = rows.reduce((a, r) => a + r.weight, 0) || 1;
        const expanded = rows.flatMap((r) => Array(r.weight).fill(r.id));
        let assigned = 0;
        const preview = rows.map((r, i) => {
          const count = i === rows.length - 1 ? Math.max(0, total - assigned) : Math.round((total * r.weight) / sum);
          assigned += count;
          return { ...r, count };
        });
        const splitFor = (fans: { id: string; name: string | null; username: string | null }[]) => {
          const buckets = new Map<number, { id: string; name: string | null; username: string | null }[]>();
          for (const r of rows) buckets.set(r.id, []);
          fans.forEach((f, idx) => {
            const uid = expanded.length ? expanded[idx % expanded.length] : rows[0]?.id;
            if (uid && buckets.has(uid)) buckets.get(uid)!.push(f);
          });
          return buckets;
        };

        const openPreview = (r: { id: number; label: string }) => void run(async () => {
          if (!selectedList || !accountId) return;
          let fans = previewFans;
          if (!fans.length || true) {
            const res = await call<{ fans: { id: string; name: string | null; username: string | null }[] }>("POST", `/api/accounts/${encodeURIComponent(accountId)}/creator/fan-preview`, { rules: {}, listId: selectedList.id, size: 500, page: 1, sort: "name", desc: false });
            fans = res.fans.map((f) => ({ id: String(f.id), name: f.name, username: f.username }));
            setPreviewFans(fans);
          }
          const buckets = splitFor(fans);
          setPreviewOpen({ chatter: r.label, fans: buckets.get(r.id) ?? [] });
        });

        return (
        <Modal
          title={`Assign fan list to ${assignGroup.name}`}
          onClose={() => setAssignGroup(null)}
          footer={
            <>
              <button type="button" onClick={() => setAssignGroup(null)}>Cancel</button>
              <button type="button" className="tm-grad" disabled={!listId || busy === assignGroup.id} onClick={assignFanList}>Assign</button>
            </>
          }
        >
          <div className="tm-add-form tm-assign-form">
            <label className="tm-field"><span>Creator account</span>
              <select value={accountId} onChange={(e) => {
                  const v = e.target.value;
                  setAccountId(v);
                  setListId("");
                  setPreviewFans([]);
                  void run(() => loadLists(v));
                }}>
                {(me?.accounts ?? []).map((a) => <option key={a.accountId} value={a.accountId}>{a.displayName || a.username || a.accountId}</option>)}
              </select>
            </label>
            <label className="tm-field"><span>Fan list</span>
              <select value={listId} onChange={(e) => { setListId(e.target.value); setPreviewFans([]); }}>
                <option value="">{lists.length ? "Pick a fan list…" : "No fan lists found"}</option>
                {lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.count})</option>)}
              </select>
              {selectedList && <span className="tm-muted-text">{selectedList.count} fans in this list will be distributed.</span>}
              {lists.length === 0 && <span className="tm-muted-text">No fan list found for this account. Create one in Fan Lists first.</span>}
            </label>
            <label className="row tm-group-pick"><input type="checkbox" className="tbl-check" checked={onlyUnassigned} onChange={(e) => setOnlyUnassigned(e.target.checked)} /><span>Skip already assigned fans (recommended)</span></label>
            <div className="tm-field">
              <span>Distribution rate (per chatter)</span>
              <div className="tm-weights">
                {preview.map((r) => (
                  <div key={r.id} className="tm-weight-row">
                    <span className="tm-weight-user"><span className="tm-member-pill-icon" aria-hidden="true"><UserIcon /></span><span className="tm-weight-name">{r.label}</span></span>
                    <span className="tm-weight-input">
                      <label className="tm-weight-rate"><span>Rate</span><input type="number" min={1} max={100} value={r.weight} onChange={(e) => setWeights((w) => ({ ...w, [r.id]: Math.max(1, Math.min(100, Number(e.target.value) || 1)) }))} /></label>
                      <button type="button" className="tm-dist-count tm-dist-btn" disabled={!selectedList} onClick={() => openPreview(r)} title="Show fans for this chatter">{selectedList ? `~${r.count} fans` : "—"}</button>
                    </span>
                  </div>
                ))}
                {assignGroup.member_ids.length === 0 && <span className="tm-muted-text">Add chatters to this group first.</span>}
              </div>
              <p className="tm-muted-text">Default 1 = even split. Higher number means that chatter gets more chats. Click fan count to preview who goes where.</p>
            </div>
          </div>
        </Modal>
        );
      })()}

      {previewOpen && (
        <Modal title={`Fans assigned to ${previewOpen.chatter}`} onClose={() => setPreviewOpen(null)} footer={<button type="button" onClick={() => setPreviewOpen(null)}>Close</button>}>
          <div className="tm-preview-fans">
            <p className="tm-muted-text">{previewOpen.fans.length} fans in this preview.</p>
            {previewOpen.fans.length === 0 ? <div className="tm-empty"><b>No fans in this bucket.</b></div> : (
              <div className="tm-preview-list">
                {previewOpen.fans.map((f) => (
                  <div key={f.id} className="tm-preview-fan">
                    <span className="tm-member-pill-icon" aria-hidden="true"><UserIcon /></span>
                    <span className="tm-preview-fan-name">{f.name || f.username || f.id}</span>
                    {f.username && <span className="tm-muted-text">@{f.username}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}

/** The Role Permissions Table: built-in and custom roles as rows, grouped permission checkboxes as columns. */
function RolePermissions({ roles, setRoles, reload }: { roles: TeamRole[]; setRoles: (roles: TeamRole[]) => void; reload: () => Promise<void> }) {
  const { call, run, setFlash } = useSession();
  const { confirm, prompt } = useDialogs();
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [copyFrom, setCopyFrom] = useState("Chatter");
  const [adding, setAdding] = useState(false);

  const toggle = (role: TeamRole, col: PermissionColumn) => {
    if (!col.permission || role.name === "Owner") return;
    const next = new Set<TeamPermission>(role.permissions);
    // Replying, notes, approving and taking over need to see the chat: ticking one adds "OnlyFans Inbox", and unticking "OnlyFans Inbox" removes them.
    const needsView: TeamPermission[] = ["inbox.reply", "inbox.notes", "outbox.approve", "inbox.take_over"];
    const on = next.has(col.permission);
    if (on) next.delete(col.permission);
    else next.add(col.permission);
    if (col.permission === "inbox.view" && on) for (const p of needsView) next.delete(p);
    if (needsView.includes(col.permission) && !on) next.add("inbox.view");
    const permissions = sorted([...next]);
    setRoles(roles.map((r) => (r.id === role.id ? { ...r, permissions } : r)));
    void run(async () => {
      try {
        await call("PATCH", `/api/team/roles/${role.id}`, { permissions });
      } finally {
        await reload();
      }
    });
  };

  const rename = async (role: TeamRole) => {
    if (role.name === "Owner") return;
    const next = await prompt(`Rename the role "${role.name}"`, { initial: role.name });
    if (next === null) return;
    const name = next.trim();
    if (!name || name === role.name) return;
    await run(async () => {
      await call("PATCH", `/api/team/roles/${role.id}`, { name });
      setFlash({ kind: "ok", text: "Role renamed." });
      await reload();
    });
  };

  const remove = async (role: TeamRole) => {
    if (role.builtin) return;
    if (!(await confirm(`Delete the role "${role.name}"? Members with this role move to Chatter.`, "Delete"))) return;
    await run(async () => {
      await call("DELETE", `/api/team/roles/${role.id}`);
      setFlash({ kind: "ok", text: "Role deleted." });
      await reload();
    });
  };

  const create = async () => {
    const name = newName.trim();
    if (!name) return;
    await run(async () => {
      setAdding(true);
      try {
        const source = roles.find((r) => r.name === copyFrom);
        const permissions = copyFrom === "__none" ? [] : source ? source.permissions : ["inbox.view"];
        await call("POST", "/api/team/roles", { name, permissions });
        setFlash({ kind: "ok", text: `Role "${name}" added.` });
        setAddOpen(false);
        setNewName("");
        await reload();
      } finally {
        setAdding(false);
      }
    });
  };

  return (
    <section className="tm-roles" id="role-permissions" aria-labelledby="tm-roles-title">
      <div className="tm-roles-head">
        <h3 id="tm-roles-title"><LockIcon /> Role Permissions Table</h3>
        <span className="tm-info" title="Pick what each role can do. Changes apply to every member with that role and are checked on the server."><InfoIcon /></span>
        <button type="button" className="tm-grad tm-add-role" onClick={() => setAddOpen(true)}><PlusIcon /> Add new Role</button>
      </div>
      <div className="tm-matrix-wrap">
        <table className="tm-matrix">
          <thead>
            <tr className="tm-band-row">
              <th className="tm-role-col" rowSpan={2} scope="col">Role</th>
              {PERMISSION_GROUPS.map((g) => ({ ...g, columns: g.columns.filter((c) => c.status === "live") })).filter((g) => g.columns.length > 0).map((g) => (
                <th key={g.id} colSpan={g.columns.length} scope="colgroup" className={`tm-band tm-band-${g.id}${g.tone ? ` tone-${g.tone}` : ""}`}>{g.label}</th>
              ))}
            </tr>
            <tr className="tm-col-row">
              {PERMISSION_GROUPS.flatMap((g) => g.columns.filter((c) => c.status === "live").map((c) => (
                <th key={c.id} scope="col" className="tm-col-head">
                  <span className="tm-col-label">{c.label}</span>
                  <span className="tm-info" title={c.help} aria-label={c.help}><InfoIcon /></span>
                </th>
              )))}
            </tr>
          </thead>
          <tbody>
            {roles.map((role) => {
              const isOwner = role.name === "Owner";
              return (
                <tr key={role.id} className={isOwner ? "tm-role-row is-owner" : "tm-role-row"}>
                  <th scope="row" className="tm-role-cell">
                    <span className="tm-role-name">{role.name}</span>
                    <button
                      type="button"
                      className="tm-icon-btn tm-pencil"
                      aria-label={`Rename ${role.name}`}
                      title={isOwner ? "The Owner role is fixed." : `Rename ${role.name}`}
                      disabled={isOwner}
                      onClick={() => void rename(role)}
                    >
                      <PencilIcon />
                    </button>
                    <span className="tm-info" title={isOwner ? "The owner always has every permission." : `${role.builtin ? "Built-in" : "Custom"} role · ${role.permissions.length} of ${TEAM_PERMISSIONS.length} permissions`}><InfoIcon /></span>
                    {!role.builtin && (
                      <button type="button" className="tm-icon-btn tm-del" aria-label={`Delete ${role.name}`} title={`Delete ${role.name}`} onClick={() => void remove(role)}>
                        <TrashIcon />
                      </button>
                    )}
                  </th>
                  {PERMISSION_GROUPS.flatMap((g) => g.columns.filter((c) => c.status === "live")).map((c) => {
                    if (isOwner) {
                      return (
                        <td key={c.id} className="tm-check-cell">
                          <input type="checkbox" className="tm-check is-owner" checked disabled readOnly aria-label={`Owner: ${c.label} (fixed)`} title="The owner always has every permission." />
                        </td>
                      );
                    }
                    if (c.ownerOnly || !c.permission) {
                      return (
                        <td key={c.id} className="tm-check-cell">
                          <input type="checkbox" className="tm-check is-locked" checked={false} disabled readOnly aria-label={`${role.name}: ${c.label} (owner only)`} title="Only the owner can do this." />
                        </td>
                      );
                    }
                    const checked = role.permissions.includes(c.permission);
                    const notLive = c.status === "soon" || c.status === "future";
                    if (notLive) {
                      return (
                        <td key={c.id} className="tm-check-cell">
                          <input
                            type="checkbox"
                            className={`tm-check is-${c.status}`}
                            checked={checked}
                            disabled
                            readOnly
                            aria-label={`${role.name}: ${c.label} (${c.status === "soon" ? "coming soon" : "future"})`}
                            title={c.status === "soon" ? "Coming soon. Not enforced yet; it will switch on when this feature is available." : "Future. Kept for later work; not built yet."}
                          />
                        </td>
                      );
                    }
                    return (
                      <td key={c.id} className="tm-check-cell">
                        <input
                          type="checkbox"
                          className="tm-check"
                          checked={checked}
                          aria-label={`${role.name}: ${c.label}`}
                          title={c.help}
                          onChange={() => toggle(role, c)}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="tm-foot-note">Owner-only columns stay with you. A member only sees the accounts you assign, and every live action is checked on the server.</p>
      {addOpen && (
        <Modal
          title="Add new Role"
          size="sm"
          onClose={() => setAddOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setAddOpen(false)}>Cancel</button>
              <button type="submit" form="tm-add-role" className="tm-grad" disabled={adding || !newName.trim()}>Create Role</button>
            </>
          }
        >
          <form id="tm-add-role" className="tm-add-form" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <label className="tm-field">
              <span>Role name</span>
              <input autoFocus required maxLength={40} value={newName} placeholder="e.g. Night Chatter" onChange={(e) => setNewName(e.target.value)} />
            </label>
            <label className="tm-field">
              <span>Copy permissions from</span>
              <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                <option value="__none">Start with no permissions</option>
                {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
              </select>
            </label>
          </form>
        </Modal>
      )}
    </section>
  );
}

/** Who you are on this team and what that is for, so nobody has to guess what is theirs to do. */
function RoleBanner({ me }: { me: MeView }) {
  const role = me.role === "owner" ? "Owner" : me.team.role;
  return (
    <div className="tm-role-banner">
      <span className="tm-role-pill">{role}</span>
      <p>{rolePurpose(role)}</p>
    </div>
  );
}

function OwnerTeam({ me }: { me: MeView }) {
  const { call, run, setFlash } = useSession();
  const { confirm } = useDialogs();
  const [team, setTeam] = useState<TeamData | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  const [busyUser, setBusyUser] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      setTeam(await call<TeamData>("GET", "/api/team"));
    } catch {
      /* the session layer deals with a 401 */
    }
  }, [call]);
  useEffect(() => { void load(); }, [load]);
  const [section, setSection] = useState<TeamSection>(defaultSection(me.role === "owner" ? "Owner" : me.team.role));
  const [removing, setRemoving] = useState<{ m: Member; chats: number } | null>(null); // asked before a member with chats is removed (a hook: it stays above the early return)
  if (!team) return <Loading />;
  const sections = teamSections(me);

  const link = `${window.location.origin}/team?join=${team.invite}`;
  const copy = () => void navigator.clipboard.writeText(link).then(
    () => setFlash({ kind: "ok", text: "Link copied." }),
    () => setFlash({ kind: "err", text: "Could not copy it here. Select the link and copy it by hand." }),
  );
  const rotate = () => void run(async () => {
    if (!(await confirm("Make a new invite link? The old link stops working at once.", "New link"))) return;
    const next = await call<{ invite: string }>("POST", "/api/team/invite");
    setTeam((t) => (t ? { ...t, invite: next.invite } : t));
    setFlash({ kind: "ok", text: "New link made. The old one no longer works." });
  });

  const onPatch = async (userId: number, body: Record<string, unknown>, okText?: string) => {
    setBusyUser(userId);
    try {
      await run(async () => {
        try {
          await call("PATCH", `/api/team/members/${userId}`, body);
          if (okText) setFlash({ kind: "ok", text: okText });
        } finally {
          await load();
        }
      });
    } finally {
      setBusyUser(null);
    }
  };

  const onApprove = async (m: Member, accountIds: string[]) => {
    setBusyUser(m.user_id);
    try {
      await run(async () => {
        try {
          await call("PATCH", `/api/team/members/${m.user_id}`, { accountIds });
          setFlash({ kind: "ok", text: `Approved. ${whoOf(m)} can now work as ${m.role}.` });
        } finally {
          await load();
        }
      });
    } finally {
      setBusyUser(null);
    }
  };

  const doRemove = async (m: Member, reassignTo: number | null) => {
    setBusyUser(m.user_id);
    try {
      const r = await call<{ moved: number }>("DELETE", `/api/team/members/${m.user_id}`, { reassignTo });
      setFlash({ kind: "ok", text: r.moved ? `Moved to Removed. ${r.moved} chat${r.moved === 1 ? "" : "s"} ${reassignTo === null ? "back in the queue" : "reassigned"}.` : "Moved to Removed." });
      await load();
    } finally {
      setBusyUser(null);
    }
  };
  const onRemove = (m: Member) => {
    const who = whoOf(m);
    void run(async () => {
      const { chats } = m.status === "active" ? await call<{ chats: number }>("GET", `/api/team/members/${m.user_id}`) : { chats: 0 };
      if (chats > 0) return setRemoving({ m, chats }); // the dialog asks where the chats go
      if (!(await confirm(`Remove ${who} (${m.email})? They lose access to your accounts at once. You can restore them from Removed.`, "Remove"))) return;
      await doRemove(m, null);
    });
  };

  const onRestore = (m: Member) => {
    void run(async () => {
      setBusyUser(m.user_id);
      try {
        await call("POST", `/api/team/members/${m.user_id}/restore`);
        setFlash({ kind: "ok", text: `${whoOf(m)} restored.` });
        await load();
      } finally {
        setBusyUser(null);
      }
    });
  };

  const pendingCount = team.members.filter((m) => m.status === "pending").length;
  const activeCount = team.members.length - pendingCount;
  const counts: Record<Tab, number> = { all: activeCount + pendingCount + 1, pending: pendingCount, removed: team.removed.length };
  const needle = q.trim().toLowerCase();
  const matches = (name: string | null, email: string) => !needle || `${name ?? ""} ${email}`.toLowerCase().includes(needle);
  const ownerVisible = tab === "all" && matches(me.name, me.email);
  const visible = tab === "removed"
    ? team.removed.filter((m) => matches(m.name, m.email))
    : team.members.filter((m) => (tab === "all" || m.status === "pending") && matches(m.name, m.email));
  const knownTags = [...new Set([...team.members, ...team.removed].flatMap((m) => m.tags))].sort((a, b) => a.localeCompare(b));
  const showEmpty = visible.length === 0 && !(tab === "all" && ownerVisible);
  const tabs: { id: Tab; label: string }[] = [
    { id: "all", label: "All" },
    { id: "pending", label: "Pending" },
    { id: "removed", label: "Removed" },
  ];

  return (
    <>
      <div className="tm-head">
        <h2>Team &amp; Permissions</h2>
        <RoleBanner me={me} />
      </div>

      {sections.length > 1 && (
        <div className="tm-tabs tm-sections" role="tablist" aria-label="Team sections">
          {sections.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={section === x.id} className={section === x.id ? "on" : ""} onClick={() => setSection(x.id)}>{x.label}</button>
          ))}
        </div>
      )}

      {section === "people" && (
        <>
      {team.invite && (
      <section className="tm-invite" aria-labelledby="tm-invite-title">
        <div className="tm-invite-icon" aria-hidden="true"><UsersIcon /></div>
        <div className="tm-invite-copy">
          <h3 id="tm-invite-title">Invite your team!</h3>
          <p>Add team members to your workspace and work together on Fan Desk.</p>
        </div>
        <div className="tm-invite-side">
          <ol className="tm-steps">
            <li><span>1</span>Copy the link from the bottom</li>
            <li><span>2</span>Share it with your team</li>
            <li><span>3</span>Approve their request</li>
          </ol>
          <div className="tm-link-row">
            <input readOnly aria-label="Invite link" value={link} onFocus={(e) => e.target.select()} />
            <button type="button" className="tm-grad tm-copy" onClick={copy}><CopyIcon /> Copy Link</button>
            <button type="button" className="tm-text-btn" title="Replace the invite link" onClick={rotate}>New link</button>
          </div>
        </div>
      </section>
      )}

      <div className="tm-search">
        <SearchIcon />
        <input type="search" placeholder="Search members" aria-label="Search members" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="tm-tabs" role="tablist" aria-label="Team members">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
            {t.label} ({counts[t.id]})
          </button>
        ))}
      </div>

      <div className="tm-table-wrap">
        <table className="tm-table">
          <thead>
            <tr>
              <th scope="col" className="tm-th-name"><span className="tm-th-line tm-th-sort">Name <SortIcon /></span></th>
              <th scope="col" className="tm-th-role">
                <span className="tm-th-line">Role</span>
                {can(me, "team.roles_management") && <button type="button" className="tm-purple-link" onClick={() => setSection("roles")}>Configure Permissions</button>}
              </th>
              <th scope="col"><span className="tm-th-line">Creator accounts <span className="tm-th-ic"><FilterIcon /></span></span></th>
              <th scope="col"><span className="tm-th-line">Tags <span className="tm-th-ic"><SortIcon /></span> <span className="tm-info" title="Free labels to group your team"><InfoIcon /></span></span></th>
              <th scope="col" className="tm-th-num">Commission<br />(%)</th>
              <th scope="col" className="tm-th-num">Hourly rate<br />($)</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((m) => (
              <MemberRow
                key={`${m.user_id}-${m.status}-${m.role}-${m.permissions.join(",")}-${m.account_ids.join(",")}-${m.tags.join(",")}-${m.commission_pct}-${m.hourly_rate}-${tab}`}
                m={m}
                mode={tab === "removed" ? "removed" : m.status === "pending" ? "pending" : "active"}
                accounts={me.accounts}
                roles={team.roles}
                knownTags={knownTags}
                busy={busyUser === m.user_id}
                onPatch={onPatch}
                onRemove={onRemove}
                onRestore={onRestore}
                onApprove={onApprove}
              />
            ))}
            {ownerVisible && <OwnerRow me={me} accounts={me.accounts} />}
          </tbody>
        </table>
        {showEmpty && (
          <div className="tm-empty">
            <b>{needle ? "No members match your search." : tab === "removed" ? "No removed members." : "Nothing here yet."}</b>
            <span>{needle ? "Try a different name or email." : tab === "removed" ? "Removed members show up here and can be restored." : tab === "pending" ? "Share the invite link above. New requests show up here for your approval." : "Share the invite link above to add your team."}</span>
          </div>
        )}
      </div>

        </>
      )}

      {section === "work" && (
        <>
          <TeamNeedsYou groups={team.groups?.length ?? 0} />

          <div className="tm-work-cols tm-quiet">
            <div className="tm-work-col">
              <TeamAlerts chatters={team.members.filter((m) => m.status === "active" && m.permissions.includes("inbox.view") && !["Owner", "Supervisor", "Team Manager", "Account Manager"].includes(m.role)).map((m) => ({ id: m.user_id, label: whoOf(m) }))} />
              {can(me, "team.assign_creators") && <AssignmentOverview />}
            </div>
            <div className="tm-work-col">
              <TeamTimeOff members={team.members.filter((x) => x.status === "active").map((x) => ({ id: x.user_id, label: `${whoOf(x)} (${x.role})`, takesChats: x.permissions.includes("inbox.view") }))} />
              {can(me, "team.assign_creators") && (
                <GroupsPanel
                  groups={team.groups ?? []}
                  members={team.members.filter((m) => m.status === "active" && !["Owner", "Supervisor", "Team Manager", "Account Manager"].includes(m.role) && m.permissions.includes("inbox.view"))}
                  reload={load}
                />
              )}
            </div>
          </div>
        </>
      )}

      {section === "insights" && <TeamInsights />}

      {removing && (
        <MoveChatsDialog
          title={`Remove ${whoOf(removing.m)}`}
          intro={<>{whoOf(removing.m)} holds <b>{removing.chats}</b> chat{removing.chats === 1 ? "" : "s"}. They lose access to your accounts at once and leave every chatter group. Where should their chats go?</>}
          confirmLabel="Remove"
          footnote="Restoring them later does not give the chats back."
          candidates={team.members.filter((x) => x.status === "active" && x.user_id !== removing.m.user_id && x.permissions.includes("inbox.view")).map((x) => ({ id: x.user_id, label: `${whoOf(x)} (${x.role})` }))}
          onCancel={() => setRemoving(null)}
          onConfirm={(to) => { const m = removing.m; setRemoving(null); void run(() => doRemove(m, to)); }}
        />
      )}

      {section === "roles" && can(me, "team.roles_management") && (
        <RolePermissions
          roles={team.roles}
          setRoles={(roles) => setTeam((t) => (t ? { ...t, roles } : t))}
          reload={load}
        />
      )}

    </>
  );
}

function ChatterTeam({ me }: { me: MeView }) {
  const team: TeamAccess = me.team;
  const permissions = PERMISSION_GROUPS.flatMap((g) => g.columns).filter((c): c is PermissionColumn & { permission: TeamPermission } => !!c.permission && c.status === "live");
  return (
    <>
      <div className="tm-head">
        <h2>Team &amp; Permissions</h2>
        <RoleBanner me={me} />
      </div>
      <section className="tm-card tm-card-compact">
        <div className="tm-self-head">
          <div className="tm-who-text">
            <h3>Your team access</h3>
            <span className="tm-muted-text">{me.name || me.email} · {team.role}</span>
          </div>
          <span className="tm-role-pill">{team.role}</span>
        </div>
        <div className="tm-self-block">
          <span className="tm-label">Assigned accounts</span>
          <div className="tm-chips">
            {me.accounts.length ? me.accounts.map((a) => <span key={a.accountId} className="tm-chip">{accountName(a)}</span>) : <span className="tm-muted-text">No account assigned yet.</span>}
          </div>
        </div>
        <div className="tm-self-block">
          <span className="tm-label">Permissions</span>
          <div className="tm-chips">
            {permissions.filter((c) => team.permissions.includes(c.permission)).map((c) => (
              <span key={c.id} className="tm-chip">{c.label}</span>
            ))}
            {permissions.every((c) => !team.permissions.includes(c.permission)) && <span className="tm-muted-text">No permissions assigned.</span>}
          </div>
        </div>
        {me.accounts.length > 0 && <Link href="/inbox" className="tm-grad tm-inbox-link">Open Inbox <ArrowRightIcon /></Link>}
      </section>
      <TeamAlerts />
      <MyNumbers />
      <TeamTimeOff />
    </>
  );
}

function PendingTeam({ me }: { me: MeView }) {
  const { refreshMe, run } = useSession();
  return (
    <>
      <div className="tm-head">
        <h2>Team</h2>
        <p>You asked to join a team. The owner needs to approve your request.</p>
      </div>
      <section className="tm-card">
        <div className="tm-self-head">
          <span className="tm-av tone-3" aria-hidden="true">{initials(me.name, me.email)}</span>
          <div className="tm-who-text">
            <b className="tm-name">{me.name || me.email}</b>
            <span className="tm-email">{me.email}</span>
          </div>
          <span className="tm-pending-badge">Waiting for approval</span>
        </div>
        <p className="tm-muted-text">The owner has your request. When they approve it, pick your role and permissions and choose the accounts you can work on, those accounts appear in your Inbox.</p>
        <div><button type="button" className="tm-outline-btn" onClick={() => void run(async () => { await refreshMe(); })}>Check again</button></div>
      </section>
    </>
  );
}

function JoinTeam() {
  const { call, run, setMe } = useSession();
  const [code, setCode] = useState((useSearchParams().get("join") ?? "").trim());
  const [busy, setBusy] = useState(false);
  return (
    <>
      <div className="tm-head">
        <h2>Team</h2>
        <p>Join a team to work on its accounts, or connect your own OFMAPI key from the Connection tab.</p>
      </div>
      <section className="tm-invite">
        <div className="tm-invite-icon" aria-hidden="true"><UserIcon /></div>
        <div className="tm-invite-copy">
          <h3>Join a team</h3>
          <p>Paste the invite link (or code) the owner sent you. Once they approve you, their accounts appear in your Inbox.</p>
        </div>
        <div className="tm-invite-side">
          <form
            className="tm-join-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!code.trim()) return;
              void run(async () => {
                setBusy(true);
                try {
                  setMe((await call<{ me: MeView }>("POST", "/api/team/join", { token: code.trim().split("join=").pop() ?? "" })).me);
                } finally {
                  setBusy(false);
                }
              });
            }}
          >
            <input aria-label="Invite link or code" placeholder="Paste invite link or code" required value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="tm-grad" type="submit" disabled={busy || !code.trim()}>Join team</button>
          </form>
        </div>
      </section>
    </>
  );
}

export function TeamPanel() {
  const { me } = useSession();
  if (!me) return null;
  if (me.pendingTeam) return <PendingTeam me={me} />;
  if (me.role === "owner") return me.connection ? <OwnerTeam me={me} /> : <JoinTeam />;
  const canManageTeam = (["team.add_remove_creators", "team.approve_remove_members", "team.assign_creators", "team.roles_management", "team.edit_member_settings"] as const).some((p) => can(me, p));
  if (canManageTeam) return <OwnerTeam me={me} />;
  return <ChatterTeam me={me} />;
}
