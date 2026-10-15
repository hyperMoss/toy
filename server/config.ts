import "dotenv/config";
import { resolve } from "node:path";

export type Config = ReturnType<typeof readConfig>;
export function readConfig() {
  const integer = (name: string, fallback: number, min = 0) => {
    const n = Number(process.env[name] ?? fallback);
    if (!Number.isSafeInteger(n) || n < min) throw new Error(`Invalid ${name}`);
    return n;
  };
  return {
    host: process.env.HOST || "127.0.0.1",
    port: integer("PORT", 3000, 1),
    origin: process.env.APP_ORIGIN || "http://localhost:3000",
    database: resolve(process.env.DATABASE_PATH || "./data/atoms.sqlite"),
    baseUrl: (process.env.MODEL_BASE_URL || "https://api.deepseek.com").replace(
      /\/$/,
      "",
    ),
    apiKey: process.env.MODEL_API_KEY || "",
    model: process.env.MODEL_NAME || "deepseek-flash",
    monthlyBudget: integer("MONTHLY_TOKEN_BUDGET", 0),
    outputTokens: integer("MAX_OUTPUT_TOKENS", 12000, 1),
    contextBytes: integer("MAX_CONTEXT_BYTES", 96000, 1000),
    timeout: integer("MODEL_TIMEOUT_MS", 120000, 100),
    dailyLimit: integer("DAILY_RUN_LIMIT", 10, 1),
    concurrency: integer("GLOBAL_CONCURRENCY", 2, 1),
    enabled: process.env.GENERATION_ENABLED !== "false",
  };
}
