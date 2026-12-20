import "server-only";
import PgBoss from "pg-boss";
import { config } from "./config.ts";
import { singleton } from "./singleton.ts";

// Postgres-backed job queue (pg-boss). No Redis. Used by the always-on worker as the queue foundation.
const boss = () => singleton("pg-boss", () => new PgBoss(config.databaseUrl));
const state = singleton("pg-boss-state", () => ({ started: null as Promise<PgBoss> | null }));

/** Start pg-boss once per process (creates its tables). Safe to call again. */
export function startQueue(): Promise<PgBoss> {
  if (!state.started) {
    state.started = boss()
      .start()
      .catch((err: unknown) => {
        state.started = null;
        throw err;
      });
  }
  return state.started;
}

export async function stopQueue(): Promise<void> {
  if (!state.started) return;
  const b = await state.started.catch(() => null);
  state.started = null;
  if (b) await b.stop().catch(() => {});
}
