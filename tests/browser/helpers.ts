import { expect, request, type APIRequestContext, type APIResponse, type Page } from "@playwright/test";

export const OWNER = { name: "Olivia Owner", email: "owner@fan-desk.test", password: "owner-password-123" };
export const MEMBER = { name: "Mia Member", email: "member@fan-desk.test", password: "member-password-123" };
export const OTHER_MEMBER = { name: "Owen Other", email: "other@fan-desk.test", password: "other-password-123" };
export const A1 = "acct_aaaaaaaaaaaaaaaaaaaaaa"; // Sara
export const A2 = "acct_bbbbbbbbbbbbbbbbbbbb"; // Lexi
export const CHAT_FAN = "1000"; // Fan 1000, newest fake conversation
const DENIED = "You do not have permission for that.";
export const BASELINE_PERMS = ["inbox.view"];
/** Applying `inbox.view` stores all four inbox permissions (see normalizePermissions). */
export const INBOX_PERMS = ["inbox.view", "inbox.reply", "inbox.notes", "outbox.approve"];

/** Log in through the real login form and wait for the dashboard. */
export async function login(page: Page, who: { email: string; password: string }): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password", { exact: true }).fill(who.password);
  await page.locator('#authForm button[type="submit"]').click();
  await page.waitForURL("**/inbox");
}

/** A logged-in API client (Playwright sends the CSRF header and keeps the session cookie). */
export async function apiLogin(who: { email: string; password: string }): Promise<APIRequestContext> {
  const ctx = await request.newContext({
    baseURL: "http://localhost:" + (process.env.PW_PORT ?? 3310),
    extraHTTPHeaders: { "X-Requested-With": "fan-desk" },
  });
  const res = await ctx.post("/api/auth/login", { data: { email: who.email, password: who.password } });
  expect(res.status(), `login ${who.email}: ${await res.text()}`).toBe(200);
  return ctx;
}

export type TeamMemberInfo = {
  user_id: number;
  email: string;
  name: string;
  display_name: string | null;
  status: string;
  role: string;
  permissions: string[];
  account_ids: string[];
  tags: string[];
  commission_pct: number;
  hourly_rate: number;
};

export async function teamOf(owner: APIRequestContext): Promise<{ invite: string | null; members: TeamMemberInfo[]; removed: TeamMemberInfo[]; roles: { id: number; name: string; permissions: string[]; builtin: boolean }[] }> {
  const res = await owner.get("/api/team");
  expect(res.status(), await res.text()).toBe(200);
  return res.json();
}

export async function memberId(owner: APIRequestContext, email = MEMBER.email): Promise<number> {
  const team = await teamOf(owner);
  const found = [...team.members, ...team.removed].find((m) => m.email === email);
  if (!found) throw new Error(`no team member ${email}`);
  return found.user_id;
}

/** PATCH a team member as the owner (or whoever `owner` is). */
export async function patchMember(owner: APIRequestContext, id: number, data: Record<string, unknown>): Promise<void> {
  const res = await owner.patch(`/api/team/members/${id}`, { data });
  expect(res.status(), `patch member ${id}: ${await res.text()}`).toBe(200);
}

/** Replace a member's permissions as the owner (the server normalises inbox keys). */
export async function setPermissions(owner: APIRequestContext, id: number, permissions: string[]): Promise<void> {
  const res = await owner.patch(`/api/team/members/${id}`, { data: { permissions } });
  expect(res.status(), `set permissions: ${await res.text()}`).toBe(200);
}

/** Delete every custom role (built-ins stay) as the owner. */
export async function resetRoles(owner: APIRequestContext): Promise<void> {
  const team = await teamOf(owner);
  for (const r of team.roles.filter((x) => !x.builtin)) {
    const res = await owner.delete(`/api/team/roles/${r.id}`);
    expect(res.status(), `delete role ${r.name}: ${await res.text()}`).toBe(200);
  }
}

/** Restore a member to the baseline: role Chatter, inbox access, both accounts, empty profile. Re-approves/restores if needed. */
export async function resetMember(owner: APIRequestContext, id: number, extra: Record<string, unknown> = {}): Promise<void> {
  const team = await teamOf(owner);
  if (!team.members.some((m) => m.user_id === id) && team.removed.some((m) => m.user_id === id)) {
    const res = await owner.post(`/api/team/members/${id}/restore`);
    expect(res.status(), `restore member ${id}: ${await res.text()}`).toBe(200);
  }
  await patchMember(owner, id, {
    role: "Chatter",
    permissions: BASELINE_PERMS,
    accountIds: [A1, A2],
    displayName: null,
    tags: [],
    commissionPct: 0,
    hourlyRate: 0,
    ...extra,
  });
}

/** Expect 403 "You do not have permission for that." from an API call. */
export async function expectDenied(res: APIResponse, what: string): Promise<void> {
  expect(res.status(), what).toBe(403);
  expect((await res.json()).error, what).toBe(DENIED);
}

/** Expect a 2xx JSON answer from an API call. */
export async function expectOk(res: APIResponse, what: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  expect(res.ok(), `${what}: ${res.status()} ${text}`).toBe(true);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}
