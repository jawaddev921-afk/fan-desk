import { expect, test, type APIRequestContext } from "@playwright/test";
import {
  A1,
  A2,
  CHAT_FAN,
  INBOX_PERMS,
  MEMBER,
  OWNER,
  apiLogin,
  expectDenied,
  expectOk,
  login,
  memberId,
  resetMember,
  resetRoles,
  setPermissions,
  teamOf,
} from "../helpers.ts";

const BASE_SETTINGS = {
  name: "Sara",
  persona: "Friendly, warm, short messages.",
  menu: [{ item: "Photo set", price: 15, details: "20 photos" }],
  rules: [],
  humanSpendThreshold: 100,
  ai_enabled: false,
  send_mode: "draft",
};
const settingsBody = (over: Record<string, unknown> = {}) => ({ ...BASE_SETTINGS, ...over });
const scriptItem = (name: string) => ({ kind: "script", live: true, data: { name, trigger: "When a fan says hi", steps: ["Hello there"] } });
const flowItem = (title: string) => ({
  kind: "flow",
  live: true,
  data: {
    title,
    nodes: [{ id: "start", kind: "start", parent: null, branch: null, config: { trigger: "New Subscriber", amount: 0, tag: "" } }],
    exit: { superFan: false, spentOn: false, spent: 0 },
    goal: { on: false, amount: 0 },
    status: "draft",
    editedAt: Date.now(),
  },
});
const fanlistItem = (name: string) => ({ kind: "fanlist", live: true, data: { name, ofId: null, count: 0 } });

type Me = {
  role: string;
  pendingTeam: boolean;
  team: { role: string; permissions: string[] };
  accounts: { accountId: string; aiEnabled: boolean; sendMode: string; settings: { name: string } }[];
  connection: unknown;
};
type ItemList = { items: { id: number; live: boolean; data: { name?: string; title?: string } }[] };

let owner: APIRequestContext;
let memberApi: APIRequestContext;
let mid: number;

test.beforeAll(async () => {
  owner = await apiLogin(OWNER);
  memberApi = await apiLogin(MEMBER);
  mid = await memberId(owner, MEMBER.email);
});

test.afterAll(async () => {
  await owner.dispose();
  await memberApi.dispose();
});

async function ownerCall(method: string, path: string, data?: unknown): Promise<void> {
  const res = await owner.fetch(path, { method, data });
  const text = await res.text();
  expect(res.ok(), `${method} ${path}: ${res.status()} ${text}`).toBe(true);
}

