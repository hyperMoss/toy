import "dotenv/config";
import { resolve } from "node:path";

import { settings, type Config } from "./settings.js";
export type { Config };
export function readConfig(): Config {
  const config = settings(process.env);
  return { ...config, database: resolve(config.database) };
}
