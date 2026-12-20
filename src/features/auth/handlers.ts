// Auth endpoints: plain functions (ctx) => data. src/app/api/**/route.ts wires them to URLs.
import "server-only";
import type { Handler, PublicHandler } from "../../lib/http.ts";
import { changeName, changePassword, clientIp, createSession, destroySession, login, rateLimit, requestPasswordReset, resetPassword, signup, verifyEmail } from "./service.ts";

export const signupHandler: PublicHandler = async ({ req, json, headers }) => {
  await rateLimit(`signup:${clientIp(req)}`, 10, 60 * 60 * 1000);
  const b = await json();
  await rateLimit(`signup-email:${String(b.email ?? "").trim().toLowerCase()}`, 5, 60 * 60 * 1000, "We already sent several emails to this address. Check your inbox and spam folder, or try again in an hour.");
  const r = await signup(String(b.name ?? ""), String(b.email ?? ""), String(b.password ?? ""), b.terms === true);
  if ("pending" in r) return { ok: true, verify: "email_sent" }; // no session yet: the account is created when the code is entered
  await createSession(headers, r.user.id);
  return { ok: true };
};

/** The sign-up page calls this with the emailed code: it creates the account and logs the person in. */
export const verifyHandler: PublicHandler = async ({ req, json, headers }) => {
  await rateLimit(`verify:${clientIp(req)}`, 20, 60 * 60 * 1000);
  const b = await json();
  const user = await verifyEmail(String(b.email ?? ""), String(b.code ?? ""));
  await createSession(headers, user.id);
  return { ok: true };
};

/** "Forgot password": emails a code. Always the same answer, so it cannot be used to look up who has an account. */
export const forgotHandler: PublicHandler = async ({ req, json }) => {
  await rateLimit(`forgot:${clientIp(req)}`, 10, 60 * 60 * 1000);
  const email = String((await json()).email ?? "").trim().toLowerCase();
  await rateLimit(`forgot-email:${email}`, 3, 15 * 60 * 1000, "We already sent a code. Check your inbox and spam, or try again in a few minutes.");
  await requestPasswordReset(email);
  return { ok: true };
};

export const resetHandler: PublicHandler = async ({ req, json }) => {
  await rateLimit(`reset-ip:${clientIp(req)}`, 30, 60 * 60 * 1000);
  const b = await json();
  await resetPassword(String(b.email ?? ""), String(b.code ?? ""), String(b.password ?? ""));
  return { ok: true };
};

export const loginHandler: PublicHandler = async ({ req, json, headers }) => {
  const b = await json();
  const user = await login(String(b.email ?? ""), String(b.password ?? ""), clientIp(req));
  await createSession(headers, user.id);
  return { ok: true };
};

export const logoutHandler: PublicHandler = async ({ req, headers }) => {
  await destroySession(req, headers);
  return { ok: true };
};

/** PATCH /api/me: the person's own display name. */
export const profileHandler: Handler = async ({ user, json }) => {
  await changeName(user.id, String((await json()).name ?? ""));
  return { ok: true };
};

/** POST /api/auth/password: needs the current password. */
export const passwordHandler: Handler = async ({ user, json }) => {
  const b = await json();
  await changePassword(user.email, String(b.current ?? ""), String(b.password ?? ""));
  return { ok: true };
};