/** Put the member back to baseline and the seeded A1 account/fan back to its starting state. */
async function resetAll(): Promise<void> {
  await resetRoles(owner);
  await resetMember(owner, mid);
  await ownerCall("PUT", `/api/accounts/${A1}`, settingsBody());
  await ownerCall("PUT", `/api/accounts/${A1}/creator/flags`, { enabled: true, bump: false, handleChats: false });
  await ownerCall("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: {}, bump: {} });
  await ownerCall("PUT", `/api/accounts/${A1}/creator/advanced`, {});
  await ownerCall("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/release`, {});
  await ownerCall("PATCH", `/api/accounts/${A1}/fans/${CHAT_FAN}`, { nickname: "", remindMinutes: null });
}

/** A member call that must be refused by `requirePermission`: 403 "You do not have permission for that." */
async function denyPerm(method: string, path: string, data?: unknown): Promise<void> {
  const res = await memberApi.fetch(path, { method, data });
  await expectDenied(res, `${method} ${path}`);
}

/** A member call on an account endpoint whose required permission is missing: account visibility hides it as 404 "Not found". */
async function denyAccount(method: string, path: string, data?: unknown): Promise<void> {
  const res = await memberApi.fetch(path, { method, data });
  expect(res.status(), `${method} ${path}`).toBe(404);
  expect((await res.json()).error, `${method} ${path}`).toBe("Not found");
}

async function ok(method: string, path: string, data?: unknown): Promise<Record<string, unknown>> {
  return expectOk(await memberApi.fetch(path, { method, data }), `${method} ${path}`);
}

async function listItems(kind: string): Promise<ItemList["items"]> {
  const body = await ok("GET", `/api/accounts/${A1}/creator/items?kind=${kind}`);
  return (body as unknown as ItemList).items;
}

async function itemNamed(kind: string, name: string): Promise<number> {
  const items = await listItems(kind);
  const found = items.find((x) => x.data.name === name || x.data.title === name);
  if (!found) throw new Error(`no ${kind} item named ${name}`);
  return found.id;
}

test.beforeEach(async () => {
  await resetAll();
});

test.describe("member UI matches permissions", () => {
  test("baseline member sees only the Inbox tab, a reply composer without Jazz/library tools, and a read-only Team page", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await login(page, MEMBER);

    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link")).toHaveCount(1);
    await expect(nav.getByRole("link", { name: /^Inbox/ })).toBeVisible();

    // The member's first assigned account (Sara) is imported and its chat is listed.
    const fanLink = page.locator(`.inbox aside a[href="/inbox/${CHAT_FAN}"]`);
    await expect(fanLink).toBeVisible();
    await fanLink.click();
    await expect(page).toHaveURL(new RegExp(`/inbox/${CHAT_FAN}$`));

    // reply/view come from the normalised inbox permissions; jazz.use and library.use were not granted.
    await expect(page.getByLabel("Reply", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Write with Jazz/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Message Library/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Set chat reminder" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Jazz settings" })).toHaveCount(0);

    // The read-only team view lists the member's own role, first assigned account and live permissions.
    await page.goto("/team");
    await expect(page.getByRole("heading", { name: "Team & Permissions", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your team access" })).toBeVisible();
    await expect(page.locator(".tm-role-pill")).toHaveText("Chatter");
    await expect(page.locator(".tm-self-block", { hasText: "Assigned accounts" }).locator(".tm-chip")).toHaveText(["Sara"]);
    await expect(page.locator(".tm-self-block", { hasText: "Permissions" }).locator(".tm-chip")).toHaveText(["OnlyFans Inbox"]);
    await expect(page.locator("table.tm-matrix")).toHaveCount(0);
    await expect(page.locator("table.tm-table")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Invite your team!" })).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });

  test("granted workspace, content and library permissions show only their tabs, Communications pills and pages", async ({ page }) => {
    await login(page, MEMBER);
    const nav = page.getByRole("navigation", { name: "Main" });

    await setPermissions(owner, mid, ["inbox.view", "workspace.fan_lists"]);
    await page.reload();
    await expect(nav.getByRole("link")).toHaveText([/Inbox/, /Communications/]);
    await nav.getByRole("link", { name: /Communications/ }).click();
    await expect(page).toHaveURL(/\/communications\/fan-lists$/);
    await expect(page.getByRole("heading", { name: "Fan Lists", exact: true })).toBeVisible();
    const commNav = page.getByRole("navigation", { name: "Communications" });
    await expect(commNav.getByRole("link")).toHaveText([/Fan Lists/]);

    await setPermissions(owner, mid, ["inbox.view", "workspace.fan_lists", "workspace.automations"]);
    await page.reload();
    // The allowed Communications page is not redirected back to /inbox.
    await expect(page).toHaveURL(/\/communications\/fan-lists$/);
    await expect(commNav.getByRole("link")).toHaveText([/Fan Lists/, /Flows/]);

    await setPermissions(owner, mid, ["inbox.view", "workspace.fan_lists", "workspace.automations", "izzy.setup_content"]);
    await page.reload();
    await expect(nav.getByRole("link")).toHaveText([/Inbox/, /Creator/, /Communications/]);
    await expect(commNav.getByRole("link")).toHaveText([/Fan Lists/, /Flows/, /Jazz Scripts/]);
    await nav.getByRole("link", { name: /Creator/ }).click();
    await expect(page).toHaveURL(/\/creator$/);
    await expect(page.getByRole("heading", { name: "Setup for Sara" })).toBeVisible();

    await setPermissions(owner, mid, ["inbox.view", "workspace.fan_lists", "workspace.automations", "izzy.setup_content", "library.use", "workspace.super_mass"]);
    await page.reload();
    await nav.getByRole("link", { name: /Communications/ }).click();
    await expect(page).toHaveURL(/\/communications\/fan-lists$/);
    await expect(commNav.getByRole("link")).toHaveText([/Fan Lists/, /Flows/, /Jazz Scripts/, /Message Library/, /Expired Fans/, /Super Mass/]);
    await commNav.getByRole("link", { name: /Super Mass/ }).click();
    await expect(page).toHaveURL(/\/communications\/super-mass$/);
    await expect(page.getByRole("heading", { name: "Super Mass", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "New Super Mass" })).toBeEnabled();
  });

  test("granted Jazz, team and connection permissions gate tabs, composer tools and the connection page", async ({ page }) => {
    await setPermissions(owner, mid, ["inbox.view", "jazz.use"]);
    await login(page, MEMBER);
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link")).toHaveText([/Inbox/, /Jazz/]);

    await page.goto(`/inbox/${CHAT_FAN}`);
    await expect(page.getByRole("button", { name: /Write with Jazz/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Message Library/ })).toHaveCount(0);

    await nav.getByRole("link", { name: /Jazz/ }).click();
    await expect(page).toHaveURL(/\/assistant$/);
    await expect(page.locator(".assistant-page > .row h2")).toHaveText("Jazz");
    await expect(page.locator("section.engine")).toHaveCount(0);
    await expect(page.locator(".import-card")).toHaveCount(0);

    // izzy.chat_monitoring opens usage and the Creator tab (creator read is allowed for monitoring).
    await setPermissions(owner, mid, ["inbox.view", "jazz.use", "izzy.chat_monitoring"]);
    await page.reload();
    await expect(nav.getByRole("link")).toHaveText([/Inbox/, /Creator/, /Jazz/]);
    await expect(page.getByRole("heading", { name: "AI usage, last 30 days" })).toBeVisible();

    // Losing jazz/monitoring tabs redirects away from /assistant to the allowed Inbox.
    await setPermissions(owner, mid, ["inbox.view", "team.approve_remove_members"]);
    await page.reload();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(nav.getByRole("link")).toHaveText([/Inbox/, /Team/]);
    await nav.getByRole("link", { name: "Team" }).click();
    await expect(page.getByRole("heading", { name: "Your team access" })).toBeVisible();
    await expect(page.locator("table.tm-matrix")).toHaveCount(0);

    // team.add_remove_creators reveals Connection; a member sees the owner-managed card, never a key form or danger actions.
    await setPermissions(owner, mid, ["inbox.view", "team.add_remove_creators"]);
    await page.reload();
    await expect(nav.getByRole("link")).toHaveText([/Inbox/, /Team/, /Connection/]);
    await nav.getByRole("link", { name: "Connection" }).click();
    await expect(page).toHaveURL(/\/connection$/);
    await expect(page.getByRole("heading", { name: "OFMAPI connection", exact: true })).toBeVisible();
    await expect(page.getByText(/cannot add their own OFMAPI key/)).toBeVisible();
    await expect(page.locator("#apiKey")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Replace key" })).toHaveCount(0);
    await expect(page.locator(".import-card")).toHaveCount(0);
  });

  test("soon and future permissions are stored but unlock no endpoint or tab", async ({ page }) => {
    const keys = ["workspace.settings_billing", "ofm.posts", "statements.streaming"];
    await setPermissions(owner, mid, ["inbox.view", ...keys]);
    const member = (await teamOf(owner)).members.find((m) => m.user_id === mid)!;
    for (const k of keys) expect(member.permissions).toContain(k);
    const me = (await ok("GET", "/api/me")) as unknown as Me;
    for (const k of keys) expect(me.team.permissions).toContain(k);

    await denyAccount("GET", `/api/accounts/${A1}/creator`);
    await denyAccount("GET", `/api/accounts/${A1}/usage`);
    await denyAccount("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/write`, {});
    await denyAccount("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Billing Hack" }));
    await denyAccount("POST", `/api/accounts/${A1}/creator/items`, scriptItem("Denied"));
    await denyPerm("GET", "/api/library");
    await denyPerm("GET", "/api/team");

    // No new top-bar tab either.
    await login(page, MEMBER);
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link")).toHaveCount(1);
    await expect(nav.getByRole("link", { name: /^Inbox/ })).toBeVisible();
  });
});

test.describe("permission enforcement on the API", () => {
  test("baseline inbox permissions allow reading, taking over and noting a chat, while every other live area is denied", async () => {
    const me = (await ok("GET", "/api/me")) as unknown as Me;
    expect(me.role).toBe("chatter");
    expect(me.team.permissions).toEqual(INBOX_PERMS);
    expect(me.accounts.map((a) => a.accountId)).toEqual([A1]);

    // Allowed on the assigned first account.
    const fans = (await ok("GET", `/api/accounts/${A1}/fans`)) as unknown as { fan_id: string }[];
    expect(fans.some((f) => f.fan_id === CHAT_FAN)).toBe(true);
    const detail = (await ok("GET", `/api/accounts/${A1}/fans/${CHAT_FAN}`)) as unknown as { fan: { fan_id: string } };
    expect(detail.fan.fan_id).toBe(CHAT_FAN);
    await ok("PATCH", `/api/accounts/${A1}/fans/${CHAT_FAN}`, { nickname: "Buddy" });
    await ok("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/reply`, { text: "Hello from Mia", media: [], price: 0 });
    const taken = await ok("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/takeover`, {});
    expect(taken.ok).toBe(true);
    await ok("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/facts`, { kind: "note", text: "Prefers short chats" });

    // A member cannot add their own OFMAPI key; the active team membership is refused with a clear 400.
    const saveKey = await memberApi.fetch("/api/connection", { method: "PUT", data: { apiKey: "ofmapi_test_key_0123456789" } });
    expect(saveKey.status()).toBe(400);
    expect((await saveKey.json()).error).toMatch(/cannot add a key/);

    // Second assigned account is hidden without workspace.multi_account_inbox.
    const second = await memberApi.fetch(`/api/accounts/${A2}/fans`);
    expect(second.status()).toBe(404);
    expect((await second.json()).error).toBe("Not found");

    // Account-scoped endpoints hide the account as 404 when the member lacks their permission.
    const deniedAccount: [string, string, unknown?][] = [
      ["GET", `/api/accounts/${A1}/creator`],
      ["GET", `/api/accounts/${A1}/creator/items?kind=fanlist`],
      ["GET", `/api/accounts/${A1}/creator/items?kind=flow`],
      ["GET", `/api/accounts/${A1}/creator/items?kind=script`],
      ["GET", `/api/accounts/${A1}/creator/of-lists`],
      ["POST", `/api/accounts/${A1}/creator/fan-preview`, { rules: {} }],
      ["GET", `/api/accounts/${A1}/creator/followings`],
      ["GET", `/api/accounts/${A1}/usage`],
      ["GET", `/api/accounts/${A1}/library`],
      ["POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/write`, {}],
      ["POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/facts/quick`, {}],
      ["POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/facts/fill`, {}],
      ["POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/release`, {}],
      ["POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/regenerate`, {}],
      ["PUT", `/api/accounts/${A1}`, settingsBody()],
      ["PUT", `/api/accounts/${A1}/creator/flags`, { bump: true }],
      ["PUT", `/api/accounts/${A1}/creator/targeting`, { chats: { highSpender: { on: true, amount: 25 } } }],
      ["PUT", `/api/accounts/${A1}/creator/advanced`, {}],
      ["PUT", `/api/accounts/${A1}/creator`, { values: {} }],
      ["PUT", `/api/accounts/${A1}/creator/train`, { key: "x", response: "y" }],
      ["POST", `/api/accounts/${A1}/creator/copy`, { fromAccountId: A1, what: "bio" }],
      ["POST", `/api/accounts/${A1}/creator/preview`, { turns: [{ from: "fan", text: "hi" }] }],
      ["POST", `/api/accounts/${A1}/creator/request`, {}],
      ["POST", `/api/accounts/${A1}/creator/items`, scriptItem("Denied script")],
      ["POST", `/api/accounts/${A1}/creator/items`, fanlistItem("Denied list")],
      ["POST", `/api/accounts/${A1}/creator/items`, flowItem("Denied flow")],
      ["POST", `/api/accounts/${A1}/sync`, {}],
      ["POST", `/api/accounts/${A1}/import`, { action: "pause" }],
    ];
    for (const [method, path, body] of deniedAccount) await denyAccount(method, path, body);

    // Endpoints that check a named permission answer 403 "You do not have permission for that."
    const deniedPerm: [string, string, unknown?][] = [
      ["GET", "/api/library"],
      ["GET", "/api/team"],
      ["PATCH", `/api/team/members/${mid}`, { displayName: "No" }],
      ["DELETE", `/api/team/members/${mid}`],
      ["POST", `/api/team/invite`, {}],
      ["POST", "/api/team/roles", { name: "No Role", permissions: ["inbox.view"] }],
      ["POST", "/api/connection/accounts/refresh", {}],
      ["POST", "/api/connection/webhook", {}],
      ["DELETE", "/api/connection"],
    ];
    for (const [method, path, body] of deniedPerm) await denyPerm(method, path, body);
  });

  test("account scope follows workspace.multi_account_inbox and workspace.all_creators", async () => {
    const ids = async () => ((await ok("GET", "/api/me")) as unknown as Me).accounts.map((a) => a.accountId);

    // Baseline: assigned both accounts, but without multi-account inbox only the first is usable.
    expect(await ids()).toEqual([A1]);
    expect((await memberApi.fetch(`/api/accounts/${A2}/fans`)).status()).toBe(404);

    await setPermissions(owner, mid, ["inbox.view", "workspace.multi_account_inbox"]);
    expect(await ids()).toEqual([A1, A2]);
    await ok("GET", `/api/accounts/${A2}/fans`);
    expect(((await ok("GET", `/api/accounts/${A2}/fans/${CHAT_FAN}`)) as unknown as { fan: { fan_id: string } }).fan.fan_id).toBe(CHAT_FAN);

    // all_creators still needs multi_account_inbox to go past the first workspace account.
    await setPermissions(owner, mid, ["inbox.view", "workspace.all_creators"]);
    expect(await ids()).toEqual([A1]);
    expect((await memberApi.fetch(`/api/accounts/${A2}/fans`)).status()).toBe(404);

    // all_creators + multi_account_inbox exposes every owner account even when only A1 is assigned.
    await resetMember(owner, mid, { permissions: ["inbox.view", "workspace.all_creators", "workspace.multi_account_inbox"], accountIds: [A1] });
    expect(await ids()).toEqual([A1, A2]);
    await ok("GET", `/api/accounts/${A2}/fans`);
  });

  test("content, workspace, Jazz and library permissions unlock their own endpoints, while eventually allowed calls stay denied without them", async () => {
    // write is gated by jazz.use alone
    await setPermissions(owner, mid, ["inbox.view", "jazz.use"]);
    const written = (await ok("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/write`, {})) as unknown as { text: string };
    expect(typeof written.text).toBe("string");
    expect(written.text.length).toBeGreaterThan(0);
    await denyAccount("GET", `/api/accounts/${A1}/creator`);
    await denyPerm("GET", "/api/library");
    await denyAccount("POST", `/api/accounts/${A1}/creator/fan-preview`, { rules: {} });

    // library.use alone
    await setPermissions(owner, mid, ["inbox.view", "library.use"]);
    await ok("GET", "/api/library");
    await ok("GET", `/api/accounts/${A1}/library`);
    await denyAccount("GET", `/api/accounts/${A1}/creator`);
    await denyAccount("GET", `/api/accounts/${A1}/usage`);
    await denyAccount("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/write`, {});

    // workspace.fan_lists alone: lists endpoints work, other creator items and creator setup do not.
    await setPermissions(owner, mid, ["inbox.view", "workspace.fan_lists"]);
    await ok("GET", `/api/accounts/${A1}/creator/items?kind=fanlist`);
    await ok("GET", `/api/accounts/${A1}/creator/of-lists`);
    await ok("POST", `/api/accounts/${A1}/creator/fan-preview`, { rules: {} });
    await ok("POST", `/api/accounts/${A1}/creator/items`, fanlistItem("Test fan list"));
    const fanlistId = await itemNamed("fanlist", "Test fan list");
    await ok("DELETE", `/api/accounts/${A1}/creator/items/${fanlistId}`);
    await denyAccount("GET", `/api/accounts/${A1}/creator/items?kind=flow`);
    await denyAccount("POST", `/api/accounts/${A1}/creator/items`, flowItem("Denied flow"));
    await denyAccount("GET", `/api/accounts/${A1}/creator`);

    // workspace.automations alone: flows only.
    await setPermissions(owner, mid, ["inbox.view", "workspace.automations"]);
    await ok("GET", `/api/accounts/${A1}/creator/items?kind=flow`);
    await ok("POST", `/api/accounts/${A1}/creator/items`, flowItem("Test flow"));
    const flowId = await itemNamed("flow", "Test flow");
    await ok("DELETE", `/api/accounts/${A1}/creator/items/${flowId}`);
    await denyAccount("GET", `/api/accounts/${A1}/creator/items?kind=fanlist`);
    await denyAccount("GET", `/api/accounts/${A1}/creator/items?kind=script`);
    await denyAccount("GET", `/api/accounts/${A1}/creator`);

    // izzy.setup_content alone: creator setup/content, scripts, Try Jazz and fan preview; no Jazz write, library, usage or settings.
    await setPermissions(owner, mid, ["inbox.view", "izzy.setup_content"]);
    await ok("GET", `/api/accounts/${A1}/creator`);
    await ok("PUT", `/api/accounts/${A1}/creator`, { values: {} });
    await ok("POST", `/api/accounts/${A1}/creator/train`, { key: "x", response: "y" });
    await ok("GET", `/api/accounts/${A1}/creator/items?kind=script`);
    await ok("POST", `/api/accounts/${A1}/creator/fan-preview`, { rules: {} });
    await ok("POST", `/api/accounts/${A1}/creator/preview`, { turns: [{ from: "fan", text: "hi" }] });
    await ok("POST", `/api/accounts/${A1}/creator/items`, scriptItem("Test script"));
    const scriptId = await itemNamed("script", "Test script");
    await denyAccount("GET", `/api/accounts/${A1}/creator/items?kind=fanlist`);
    await denyAccount("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/write`, {});
    await denyPerm("GET", "/api/library");
    await denyAccount("GET", `/api/accounts/${A1}/usage`);
    await denyAccount("PUT", `/api/accounts/${A1}/creator/flags`, { bump: true });
    await denyAccount("PUT", `/api/accounts/${A1}/creator/advanced`, {});

    // Items are keyed by their stored kind: fan_lists/automations access cannot delete or update a script item.
    await setPermissions(owner, mid, ["inbox.view", "workspace.fan_lists"]);
    await denyPerm("DELETE", `/api/accounts/${A1}/creator/items/${scriptId}`);
    await denyPerm("PUT", `/api/accounts/${A1}/creator/items/${scriptId}`, scriptItem("Test script"));
    await setPermissions(owner, mid, ["inbox.view", "workspace.automations"]);
    await denyPerm("DELETE", `/api/accounts/${A1}/creator/items/${scriptId}`);
    await setPermissions(owner, mid, ["inbox.view", "izzy.setup_content"]);
    await ok("PUT", `/api/accounts/${A1}/creator/items/${scriptId}`, scriptItem("Test script"));
    await ok("DELETE", `/api/accounts/${A1}/creator/items/${scriptId}`);

    // izzy.chat_monitoring alone: usage + creator read only.
    await setPermissions(owner, mid, ["inbox.view", "izzy.chat_monitoring"]);
    await ok("GET", `/api/accounts/${A1}/usage`);
    await ok("GET", `/api/accounts/${A1}/creator`);
    await denyPerm("GET", "/api/library");
    await denyAccount("GET", `/api/accounts/${A1}/creator/items?kind=script`);
    await denyAccount("PUT", `/api/accounts/${A1}/creator/advanced`, {});
  });

  test("izzy.setup_settings, izzy.turn_off, time-waster targeting and handing back escalated chats have separate gates", async () => {
    // setup_settings: change settings, turn AI on, change mode, bump switch, advanced; cannot turn AI/flag off.
    await setPermissions(owner, mid, ["inbox.view", "izzy.setup_settings"]);
    const renamed = (await ok("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Sara Updated" }))) as unknown as { me: Me };
    expect(renamed.me.accounts.find((a) => a.accountId === A1)?.settings.name).toBe("Sara Updated");
    const on = (await ok("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Sara Updated", ai_enabled: true }))) as unknown as { me: Me };
    expect(on.me.accounts.find((a) => a.accountId === A1)?.aiEnabled).toBe(true);
    // auto-send is a permission of its own, on top of the settings
    await denyPerm("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Sara Updated", ai_enabled: true, send_mode: "auto" }));
    await denyPerm("PUT", `/api/accounts/${A1}/creator/flags`, { bumpMode: "auto" });
    await setPermissions(owner, mid, ["inbox.view", "izzy.setup_settings", "izzy.enable_auto"]);
    const auto = (await ok("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Sara Updated", ai_enabled: true, send_mode: "auto" }))) as unknown as { me: Me };
    expect(auto.me.accounts.find((a) => a.accountId === A1)?.sendMode).toBe("auto");
    await denyPerm("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Sara Updated", ai_enabled: false, send_mode: "auto" }));
    await ok("PUT", `/api/accounts/${A1}/creator/flags`, { bump: true });
    await denyPerm("PUT", `/api/accounts/${A1}/creator/flags`, { enabled: false });
    await denyPerm("PUT", `/api/accounts/${A1}/creator/flags`, { handleChats: false });
    await ok("PUT", `/api/accounts/${A1}/creator/flags`, { bump: false });
    await ok("PUT", `/api/accounts/${A1}/creator/advanced`, {});
    // Targeting a non-time-waster rule needs setup_settings.
    await ok("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: { highSpender: { on: true, amount: 25 } } });
    await denyPerm("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: { timeWasters: { on: true } } });
    await ownerCall("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: {}, bump: {} });

    // turn_off: turning AI/flags off and handleChats false; cannot rename, change mode or bump, advanced or AI setup.
    await setPermissions(owner, mid, ["inbox.view", "izzy.turn_off"]);
    await denyPerm("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Hack", ai_enabled: true, send_mode: "auto" }));
    const off = (await ok("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Sara Updated", ai_enabled: false, send_mode: "auto" }))) as unknown as { me: Me };
    expect(off.me.accounts.find((a) => a.accountId === A1)?.aiEnabled).toBe(false);
    await denyPerm("PUT", `/api/accounts/${A1}`, settingsBody({ name: "Sara Updated", ai_enabled: false, send_mode: "draft" }));
    await ok("PUT", `/api/accounts/${A1}/creator/flags`, { enabled: false });
    await denyPerm("PUT", `/api/accounts/${A1}/creator/flags`, { enabled: true });
    await denyPerm("PUT", `/api/accounts/${A1}/creator/flags`, { handleChats: true });
    await ok("PUT", `/api/accounts/${A1}/creator/flags`, { handleChats: false });
    await denyAccount("PUT", `/api/accounts/${A1}/creator/advanced`, {});
    await denyAccount("PUT", `/api/accounts/${A1}/creator`, { values: {} });
    await denyAccount("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: {} });
    // Reading the Creator screen stays allowed for turn_off (the Creator tab opens); write actions are denied above.
    await ok("GET", `/api/accounts/${A1}/creator`);

    // Time waster targeting and turning escalated chats back to Jazz have their own permissions.
    await ownerCall("PUT", `/api/accounts/${A1}/creator/flags`, { enabled: true, bump: false, handleChats: false });
    await ownerCall("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: {}, bump: {} });
    await setPermissions(owner, mid, ["inbox.view", "izzy.turn_on_time_wasters"]);
    await ok("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: { timeWasters: { on: true } } });
    await denyPerm("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: { newFans: { on: true, days: 5 } } });
    await denyAccount("PUT", `/api/accounts/${A1}/creator/flags`, { bump: true });
    await denyAccount("PUT", `/api/accounts/${A1}/creator/advanced`, {});
    await ownerCall("PUT", `/api/accounts/${A1}/creator/targeting`, { chats: {}, bump: {} });

    await ownerCall("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/takeover`, {});
    await setPermissions(owner, mid, ["inbox.view"]);
    await denyAccount("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/release`, {});
    await setPermissions(owner, mid, ["inbox.view", "izzy.turn_on_escalated"]);
    await ok("POST", `/api/accounts/${A1}/fans/${CHAT_FAN}/release`, {});
  });
});
