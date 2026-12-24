import assert from "node:assert/strict";
import { test } from "node:test";
import { askedService, asksAboutHer, asksForStory, buildWriterContext, polishReply } from "../../../src/features/creator/schema.ts";

// What a large model is told about the creator: all of her facts, and every taught answer up to a generous cap, so a fan can ask in any words.
const samples = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, title: `chat ${i + 1}`, fan: [`random thing number ${i + 1} about weather and sports`] }));
samples[24] = { id: 25, title: "work", fan: ["what do you do for work"] };
const train: Record<string, string> = {};
for (const s of samples) train[`custom/${s.id}`] = s.id === 25 ? "im a pilates instructor lol, i love it" : `filler answer ${s.id}`;
const base = { bio: {}, train, customSamples: samples, updates: [], products: [] };

test("a taught answer is in the prompt even when the fan asks in words that share nothing with the sample", () => {
  for (const q of ["what do you do for work", "whats ur occupation babe", "how do u make a living"]) assert.ok(buildWriterContext({ ...base, focus: q }).includes("pilates instructor"), q);
});

test("a small profile (local or free demo model) keeps its limits: only the first examples fit", () => {
  const small = buildWriterContext({ ...base, focus: "whats ur occupation babe", maxExamples: 12, maxChars: 9000 });
  assert.ok(!small.includes("pilates instructor")); // sample 25 is past the 12 it can hold, and its words do not match
  assert.ok(small.length <= 9000);
});

test("her fetishes, naughty stories, cup size and language notes reach the writer; a long answer is not cut at 160 characters", () => {
  const long = "x".repeat(300);
  const t = buildWriterContext({ bio: { fetishes: "feet and teasing", naughty: "sex on the beach", cup_size: "34DDD", dick_size: "n/a", language_notes: "texas slang", other_info: long } as any, train: {}, customSamples: [], updates: [], products: [] });
  for (const part of ["feet and teasing", "sex on the beach", "34DDD", "texas slang", long]) assert.ok(t.includes(part), part.slice(0, 20));
});

test("with the biggest profile the taught answers at the end are not cut off", () => {
  const products = Array.from({ length: 14 }, (_, i) => ({ name: `Set ${i + 1}`, price: 10 + i, description: "x".repeat(110), tags: ["a", "b"], progression: i + 1 }));
  const many = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, title: `t${i}`, fan: [`message number ${i} about topic ${i}`] }));
  const tr: Record<string, string> = {};
  for (const s of many) tr[`custom/${s.id}`] = `her answer number ${s.id} ` + "y".repeat(120);
  const t = buildWriterContext({ bio: {}, train: tr, customSamples: many, updates: [], products, focus: "hi" });
  assert.ok(t.length <= 24000);
  assert.ok(t.includes("her answer number 40 "), "the last taught answer survived");
  assert.equal((t.match(/Set \d+:/g) ?? []).length, 12);
});

test("a fan who asks for a story or details gets a longer answer, not one cut down to its first sentence", () => {
  assert.ok(asksForStory("can you tell me your naughty experices?") && asksForStory("what happened next") && asksForStory("tell me about your day"));
  assert.ok(!asksForStory("hi") && !asksForStory("how old are you") && !asksForStory("what u sippin on"));
  const story = "oh you want the dirt? \u{1F608} ok one time on a beach with a guy i just met, we ended up in the water at night and it got wild. i was so nervous but i loved it.";
  assert.equal(polishReply(story, { lowercase: false, maxWords: 18 }), "oh you want the dirt?"); // the usual cap cuts it to the first sentence
  assert.ok(polishReply(story, { lowercase: false, maxWords: 36 }).includes("it got wild")); // the doubled cap keeps the story
});

test("questions about topics, dreams, turn-ons, cup size and naughty stories count as questions about HER, and their fact comes first", () => {
  for (const q of ["What topics do you love talking about and why? What subjects do you know a lot about?", "what are your dreams", "whats ur fav color", "what turns you on", "what cup size r u", "tell me ur naughtiest experience"]) assert.ok(asksAboutHer(q), q);
  assert.ok(!asksAboutHer("hi"));
  assert.ok(!asksAboutHer("send me a pic"));
  const bio = { love_topics: "Fitness and dirty talk and girlfriend like chatting", hobbies: "hiking", city: "Toronto", pets: "a dog", niche: "Girl next door, I love to flirt with fans and build relationships", why_started: "to meet new people" }; // niche and why_started also match "why"
  const t = buildWriterContext({ bio: bio as any, train: {}, customSamples: [], updates: [], products: [], focus: "What topics do you love talking about and why?" });
  const firstFact = /About her[^\n]*\n- ([^\n]+)/.exec(t)![1];
  assert.ok(firstFact.includes("dirty talk"), firstFact);
});

test("a very short first sentence does not swallow the answer after it", () => {
  const long = "honestly? i love talking about fitness and some dirty talk and just chatting like we are together, it makes my whole day";
  const out = polishReply(long, { lowercase: false, maxWords: 18 });
  assert.ok(out.includes("fitness") && out.split(/\s+/).length <= 36, out);
  assert.ok(out.endsWith("together, it makes my whole day") || !out.endsWith(" but"), out); // whole sentence kept when it fits twice the limit
  assert.equal(polishReply("hey babe. how are you doing today, what are you up to this evening?", { lowercase: false, maxWords: 18 }), "hey babe. how are you doing today, what are you up to this evening?"); // normal replies are untouched
});

test("asking for a set, pics or something naughty is a request to buy, not a question about her body or her stories", () => {
  for (const q of ["can you send me you boobs set", "send me something naughty", "show me your boobs", "what color is the set", "im into you", "send me a naughty video"]) assert.ok(!asksAboutHer(q), q);
  for (const q of ["what cup size r u", "whats your favorite color", "what is your naughtiest experience", "what are your kinks"]) assert.ok(asksAboutHer(q), q);
});

test("which service a fan asks for: ticked, not ticked, covered by a product, or none", () => {
  const bio = { services: ["Dick rating"], other_services: ["Skype show"] };
  const ask = (t: string, products: { name: string; tags: string[] }[] = [], b: Record<string, unknown> = bio) => askedService(b, products, t);
  for (const t of ["can you rate my dick", "Do you do dick ratings?", "rate my big cock pls"]) assert.deepEqual(ask(t), { name: "Dick rating", offered: true }, t);
  assert.deepEqual(ask("wanna do a skype show"), { name: "Skype show", offered: true });
  for (const [t, name] of [["do you do customs", "Custom content"], ["make me a video", "Custom content"], ["whats a gfe with you like", "GFE"], ["can i buy your used panties", "Physical goods"]] as const) assert.deepEqual(ask(t), { name, offered: false }, t);
  for (const t of ["my dick is hard", "how would you rate your day", "send me a pic of your panties", "did you dress up just for me", "hi"]) assert.equal(ask(t), null, t);
  assert.equal(ask("can you rate my dick", [{ name: "Dick rating", tags: [] }]), null); // Jazz sells it itself
  assert.equal(ask("do you do customs", [], {}), null); // she has not said
});
