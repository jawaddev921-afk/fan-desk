"use client";
import { createContext, useContext } from "react";
import type { FanDetail } from "@/app/api/_lib/views.ts";

/** `chats`: the chats opened since the inbox was opened, so going back to one shows it at once while it is read again. */
export const InboxContext = createContext<{ reload(): void; chats: Map<string, FanDetail> }>({ reload() {}, chats: new Map() });
/** Lets the open conversation tell the list to reload after something changed (a draft sent, a fan taken over, ...). */
export const useInbox = () => useContext(InboxContext);
