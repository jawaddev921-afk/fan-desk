// Auth logic: sign-up, login, sessions, rate limits.
import "server-only";
import { randomInt } from "node:crypto";
import { config } from "../../lib/config.ts";
import { hashPassword, randomToken, sha256, verifyPassword } from "../../lib/crypto.ts";
import { HttpError } from "../../lib/http.ts";
import { sendEmail } from "../../lib/integrations/resend.ts";
import { clearRateLimit, deleteExpiredRateLimits, deleteExpiredSessions, deleteExpiredSignupRequests, deleteSession, deleteSessionsOfUser, savePasswordReset, takePasswordReset, getSessionUser, getUserByEmail, hitRateLimit, insertSession, insertUser, savePendingSignup, setUserName, setUserPassword, takePendingSignup, type User } from "./queries.ts";
import { EMAIL_RE, nameProblem, passwordProblems } from "./schema.ts";

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE = "sid";

// shortcut: Next.js route handlers do not expose the socket address, so without a trusted proxy every client shares
// one "local" bucket for per-IP limits. Run behind a reverse proxy with TRUST_PROXY=true (README), then each client has its own.
export function clientIp(req: Request): string {
  if (config.trustProxy) {
    const first = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (first) return first;
  }
  return "local";
}

// N hits per window per key, kept in the database so every server instance counts the same hits.
export async function rateLimit(key: string, max: number, windowMs: number, message = "Too many attempts. Try again later."): Promise<void> {
  if ((await hitRateLimit(key, windowMs)).n > max) throw new HttpError(429, message);
}

const OTP_MS = 15 * 60 * 1000;
const OTP_TRIES = 6; // wrong or right, per email per OTP_MS: a 6-digit code cannot be guessed in that many tries

/** The account now (no email provider configured), or `pending`: an email with a 6-digit code was sent and the account is created when the code is entered. */
export type SignupResult = { user: User } | { pending: true };

export async function signup(name: string, email: string, password: string, acceptedTerms: boolean): Promise<SignupResult> {
  if (!config.allowSignup) throw new HttpError(403, "Sign-ups are closed on this server.");
  email = email.trim().toLowerCase();
  name = name.trim().replace(/\s+/g, " ");
  const fields: Record<string, string> = {};
  const nameIssue = nameProblem(name);
  if (nameIssue) fields.name = nameIssue;
  if (!EMAIL_RE.test(email)) fields.email = "Enter a valid email address, like name@example.com.";
  const problem = passwordProblems(password, email)[0];
  if (problem) fields.password = problem;
  if (!acceptedTerms) fields.terms = "Please confirm this to create your account.";
  if (Object.keys(fields).length) throw new HttpError(400, "Please fix the highlighted fields.", fields);

  const taken = () => new HttpError(409, "An account with this email already exists. Log in instead?", { email: "An account with this email already exists." });
  const pw = await hashPassword(password);
  if (!config.requireEmailVerification) {
    try {
      return { user: await insertUser(email, pw, name) };
    } catch (err) {
      if ((err as { code?: string }).code !== "23505") throw err; // 23505 = unique violation: the email is taken
      throw taken();
    }
  }

  // The account does not exist until the email is confirmed: keep the request, send a 6-digit code. Only the hash of email + code is stored.
  if (await getUserByEmail(email)) throw taken();
  const code = String(randomInt(100000, 1000000));
  await savePendingSignup({ tokenHash: sha256(`${email}:${code}`), email, name, pwHash: pw, termsAcceptedAt: Date.now(), expiresAt: Date.now() + OTP_MS });
  await sendEmail({
    to: email,
    subject: `${code} is your Fan Desk code`,
    text: `Hi ${name},\n\nYour Fan Desk confirmation code is ${code}\n\nEnter it on the sign-up page to finish creating your account. The code works once and expires in 15 minutes. If you did not sign up, you can ignore this email.\n`,
    html: `<p>Hi ${escapeHtml(name)},</p><p>Your Fan Desk confirmation code is</p><p style="font-size:28px;font-weight:600">${code}</p><p style="color:#666">Enter it on the sign-up page to finish creating your account. The code works once and expires in 15 minutes. If you did not sign up, you can ignore this email.</p>`,
  });
  return { pending: true };
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Entering the emailed code: creates the account (with the name, password and consent from the sign-up) and returns it. The code works once. */
export async function verifyEmail(email: string, code: string): Promise<User> {
  email = email.trim().toLowerCase();
  await rateLimit(`otp:${email}`, OTP_TRIES, OTP_MS, "Too many wrong codes. Wait a few minutes, or go back and ask for a new code.");
  const pending = /^\d{6}$/.test(code.trim()) ? await takePendingSignup(sha256(`${email}:${code.trim()}`)) : undefined;
  if (!pending) throw new HttpError(400, "That code is wrong or has expired. Check the email, or ask for a new code.");
  try {
    return await insertUser(pending.email, pending.pw_hash, pending.name, { termsAcceptedAt: pending.terms_accepted_at });
  } catch (err) {
    if ((err as { code?: string }).code !== "23505") throw err;
    throw new HttpError(409, "This email already has an account. Log in instead.");
  }
}

const DUMMY_HASH =
  "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export async function login(email: string, password: string, ip: string): Promise<User> {
  email = email.trim().toLowerCase();
  const limitKey = `login:${ip}:${email}`;
  await rateLimit(limitKey, 8, 15 * 60 * 1000);
  const user = await getUserByEmail(email);
  const ok = await verifyPassword(password, user?.pw_hash ?? DUMMY_HASH); // same work whether or not the user exists
  if (!user || !ok) throw new HttpError(401, "Wrong email or password.");
  await clearRateLimit(limitKey);
  return user;
}

