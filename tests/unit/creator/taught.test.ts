import assert from "node:assert/strict";
import { test } from "node:test";
import { taughtLine } from "../../../src/features/creator/schema.ts";

test("the 'taught Jazz' log line names what changed and its title, never a whole message", () => {
  assert.equal(taughtLine("added", "script", { name: "Welcome" }), 'added script "Welcome"');
  assert.equal(taughtLine("changed", "bump", { message: "hey you.. how are you?" }), 'changed bump message "hey you.. how are you?"');
  assert.equal(taughtLine("deleted", "flow", undefined), "deleted flow"); // the item may be gone already
  assert.equal(taughtLine("added", "product", { name: "x".repeat(90) }), `added product "${"x".repeat(40)}"`); // cut short
  assert.equal(taughtLine("changed", "update", { content: "  new   post  today " }), 'changed live update "new post today"');
  assert.equal(taughtLine("added", "mystery", {}), "added mystery"); // an unknown kind is still named
});
