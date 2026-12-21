import { expect, test, type APIRequestContext } from "@playwright/test";
import {
  A1,
  A2,
  BASELINE_PERMS,
  MEMBER,
  OTHER_MEMBER,
  OWNER,
  apiLogin,
  expectDenied,
  expectOk,
  memberId,
  patchMember,
  resetMember,
  resetRoles,
  setPermissions,
  teamOf,
} from "../helpers.ts";

let owner: APIRequestContext;
let memberApi: APIRequestContext;
let otherApi: APIRequestContext;
let member: number;
let other: number;

test.beforeAll(async () => {
  owner = await apiLogin(OWNER);
  memberApi = await apiLogin(MEMBER);
  otherApi = await apiLogin(OTHER_MEMBER);
  member = await memberId(owner, MEMBER.email);
  other = await memberId(owner, OTHER_MEMBER.email);
});

test.afterAll(async () => {
  await owner.dispose();
  await memberApi.dispose();
  await otherApi.dispose();
});

async function ok(api: APIRequestContext, method: string, path: string, data?: unknown): Promise<Record<string, unknown>> {
  return expectOk(await api.fetch(path, { method, data }), `${method} ${path}`);
}

async function denied(api: APIRequestContext, method: string, path: string, data?: unknown): Promise<void> {
  await expectDenied(await api.fetch(path, { method, data }), `${method} ${path}`);
}

async function resetBoth(): Promise<void> {
  await resetRoles(owner);
  await resetMember(owner, member);
  await resetMember(owner, other);
}

test.beforeEach(async () => {
  await resetBoth();
});