export async function createSession(headers: Headers, userId: number): Promise<void> {
  const token = randomToken(32);
  await insertSession(sha256(token), userId, Date.now() + SESSION_MS);
  headers.append("Set-Cookie", `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${config.secureCookies ? "; Secure" : ""}`);
}

function readToken(cookieHeader: string | null): string | null {
  const m = (cookieHeader ?? "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,100})`));
  return m ? m[1] : null;
}

/** The logged-in user for a request's Cookie header (pages read it from next/headers, API routes from the Request). */
export async function sessionUserFromCookie(cookieHeader: string | null): Promise<User | null> {
  const token = readToken(cookieHeader);
  if (!token) return null;
  const row = await getSessionUser(sha256(token));
  if (!row || row.exp < Date.now()) return null;
  return row;
}

export const sessionUser = (req: Request): Promise<User | null> => sessionUserFromCookie(req.headers.get("cookie"));

export async function destroySession(req: Request, headers: Headers): Promise<void> {
  const token = readToken(req.headers.get("cookie"));
  if (token) await deleteSession(sha256(token));
  headers.append("Set-Cookie", `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

/** Hourly clean-up: expired sessions, and rate-limit rows whose window is over (they would otherwise only ever grow). */
export async function purgeExpiredSessions(): Promise<void> {
  await deleteExpiredSessions();
  await deleteExpiredRateLimits();
  await deleteExpiredSignupRequests();
}

// ---- forgot password: a 6-digit code by email, then a new password
/**
 * Emails a reset code when this address has an account. It answers the same either way (and swallows a mail failure), so nobody can use it
 * to find out which emails have accounts.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  email = email.trim().toLowerCase();
  const user = EMAIL_RE.test(email) ? await getUserByEmail(email) : undefined;
  if (!user || !config.resendApiKey) return;
  const code = String(randomInt(100000, 1000000));
  await savePasswordReset(sha256(`reset:${email}:${code}`), user.id, Date.now() + OTP_MS);
  try {
    await sendEmail({
      to: email,
      subject: `${code} is your Fan Desk reset code`,
      text: `Hi,\n\nYour Fan Desk password reset code is ${code}\n\nEnter it on the reset page with your new password. The code works once and expires in 15 minutes. If you did not ask for this, ignore this email: your password has not changed.`,
      html: `<p>Hi,</p><p>Your Fan Desk password reset code is</p><p style="font-size:28px;font-weight:600">${code}</p><p style="color:#666">Enter it on the reset page with your new password. The code works once and expires in 15 minutes. If you did not ask for this, ignore this email: your password has not changed.</p>`,
    });
  } catch (err) {
    console.error("[auth] reset email not sent:", err instanceof Error ? err.message : err);
  }
}

/** The emailed code plus a new password (same rules as sign-up). The code works once; every login of this person ends. */
export async function resetPassword(email: string, code: string, password: string): Promise<void> {
  email = email.trim().toLowerCase();
  await rateLimit(`reset:${email}`, OTP_TRIES, OTP_MS, "Too many wrong codes. Wait a few minutes, or ask for a new code.");
  const problem = passwordProblems(password, email)[0];
  if (problem) throw new HttpError(400, problem, { password: problem }); // checked before the code is used up
  const row = /^\d{6}$/.test(code.trim()) ? await takePasswordReset(sha256(`reset:${email}:${code.trim()}`)) : undefined;
  if (!row) throw new HttpError(400, "That code is wrong or has expired. Ask for a new one.", { code: "That code is wrong or has expired." });
  await setUserPassword(row.user_id, await hashPassword(password));
  await deleteSessionsOfUser(row.user_id);
}

// ---- the person's own account settings
/** Saves a new display name (same rules as sign-up). */
export async function changeName(userId: number, name: string): Promise<void> {
  name = name.trim().replace(/\s+/g, " ");
  const issue = nameProblem(name);
  if (issue) throw new HttpError(400, issue, { name: issue });
  await setUserName(userId, name);
}

/** A new password, only for someone who knows the current one (same rules as sign-up). Rate limited so it cannot be used to guess the current one. */
export async function changePassword(email: string, current: string, next: string): Promise<void> {
  const user = await getUserByEmail(email);
  if (!user) throw new HttpError(401, "Please log in.");
  await rateLimit(`password:${user.id}`, 8, 15 * 60 * 1000);
  if (!(await verifyPassword(current, user.pw_hash))) throw new HttpError(400, "The current password is wrong.", { current: "The current password is wrong." });
  const problem = passwordProblems(next, user.email)[0];
  if (problem) throw new HttpError(400, problem, { password: problem });
  await setUserPassword(user.id, await hashPassword(next));
}
