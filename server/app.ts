import express from "express";
import { resolve } from "node:path";
import { Store } from "./db.js";
import { mountApi } from "./api.js";
import type { Config } from "./config.js";
import type { ModelCall } from "./model.js";
export function createApp(
  config: Config,
  call?: ModelCall,
  store = new Store(config.database),
) {
  const app = express();
  app.disable("x-powered-by");
  const runner = mountApi(
    app,
    config,
    store,
    express.json({ limit: "32kb" }),
    express.raw({ type: "audio/*", limit: "2mb" }),
    call,
  );
  app.use(express.static(resolve("dist")));
  app.get("/", (_req, res) => res.sendFile(resolve("dist/index.html")));
  return { app, runner, store };
}
