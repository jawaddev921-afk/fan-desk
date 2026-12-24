// What the assistant endpoints accept. Pure rules, no server code.
import { z } from "zod";

/** POST /api/outbox/:id/approve (an edited text is optional) */
export const ApproveBody = z.object({ text: z.string().optional() });

/** POST /api/accounts/:id/fans/:id/reply */
export const ReplyBody = z.object({
  text: z.string().default(""),
  media: z.array(z.string().regex(/^\d{1,20}$/)).max(20).default([]), // vault media ids
  price: z.number().min(0).max(500).default(0),
});

// ---- why a chat goes to a person: a short fixed list, so the bell and the numbers do not depend on how the model words it
type Restricted = { topic: string; /** What Jazz answers the first time; null = a person gets the chat at once. */ warning: string | null };
/** Topics OnlyFans does not allow. Meeting and paying outside get one friendly no first; the rest go straight to a person. */
const RESTRICTED: [RegExp, Restricted][] = [
  [/\b(under ?age|(i'?m|i am|as) a minor|(i'?m|i am) (only )?(1[0-7])( ?(yo|y\/o|years? old))?(?=\s*($|[.,!?]| and | but ))|(i'?m|i am) (only )?1[0-7] ?(yo|y\/o|years? old))/i, { topic: "Minors", warning: null }],
  [/\b(suicid\w*|kill myself|self.?harm|end my life|hurt myself)\b/i, { topic: "Self-harm", warning: null }],
  [/\b(raped?|raping|non.?consen\w*|against (your|her) will|force (you|her) to|drug (you|her))\b/i, { topic: "Non-consensual sex", warning: null }],
  [/\b(meet (up|irl|in person|in real life)|((can|could|shall|should) (we|i)|let'?s|wanna|want to|would love to|i'?d love to) meet( up)?( you| with you)?\b(?! your)|come over to (my|your)|come to my (place|house|hotel))/i, { topic: "Meeting in real life", warning: "aww you're sweet, but I only hang out on here babe 😘 so let's have our fun right here. What's on your mind?" }],
  [/\b(pay ?pal|cash ?app|venmo|zelle)\b|\bpay (you )?(outside|off) (of )?(here|onlyfans)/i, { topic: "Paying outside OnlyFans", warning: "I keep everything on here babe, it's safer for both of us 😘 what were you in the mood for?" }],
];
export const restrictedTopic = (text: string): Restricted | null => RESTRICTED.find(([re]) => re.test(text.replace(/[\u2018\u2019]/g, "'")))?.[1] ?? null;
export const violation = (topic: string) => `Potential Terms of Service violation: fan brought up ${topic}`;

/** "I haven't got it", "it's just text": what he was promised is not there. Only a person can look and send it. */
export const notArrived = (text: string) =>
  /\b((have ?n'?t|did ?n'?t|have not|did not|never) (got|get|gotten|receive|received) (it|them|anything|any|the|my|your)\b|(can'?t|cannot|can not) (open|unlock|view) (it|them|this|that|the|my|your)\b|(it'?s|its|it is) (just |only |like )+(a )?text\b|where(('?s| is) (it|my|the (set|video|pics?|photos?))\b| are (they|my|the (pics|photos|videos))\b))/i.test(text.replace(/[\u2018\u2019]/g, "'"));

/** A service the creator ticked in the Bio: he gets one warm line, a person does the rest and names the price. */
export const SERVICE_HOLD = "mmm I'd love that babe \u{1F608} give me a little bit and I'll get back to you on it";
/** One she did not tick, when the writer finds no words for it. */
export const SERVICE_NO = "aww I don't do that one babe \u{1F648} but I'm still all yours, what else are you in the mood for?";
export const serviceReason = (name: string) => `Asked for a service: ${name}`;
export const isServiceReason = (reason: string | null) => !!reason?.startsWith(serviceReason(""));

const LABELS: [RegExp, string][] = [
  [/custom|bespoke|personali[sz]ed/i, "Custom request"],
  [/refund|charge ?back|complain|upset|angry/i, "Refund or complaint"],
  [/\bbot\b|\bAI\b(?! (requested|could))|real person|suspicious/, "Fan is suspicious"],
  [/meet(ing)? (in|up)|in person/i, violation("Meeting in real life")],
  [/minor|under ?age/i, violation("Minors")],
  [/self.?harm|suicid/i, violation("Self-harm")],
  [/spam|script(ing|ed)|quick succession|multiple messages|irrelevant/i, "Spam"],
];
/** The model's own words for a hand-off, turned into one of the fixed reasons; its words stay when none fits. */
export const handoffLabel = (reason: string): string => LABELS.find(([re]) => re.test(reason))?.[1] ?? (reason.trim().slice(0, 120) || "Needs a person");