test.describe("team permission escalation guards", () => {
  test("members cannot use team management APIs without a team permission, and cannot edit or remove themselves", async () => {
    // Baseline member has only inbox perms.
    await denied(memberApi, "GET", "/api/team");
    await denied(memberApi, "POST", "/api/team/invite");
    await denied(memberApi, "POST", "/api/team/roles", { name: "Nope", permissions: ["inbox.view"] });
    await denied(memberApi, "PATCH", `/api/team/members/${member}`, { displayName: "Me" });
    await denied(memberApi, "DELETE", `/api/team/members/${member}`);
    await denied(memberApi, "POST", `/api/team/members/${member}/restore`);

    // Even with a real team permission, a member may not act on themselves.
    await setPermissions(owner, member, ["inbox.view", "team.approve_remove_members", "team.edit_member_settings"]);
    await denied(memberApi, "PATCH", `/api/team/members/${member}`, { displayName: "Me" });
    await denied(memberApi, "DELETE", `/api/team/members/${member}`);
    await denied(memberApi, "POST", `/api/team/members/${member}/restore`);
  });

  test("team.edit_member_settings can edit a lower-permission member but cannot escalate permissions or accounts", async () => {
    await setPermissions(owner, member, ["inbox.view", "team.edit_member_settings"]);
    await ok(memberApi, "GET", "/api/team"); // any team.* grants read

    // Can edit profile/permissions only within actor scope.
    await ok(memberApi, "PATCH", `/api/team/members/${other}`, {
      displayName: "Owen Edited",
      tags: ["night"],
      commissionPct: 10,
      hourlyRate: 5,
      permissions: ["inbox.view"],
    });
    const team = await teamOf(owner);
    const edited = team.members.find((m) => m.user_id === other)!;
    expect(edited.display_name).toBe("Owen Edited");
    expect(edited.tags).toEqual(["night"]);

    // Cannot grant permissions the actor does not have.
    await denied(memberApi, "PATCH", `/api/team/members/${other}`, { permissions: ["inbox.view", "jazz.use"] });
    await denied(memberApi, "PATCH", `/api/team/members/${other}`, { permissions: ["inbox.view", "team.roles_management"] });

    // Cannot assign/reassign accounts without team.assign_creators.
    await denied(memberApi, "PATCH", `/api/team/members/${other}`, { accountIds: [A1] });

    // Role "Owner" is never assignable to a member.
    await denied(memberApi, "PATCH", `/api/team/members/${other}`, { role: "Owner" });

    // Unknown account is rejected (owner check).
    await setPermissions(owner, member, ["inbox.view", "team.edit_member_settings", "team.assign_creators"]);
    const bad = await memberApi.fetch(`/api/team/members/${other}`, { method: "PATCH", data: { accountIds: ["acct_not_real_xxxxxxxxxxx"] } });
    expect(bad.status()).toBe(400);

    // Cannot touch a member whose stored permissions exceed the actor's.
    await setPermissions(owner, other, ["inbox.view", "jazz.use"]);
    await denied(memberApi, "PATCH", `/api/team/members/${other}`, { displayName: "Nope" });
  });

  test("team.approve_remove_members cannot remove/restore members above scope, but can remove and restore a baseline member", async () => {
    await setPermissions(owner, member, ["inbox.view", "team.approve_remove_members"]);

    // Target has a permission the actor lacks: cannot remove or restore.
    await setPermissions(owner, other, ["inbox.view", "jazz.use"]);
    await denied(memberApi, "DELETE", `/api/team/members/${other}`);
    await denied(memberApi, "POST", `/api/team/members/${other}/restore`);

    // Baseline target can be removed and restored (clean up state even if assertions fail later).
    await resetMember(owner, other);
    try {
      await ok(memberApi, "DELETE", `/api/team/members/${other}`);
      const afterRemove = await teamOf(owner);
      expect(afterRemove.removed.some((m) => m.user_id === other)).toBe(true);
      expect(afterRemove.members.some((m) => m.user_id === other)).toBe(false);
      await ok(memberApi, "POST", `/api/team/members/${other}/restore`);
      const afterRestore = await teamOf(owner);
      expect(afterRestore.members.some((m) => m.user_id === other && m.status === "active")).toBe(true);
    } finally {
      await resetMember(owner, other);
    }
  });

  test("team.roles_management enforces no-escalation and protects built-in roles", async () => {
    await setPermissions(owner, member, ["inbox.view", "team.roles_management"]);

    // Cannot create a role with permissions the actor does not have.
    await denied(memberApi, "POST", "/api/team/roles", { name: "Escalated", permissions: ["inbox.view", "jazz.use"] });

    // Cannot rename built-in Owner to something else or change its permissions.
    const roles = await teamOf(owner);
    const ownerRole = roles.roles.find((r) => r.name === "Owner")!;
    const chatterRole = roles.roles.find((r) => r.name === "Chatter")!;
    await denied(memberApi, "PATCH", `/api/team/roles/${ownerRole.id}`, { name: "Not Owner" });
    await denied(memberApi, "DELETE", `/api/team/roles/${ownerRole.id}`);

    // Cannot edit/delete a role whose current permissions exceed the actor's (Chatter built-in has broad perms).
    await denied(memberApi, "PATCH", `/api/team/roles/${chatterRole.id}`, { permissions: ["inbox.view"] });
    await denied(memberApi, "DELETE", `/api/team/roles/${chatterRole.id}`);

    // Can create, update and delete a role within scope.
    const created = await memberApi.fetch("/api/team/roles", { method: "POST", data: { name: "Inbox Only", permissions: ["inbox.view"] } });
    expect(created.status(), await created.text()).toBe(200);
    const createdBody = (await created.json()) as { role: { id: number; name: string; permissions: string[] } };
    expect(createdBody.role.name).toBe("Inbox Only");
    try {
      const dup = await memberApi.fetch("/api/team/roles", { method: "POST", data: { name: "Inbox Only", permissions: ["inbox.view"] } });
      expect(dup.status()).toBe(409);

      const renamed = await memberApi.fetch(`/api/team/roles/${createdBody.role.id}`, { method: "PATCH", data: { name: "Inbox Viewers" } });
      expect(renamed.status(), await renamed.text()).toBe(200);

      // Cannot escalate the role beyond actor perms.
      await denied(memberApi, "PATCH", `/api/team/roles/${createdBody.role.id}`, { permissions: ["inbox.view", "jazz.use"] });
    } finally {
      await owner.fetch(`/api/team/roles/${createdBody.role.id}`, { method: "DELETE" });
    }

    // "Owner" name is reserved.
    const ownerName = await memberApi.fetch("/api/team/roles", { method: "POST", data: { name: "Owner", permissions: ["inbox.view"] } });
    expect(ownerName.status()).toBe(400);
  });

  test("team.assign_creators can reassign accounts but cannot edit roles or permissions; owner remains allowed", async () => {
    await setPermissions(owner, member, ["inbox.view", "team.assign_creators"]);
    await ok(memberApi, "GET", "/api/team");
    await ok(memberApi, "PATCH", `/api/team/members/${other}`, { accountIds: [A1] });
    const team = await teamOf(owner);
    expect(team.members.find((m) => m.user_id === other)?.account_ids).toEqual([A1]);

    await denied(memberApi, "PATCH", `/api/team/members/${other}`, { role: "Chatter" });
    await denied(memberApi, "PATCH", `/api/team/members/${other}`, { permissions: ["inbox.view"] });
    await denied(memberApi, "PATCH", `/api/team/members/${other}`, { displayName: "Nope" });

    // team.add_remove_creators is a different capability: connection refresh is allowed, team role management is not.
    await setPermissions(owner, member, ["inbox.view", "team.add_remove_creators"]);
    await ok(memberApi, "POST", "/api/connection/accounts/refresh");
    await denied(memberApi, "POST", "/api/team/roles", { name: "Nope", permissions: ["inbox.view"] });

    // Owner can still do owner actions.
    await ok(owner, "GET", "/api/team");
    await ok(owner, "POST", "/api/team/invite");
  });
});
