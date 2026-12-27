// Pure rules of the inbox feature (browser-safe).

/** A fan's photo link is only fetched if it is an https address on OnlyFans' own domain (nothing a user or a fan could point elsewhere). */
export function isAvatarUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "onlyfans.com" || u.hostname.endsWith(".onlyfans.com"));
  } catch {
    return false;
  }
}

/**
 * What a stored message text means. Fan Desk writes a few markers into the text when OnlyFans sends no words:
 * `[tip] <words>` for a tip, `[sent N media]` for a message that is only pictures, `[empty message]`, and (as system messages) `[tip $N]` / `[PPV purchase $N]`.
 * The page shows them as small labels instead of the raw text.
 */
export type MessageNote =
  | { kind: "text"; text: string }
  | { kind: "tip"; text: string; amount: number | null } // `text` is what the fan wrote with the tip
  | { kind: "media-only"; count: number }
  | { kind: "empty" }
  | { kind: "payment"; label: string; amount: number | null }; // a system message: a tip or a PPV purchase happened

export function readMessage(text: string): MessageNote {
  const payment = /^\[(tip|PPV purchase) \$(\d+(?:\.\d+)?)\]$/.exec(text);
  if (payment) return { kind: "payment", label: payment[1] === "tip" ? "Tip received" : "PPV unlocked", amount: Number(payment[2]) };
  const tip = /^\[tip\]\s*([\s\S]*)$/.exec(text);
  if (tip) {
    const amount = /\$\s?(\d+(?:[.,]\d{1,2})?)/.exec(tip[1]);
    return { kind: "tip", text: tip[1].trim(), amount: amount ? Number(amount[1].replace(",", ".")) : null };
  }
  const media = /^\[sent (\d+) media\]$/.exec(text);
  if (media) return { kind: "media-only", count: Number(media[1]) };
  if (text === "[empty message]") return { kind: "empty" };
  return { kind: "text", text };
}

/**
 * The words for the locked (paid) media of one message. The provider gives no picture for them, only the kind, the size, the length of a
 * video and the message's price, so the page shows a lock with these words. One item: "Locked video · 0:42 · $9.99"; several: "3 locked items: 2 photos, 1 video · $9.99".
 */
