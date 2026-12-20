// Library endpoints (per user; accounts are only a tag on a message).
import "server-only";
import { z } from "zod";
import { must, parseBody, type Handler } from "../../lib/http.ts";
import * as q from "./queries.ts";
import { recordEvent, requireAccountAccess, requirePermission } from "../accounts/service.ts";
import { importMessages, libraryOf, saveMessage } from "./service.ts";

const MessageBody = z.object({
  title: z.string().trim().min(1, "Give the message a title").max(120),
  text: z.string().max(5000).default(""),
  price: z.number().min(0).max(500).default(0),
  aiPricing: z.boolean().default(false),
  folderId: z.number().int().nullable().default(null),
  accountIds: z.array(z.string().max(80)).max(50).default([]),
});
const FolderBody = z.object({ name: z.string().trim().min(1, "Give the folder a name").max(60) });
const SettingsBody = z.object({ fallbackName: z.string().trim().min(1).max(30), capitalize: z.boolean() });
const ImportBody = z.object({
  folderId: z.number().int().nullable().default(null),
  rows: z.array(z.object({ title: z.string().trim().min(1).max(120), text: z.string().max(5000), price: z.number().min(0).max(500) })).min(1).max(500),
});

const idOf = (ctx: { params: Record<string, string> }, key: string) => must(/^\d{1,9}$/.test(ctx.params[key] ?? "") ? Number(ctx.params[key]) : null);
const libUser = (userId: number) => requirePermission(userId, "library.use"); // read and use
const libManage = (userId: number) => requirePermission(userId, "library.manage"); // add, change, delete
const logged = (owner: number, userId: number, what: string) => recordEvent(owner, userId, "library.changed", what);

export const libraryHandler: Handler = async ({ user }) => libraryOf(await libUser(user.id));

/** The owner's messages for one account, for the chat composer (an approved chatter has no library of their own). Messages with no account chosen are for every account. */
export const accountLibraryHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "library.use");
  const lib = await libraryOf(account.user_id);
  return { ...lib, messages: lib.messages.filter((m) => !m.accountIds.length || m.accountIds.includes(account.account_id)) };
};
export const addFolderHandler: Handler = async ({ user, json }) => {
  const owner = await libManage(user.id);
  const { name } = parseBody(FolderBody, await json());
  await q.addFolder(owner, name);
  await logged(owner, user.id, `added the library folder "${name.slice(0, 40)}"`);
  return { ok: true };
};
export const deleteFolderHandler: Handler = async (ctx) => {
  const owner = await libManage(ctx.user.id);
  await q.deleteFolder(owner, idOf(ctx, "id"));
  await logged(owner, ctx.user.id, "deleted a library folder");
  return { ok: true };
};
export const addMessageHandler: Handler = async ({ user, json }) => {
  const owner = await libManage(user.id);
  const body = parseBody(MessageBody, await json());
  await saveMessage(owner, null, body);
  await logged(owner, user.id, `added the library message "${body.title.slice(0, 40)}"`);
  return { ok: true };
};
export const updateMessageHandler: Handler = async (ctx) => {
  const owner = await libManage(ctx.user.id);
  const body = parseBody(MessageBody, await ctx.json());
  await saveMessage(owner, idOf(ctx, "id"), body);
  await logged(owner, ctx.user.id, `changed the library message "${body.title.slice(0, 40)}"`);
  return { ok: true };
};
export const deleteMessageHandler: Handler = async (ctx) => {
  const owner = await libManage(ctx.user.id);
  await q.deleteMessage(owner, idOf(ctx, "id"));
  await logged(owner, ctx.user.id, "deleted a library message");
  return { ok: true };
};
export const saveSettingsHandler: Handler = async ({ user, json }) => {
  const b = parseBody(SettingsBody, await json());
  const owner = await libManage(user.id);
  await q.saveSettings(owner, b.fallbackName, b.capitalize);
  await logged(owner, user.id, "changed the library name settings");
  return { ok: true };
};
export const importHandler: Handler = async ({ user, json }) => {
  const owner = await libManage(user.id);
  const imported = await importMessages(owner, parseBody(ImportBody, await json()));
  await logged(owner, user.id, `imported ${imported} message${imported === 1 ? "" : "s"} into the library`);
  return { ok: true, imported };
};
