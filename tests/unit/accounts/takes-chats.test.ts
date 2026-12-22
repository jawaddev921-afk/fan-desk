import assert from "node:assert/strict";
import { test } from "node:test";
import { takesChats } from "../../../src/features/accounts/types.ts";
import { day, money } from "../../../src/lib/client/format.ts";

const member = (role: string, over: { status?: string; permissions?: string[] } = {}) => ({ role, status: "active", permissions: ["inbox.view"], ...over });

test("chats go to chatters and custom roles that can open the inbox, never to a built-in manager", () => {
  for (const role of ["Chatter", "Night shift"]) assert.equal(takesChats(member(role)), true, role);
  for (const role of ["Owner", "Supervisor", "Account Manager", "Team Manager"]) assert.equal(takesChats(member(role)), false, role);
  assert.equal(takesChats(member("Chatter", { permissions: ["library.use"] })), false);
  assert.equal(takesChats(member("Chatter", { status: "pending" })), false);
});

test("money shows cents only when there are any", () => {
  assert.deepEqual([28, 1234, 21.3, "15", 0].map(money), ["$28", "$1,234", "$21.30", "$15", "$0"]);
  assert.equal(day(null), "–");
});
