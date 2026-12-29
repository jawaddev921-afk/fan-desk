// Realistic chats: what the writer is told about her sets, and what the code lets go out with its reply.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatState, setToSend, whereIsIt } from "../../../src/features/creator/schema.ts";

const p = (name: string, price: number, progression: number, ...ids: string[]) => ({ name, price, progression, media: ids.map((id) => ({ id })) });
const welcome = p("Welcome set", 6.99, 1, "w1");
const stories = p("Stories set", 9.99, 2, "s1", "s2");
const boobs = p("Boobs set", 15, 3, "b1");
const both = p("Stories and Boobs bundle", 20, 4, "s1", "b1");
const sets = [stories, welcome, both, boobs];
const she = (text: string, set?: typeof stories, opened = false) => ({ text, direction: "out", price: set?.price ?? null, media: set?.media ?? [], opened });
const he = (text: string): ReturnType<typeof she> => ({ text, direction: "in", price: null, media: [], opened: false });
const line = (name: string, chat: ReturnType<typeof he>[], bought: string[] = []) => chatState(sets, chat, new Set(bought)).text.split("\n").find((l) => l.includes(`] ${name},`))!;

test("the writer is told what is true: offered, promised, sent, paid", () => {
  assert.match(line("Stories set", [he("hi")]), /not offered yet/);
  assert.match(line("Stories set", [she("want my Stories set for $9.99?")]), /offered by name, NOT sent/);
  assert.match(line("Stories set", [she("here\u2019s my Stories set, $9.99")]), /NOT sent yet/);
  assert.match(line("Stories set", [she("enjoy", stories)]), /SENT locked, not paid/);
  assert.match(line("Stories set", [she("enjoy", stories, true)], ["s1"]), /PAID/);
  assert.match(line("Stories set", [she("want my Stories and Boobs bundle?")]), /not offered yet/); // the bundle, not the set in it
});

test("the number the writer uses is the number of that set", () => {
  const s = chatState(sets, [she("want my Boobs set?")], new Set());
  s.sets.forEach((x, i) => assert.ok(s.text.split("\n")[i]!.startsWith(`[${i + 1}] ${x.name}, $${x.price}:`)));
  assert.equal(s.sets[0], boobs); // what was talked about comes first
});

const lost: [string, string, ReturnType<typeof he>[], "owed" | "person" | "writer"][] = [
  ["nothing sent, she talked about a beach", "where is it?", [she("i found the cutest beach")], "writer"],
  ["she only asked him to send something", "where is it?", [she("send me a pic of your view babe")], "writer"],
  ["promised, nothing attached", "where is it?", [she("here's my Stories set for $9.99")], "owed"],
  ["promised, 'its just text'", "its just text", [she("sending you my Stories set now")], "owed"],
  ["sent and unpaid: it waits above", "where is it?", [she("here you go", stories)], "writer"],
  ["sent and unpaid, he looks for it", "i didnt get it babe", [she("here you go", stories), he("ok")], "writer"],
  ["sent and paid", "where is it?", [she("here you go", stories, true)], "person"],
  ["he says he paid", "i paid where is it?", [she("here you go", stories)], "person"],
  ["it does not open", "i cant open it", [she("here you go", stories)], "person"],
  ["a promise without a name", "where is it?", [she("i'll send you something special tonight")], "person"],
];
for (const [name, text, chat, want] of lost)
  test(`where is it: ${name} -> ${want}`, () => {
    const r = whereIsIt(sets, text, chat);
    assert.equal(r === null ? "writer" : r === "person" ? "person" : "owed", want);
    if (want === "owed") assert.deepEqual(r, { owed: stories });
  });

const replies: [string, string, typeof stories | null, ReturnType<typeof he>[], typeof stories | "check" | null][] = [
  ["small talk", "hey you, how was your day?", null, [], null],
  ["small talk with a number by mistake", "hey you, how was your day?", stories, [], null],
  ["an offer with a number is still only an offer", "want my Stories set for $9.99?", stories, [], null],
  ["handed over by name, no number", "here's my Stories set babe, $9.99", null, [], stories],
  ["handed over by number, no name", "here it is babe, enjoy", stories, [], stories],
  ["named with its number, no question", "mmm my Stories set for $9.99, just for you", stories, [], stories],
  ["the bundle, not the set in it", "here's my Stories and Boobs bundle, $20", both, [], both],
  ["the text and the number differ", "here's my Stories set, $9.99", boobs, [], "check"],
  ["a wrong price", "here's my Stories set, $5", stories, [], "check"],
  ["already sent", "here's my Stories set, $9.99", stories, [she("enjoy", stories)], "check"],
  ["an empty hand-over", "here you go babe", null, [], "check"],
  ["it waits above", "it's right above babe, just unlock it", null, [she("enjoy", stories)], null],
];
for (const [name, reply, picked, chat, want] of replies)
  test(`what goes out: ${name}`, () => {
    const r = setToSend(sets, picked, reply, chat);
    assert.equal(r.wrong ? "check" : r.set, want);
  });
