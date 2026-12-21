import assert from "node:assert/strict";
import { test } from "node:test";
import { clockText, inHowLong, wallNow, wallToEpoch } from "../../../src/lib/client/schedule.ts";

test("a wall time typed in a time zone becomes the right moment", () => {
  assert.equal(wallToEpoch("2026-12-18T00:03", "Asia/Karachi"), Date.UTC(2026, 11, 17, 19, 3)); // UTC+5
  assert.equal(wallToEpoch("2026-12-18T00:03", "America/New_York"), Date.UTC(2026, 11, 18, 5, 3)); // UTC-5 in winter
  assert.equal(wallToEpoch("2026-07-01T12:00", "Europe/London"), Date.UTC(2026, 6, 1, 11, 0)); // summer time: UTC+1
  assert.ok(Number.isNaN(wallToEpoch("not a date", "Asia/Karachi")));
});

test("now in a zone, as that zone's wall clock", () => {
  const at = Date.UTC(2026, 11, 4, 8, 55); // 08:55 UTC
  const w = wallNow("Asia/Karachi", at);
  assert.deepEqual([w.getHours(), w.getMinutes(), w.getDate()], [13, 55, 4]); // Fri 13:55 in Karachi
  assert.equal(clockText(at, "Asia/Karachi"), "Fri 13:55");
});

test("how far away a time is", () => {
  const now = Date.UTC(2026, 11, 4, 8, 0);
  assert.equal(inHowLong(now - 1, now), "now");
  assert.equal(inHowLong(now + 20 * 60_000, now), "in 20 minutes");
  assert.equal(inHowLong(now + 3 * 3_600_000, now), "in 3 hours");
  assert.equal(inHowLong(now + 13 * 86_400_000, now), "in 13 days");
  assert.equal(inHowLong(now + 60_000, now), "in 1 minute");
});
