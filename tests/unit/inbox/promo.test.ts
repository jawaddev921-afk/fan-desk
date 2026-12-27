import assert from "node:assert/strict";
import { test } from "node:test";
import { isPromoBio, isPromoChat } from "../../../src/features/inbox/schema.ts";

const promo = (...texts: string[]) => isPromoChat(texts, "her", false);

test("trade offers and links to other pages are a promotion", () => {
  assert.ok(promo("big pages only, S4S and friendlist?"));
  assert.ok(promo("SFS?"));
  assert.ok(promo("look at my sis https://onlyfans.com/someone_else"));
  assert.ok(promo("Hey would you like a free shout out on my page ?", "hi"));
  assert.ok(promo("Promo for 14 Days, just $25"));
});

test("a fan is not: his own words, her own page, a post of hers, one promotion between normal talk", () => {
  assert.ok(!promo());
  assert.ok(!promo("huge shoutout to you"));
  assert.ok(!promo("any promo for new subs?"));
  assert.ok(!promo("do you have more like https://onlyfans.com/123/her ?"));
  assert.ok(!promo("https://onlyfans.com/987654"));
  assert.ok(!promo("hey", "how are you", "sfs?"));
});

test("a bare link or name counts only with a profile that promotes too", () => {
  assert.ok(!isPromoChat(["check https://example.com/x"], "her", false));
  assert.ok(isPromoChat(["check https://example.com/x"], "her", true));
  assert.ok(!isPromoChat(["hey beautiful"], "her", true));
  assert.ok(isPromoBio("OF agency, DM for promo"));
  assert.ok(!isPromoBio("just here to have fun"));
});