export function lockedLabel(items: { type: string; price: number; duration?: number | null }[]): string {
  if (!items.length) return "";
  const p = Number(items[0].price);
  const price = p > 0 ? ` \u00b7 $${Number.isInteger(p) ? p : p.toFixed(2)}` : ""; // $28 or $21.30, never $21.3
  if (items.length === 1) {
    const [x] = items;
    const secs = Math.round(x.duration ?? 0);
    const length = x.type === "video" && secs > 0 ? ` \u00b7 ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : "";
    return `Locked ${x.type}${length}${price}`;
  }
  const kinds = new Map<string, number>();
  for (const x of items) kinds.set(x.type, (kinds.get(x.type) ?? 0) + 1);
  const parts = [...kinds].map(([t, n]) => `${n} ${t}${n === 1 ? "" : "s"}`).join(", ");
  return `${items.length} locked items: ${parts}${price}`;
}

// ---- what is known about a fan (Insights)
export const MAX_FACTS_PER_FAN = 60;

/** What Jazz reads before it answers: the fan's preferences and notes, with the rule to use them naturally and never invent more. Empty when nothing is known. */
export function factsBlock(facts: { kind: string; label: string | null; text: string }[]): string {
  if (!facts.length) return "";
  const notes = facts.filter((f) => f.kind === "note").map((f) => `- ${f.label ? `${f.label}: ` : ""}${f.text}`);
  const prefs = facts.filter((f) => f.kind === "preference").map((f) => f.text);
  return `\n\nWhat you know about HIM from earlier chats (use it the way a girl who remembers him would, one detail at a time; never list it, never invent more about him):${notes.length ? `\n${notes.join("\n")}` : ""}${prefs.length ? `\nHe likes: ${prefs.join(", ")}.` : ""}`;
}

/** The JSON schema the writer must answer with when it reads a chat for facts about the fan. */
export const FACTS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["preferences", "notes"],
  properties: {
    preferences: { type: "array", items: { type: "string" } },
    notes: { type: "array", items: { type: "object", additionalProperties: false, required: ["label", "text"], properties: { label: { type: "string" }, text: { type: "string" } } } },
  },
} as const;

/** The model's answer as clean facts: trimmed, short, at most 10 of each, nothing that is not text. Anything that is not the expected JSON gives none. */
export function parseFacts(content: string): { preferences: string[]; notes: { label: string; text: string }[] } {
  let data: any;
  try {
    data = JSON.parse(content);
  } catch {
    return { preferences: [], notes: [] };
  }
  const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const empty = (t: string) => !t || /^[-–—.]+$/.test(t) || /^(none|nothing|no data|no info|n\/a|na|unknown|unspecified|not (mentioned|specified|known|stated|provided|available)|never mentioned)\b/i.test(t); // a small model fills every category it was told about: "None mentioned" is not a fact
  const preferences = (Array.isArray(data?.preferences) ? data.preferences : []).map((p: unknown) => clean(p, 40)).filter((t: string) => !empty(t)).slice(0, 10);
  const notes = (Array.isArray(data?.notes) ? data.notes : []).map((n: any) => ({ label: clean(n?.label, 30), text: clean(n?.text, 200) })).filter((n: { text: string }) => !empty(n.text)).slice(0, 10);
  return { preferences, notes };
}

/** The fan's sentences about HIMSELF: first person ("I work...", "my wife...") and not talking to her ("you", "your", her name). "I loved the video of you shopping" is about her, not him. */
export function selfSentences(fanTexts: string[], creatorWords: string[] = []): string[] {
  const names = creatorWords.flatMap((w) => w.toLowerCase().match(/[a-z0-9']{3,}/g) ?? []);
  const toHer = new RegExp(`\\b(you|your|you're|youre|ya|u|${names.map((n) => n.replace(/[^a-z0-9']/g, "")).filter(Boolean).join("|") || "$^"})\\b`, "i");
  const mine = /\b(i|i'm|im|i've|ive|i'll|my|me|mine|myself)\b/i;
  return fanTexts.flatMap((t) => t.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x.length >= 6 && mine.test(x) && !toHer.test(x)));
}

/** Keeps only the facts a small model can back up: at least 60% of a fact's words (4+ letters) must be words of the fan's sentences about himself (selfSentences). A small model copies the examples in its prompt and takes what he says about HER for facts about him; this drops what the chat does not say about him. */
export function groundedFacts(found: { preferences: string[]; notes: { label: string; text: string }[] }, selfTexts: string[], creatorWords: string[] = []): { preferences: string[]; notes: { label: string; text: string }[] } {
  const skip = new Set(creatorWords.flatMap((w) => w.toLowerCase().match(/[a-z0-9']{3,}/g) ?? []));
  // function words say nothing ("I have a dog" must not be backed by "I have purchased content"): only the words that carry the fact count, from 3 letters
  const FUNCTION = new Set("the and for with that this from was were are but not you your our his her she him they them who why how what when can will got get just have has had been being would could should about into over than then also very really some any all one out too its it's i'm i've i'll don't didn't doesn't".split(" "));
  const words = (t: string) => (t.toLowerCase().match(/[a-z0-9']{3,}/g) ?? []).filter((w) => !skip.has(w) && !FUNCTION.has(w));
  const stem = (w: string) => w.slice(0, 4); // "lives" is backed by "live", "nights" by "night"
  const said = new Set(selfTexts.flatMap(words).map(stem));
  const ok = (t: string) => { const w = words(t); return w.length > 0 && w.filter((x) => said.has(stem(x))).length >= Math.ceil(w.length * 0.6); };
  // a small model cannot tell what he likes from what he said in passing ("hold please" became a preference): it only keeps notes with a label of the kinds the prompt asks for
  const KINDS = /^(job|occupation|work|hobbies|hobby|city|location|time ?zone|pets?|family|birthdays?|prices?|budget)$/i;
  return { preferences: [], notes: found.notes.filter((n) => KINDS.test(n.label.trim()) && ok(n.text)) };
}

/** What a fan asks for or talks about (his preferences), by plain rules: a topic word in what HE wrote, even as a question ("new b/g or threesome content?"). A promotion is not his. */
const TOPICS: [string, RegExp][] = [
  ["Threesome", /\b(threesomes?|3\s?some|foursome|orgy)\b/i],
  ["Boy/girl (b/g)", /\b(b\/g|bg content|boy\/girl|boy girl|bgg)\b/i],
  ["Girl/girl (g/g)", /\b(g\/g|girl\/girl|girl girl|lesbian)\b/i],
  ["Anal", /\banal\b/i],
  ["Feet", /\b(feet|foot|toes)\b/i],
  ["JOI", /\b(joi|jerk off instruction)/i],
  ["Lingerie", /\b(lingerie|stockings|panties|thongs?|bras?)\b/i],
  ["Roleplay", /\b(role ?play|roleplay)\b/i],
  ["Custom video", /\b(custom (videos?|vids?|clips?|content)|made for me|personali[sz]ed)\b/i],
  ["Voice notes", /\b(voice notes?|voice messages?|your voice|hear you)\b/i],
  ["Dirty talk", /\b(dirty talk|talk dirty)\b/i],
  ["Toys", /\b(toys?|dildos?|vibrators?)\b/i],
  ["Stripping", /\b(strip|stripping|striptease|undress|undressing)\b/i],
  ["Squirting", /\b(squirt|squirting)\b/i],
  ["Cosplay", /\b(cosplay|costume|uniform)\b/i],
  ["Video calls", /\b(video call|facetime|skype|live show|private show)\b/i],
];
const SELLING = /\b(unlock|bundle|% off|link in|subscribe|promo|on sale|sale|cyber monday|black friday|gold ticket|going live|live tomorrow|tip menu)\b|https?:|\$\s?\d/i; // a promotion, but not the word "custom": a fan asks for custom videos
export function quickPreferences(fanTexts: string[]): string[] {
  const found: string[] = [];
  for (const [label, re] of TOPICS) if (fanTexts.some((t) => t.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).some((x) => x.length <= 200 && re.test(x) && !SELLING.test(x)))) found.push(label);
  return found.slice(0, 8);
}

/** Notes found by plain rules, no AI: for each topic, the fan's own sentence that says it (his real words, newest first). Nothing is guessed. */
const QUICK_TOPICS: [string, RegExp][] = [
  ["Job", /\b(i work|my job|work as|my boss|night shift|at work)\b/i],
  ["Location", /\b(i live in|i'?m from|i am from|i'?m based in|living in|my city|my town)\b/i],
  ["Time zone", /\b(my time ?zone|time zone is|i'?m (on|in) (est|pst|cst|gmt|utc))\b/i],
  ["Family", /\b(my wife|my gf|my girlfriend|my husband|my kids?|my son|my daughter|i'?m married|divorced|my ex)\b/i],
  ["Pets", /\b(my dog|my cat|my pets?|my puppy|my kitten)\b/i],
  ["Birthday", /\b(my birthday|my bday|my birthday is|i was born in)\b/i],
  ["Hobbies", /\b(i like to|i love to|i enjoy|my hobby|my hobbies|i play|i go to the gym|i'?m into)\b/i],
  ["Budget", /\b(i can'?t afford|i cannot afford|i'?m broke|too expensive for me|too much for me|my budget|don'?t have much money|can'?t spend)\b/i],
];
/** A sentence that sells something (a creator's promotion in the fan's inbox) says nothing about the fan. */
const PROMO = /\b(unlock|bundle|% off|link in|subscribe|promo|on sale|sale|cyber monday|black friday|gold ticket|videos? for|going live|live tomorrow|tip menu|custom)\b|https?:|\$\s?\d/i;
export function quickNotes(fanTexts: string[]): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [];
  for (const [label, re] of QUICK_TOPICS) {
    for (const raw of fanTexts) { // newest first
      const sentences = raw.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x.length >= 6 && x.length <= 160);
      const hit = sentences.find((x) => re.test(x) && !PROMO.test(x));
      if (hit) { out.push({ label, text: hit }); break; }
    }
  }
  return out;
}

/** The words for a chat row's preview: the newest message, with our own notes ([tip $5], [sent 2 media]) turned into plain words. */
export function previewOf(text: string | null | undefined): string {
  if (!text) return "";
  const n = readMessage(text);
  if (n.kind === "payment") return n.amount != null ? `${n.label} $${n.amount}` : n.label;
  if (n.kind === "tip") return n.text ? `Tip: ${n.text}` : n.amount != null ? `Tip $${n.amount}` : "Tip";
  if (n.kind === "media-only") return `${n.count} media`;
  if (n.kind === "empty") return "";
  return n.text.replace(/\s+/g, " ").trim();
}

// ---- promotions: messages that offer to trade shoutouts or send him to somebody else's page
const PAGE_LINK = /onlyfans\.com\/(?:\d+\/)?@?([\w.-]+)/gi;
const TRADE = /\b(s4s|sfs|share ?(4|for) ?share|friend ?list|wall ?posts?|mass ?dms?|list trade)\b|#ad\b|\bpromo (for \d|on my|to my|swap|trade)|\b(free|paid) shout ?-?outs?\b|\bshout ?-?outs? (on|to) my\b/i;
const BIO_PROMO = /\b(promos?|promotion|agency|management|traffic|shout ?-?outs?)\b/i;
/** Whether a text sends him to another OnlyFans page. A link to her own page or to one of her posts is a fan asking about it. */
const linksElsewhere = (text: string, own: string | null): boolean =>
  [...text.matchAll(PAGE_LINK)].some((m) => !/^\d+$/.test(m[1]!) && m[1]!.toLowerCase() !== own?.toLowerCase());
const promotes = (text: string, own: string | null): boolean => TRADE.test(text) || linksElsewhere(text, own);
export const isPromoBio = (about: string): boolean => promotes(about, null) || BIO_PROMO.test(about);
/** Whether a chat is a promotion: at least half of what he wrote promotes. With a profile that promotes too, a bare link or @name is enough. */
export function isPromoChat(texts: string[], own: string | null, bioPromo: boolean): boolean {
  const hits = texts.filter((t) => promotes(t, own) || (bioPromo && /https?:|(^|\s)@\w{3,}/i.test(t.replace(PAGE_LINK, "")))).length;
  return hits > 0 && hits * 2 >= texts.length;
}
