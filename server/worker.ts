import type {
  Ai,
  DurableObjectState,
  DurableObjectNamespace,
  Request as WorkerRequest,
} from "@cloudflare/workers-types";
import { Store, hash } from "./store.js";
import { settings, type Config } from "./settings.js";
import { mountApi } from "./api.js";
import { fetchRouter } from "./fetchRouter.js";

type Value = string | number | null;
class DurableStore extends Store {
  constructor(private storage: DurableObjectState["storage"]) {
    super();
    this.transaction(() => this.initialize());
  }
  protected schema(sql: string) {
    this.storage.sql.exec(sql);
  }
  get<T>(sql: string, ...args: Value[]) {
    return this.storage.sql.exec(sql, ...args).next().value as T | undefined;
  }
  all<T>(sql: string, ...args: Value[]) {
    return this.storage.sql.exec(sql, ...args).toArray() as T[];
  }
  exec(sql: string, ...args: Value[]) {
    return { changes: this.storage.sql.exec(sql, ...args).rowsWritten };
  }
  private inTransaction = false;
  transaction<T>(fn: () => T): T {
    if (this.inTransaction) return fn();
    this.inTransaction = true;
    try {
      return this.storage.transactionSync(fn);
    } finally {
      this.inTransaction = false;
    }
  }
}

interface Env {
  ATOMS: DurableObjectNamespace;
  AI?: Ai;
  INVITE_CODE?: string;
}
export function whisper(ai: Pick<Ai, "run">, audio: Buffer) {
  return ai.run("@cf/openai/whisper-large-v3-turbo", {
    audio: audio.toString("base64"),
    language: "zh",
    task: "transcribe",
  });
}
export class Atoms {
  private handle;
  constructor(state: DurableObjectState, env: Env) {
    const db = new DurableStore(state.storage);
    const config: Config = {
      ...settings(env as unknown as Record<string, string>),
      asrBaseUrl: "",
      asrApiKey: "",
    };
    const ai = env.AI;
    if (ai) config.transcribe = (audio) => whisper(ai, audio);
    db.transaction(() => {
      const code = env.INVITE_CODE?.trim();
      if (code && (code.length < 24 || code.length > 200))
        throw Error("Invalid INVITE_CODE length");
      db.exec(
        "UPDATE invites SET enabled=0 WHERE kind='invite' AND enabled=1 AND digest<>?",
        code ? hash(code) : "",
      );
      if (code) {
        if (!db.get("SELECT id FROM invites WHERE digest=?", hash(code)))
          db.invite(code);
        else
          db.exec(
            "UPDATE invites SET enabled=1 WHERE digest=? AND enabled=0",
            hash(code),
          );
      }
      db.exec("UPDATE aux_usage SET status='failed' WHERE status='reserved'");
    });
    const { router, handle, json, raw } = fetchRouter();
    mountApi(router, config, db, json, raw, undefined, (task) =>
      state.waitUntil(task),
    );
    this.handle = handle;
  }
  fetch(request: Request) {
    return this.handle(request);
  }
}
export default {
  fetch(request: WorkerRequest, env: Env) {
    // A single SQL database serializes global budget reservations and project writes.
    return env.ATOMS.get(env.ATOMS.idFromName("atoms-v1")).fetch(request);
  },
};
