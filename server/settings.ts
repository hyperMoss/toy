export type Config = ReturnType<typeof settings> & {
  transcribe?: (audio: Buffer) => Promise<unknown>;
};
export function settings(env: Record<string, string | undefined>) {
  const integer = (name: string, fallback: number, min = 0) => {
    const n = Number(env[name] ?? fallback);
    if (!Number.isSafeInteger(n) || n < min) throw new Error(`Invalid ${name}`);
    return n;
  };
  return {
    host: env.HOST || "127.0.0.1",
    port: integer("PORT", 3000, 1),
    origin: env.APP_ORIGIN || "http://localhost:3000",
    database: env.DATABASE_PATH || "./data/atoms.sqlite",
    baseUrl: (env.MODEL_BASE_URL || "https://api.deepseek.com").replace(
      /\/$/,
      "",
    ),
    apiKey: env.MODEL_API_KEY || "",
    model: env.MODEL_NAME || "deepseek-flash",
    monthlyBudget: integer("MONTHLY_TOKEN_BUDGET", 0),
    outputTokens: integer("MAX_OUTPUT_TOKENS", 12000, 1),
    contextBytes: integer("MAX_CONTEXT_BYTES", 96000, 1000),
    timeout: integer("MODEL_TIMEOUT_MS", 120000, 100),
    auxDailyLimit: integer("AUX_DAILY_LIMIT", 60, 1),
    guestAuxDailyLimit: integer("GUEST_AUX_DAILY_LIMIT", 20, 1),
    auxConcurrency: integer("AUX_CONCURRENCY", 2, 1),
    guestDailyLimit: integer("GUEST_DAILY_RUN_LIMIT", 5, 1),
    jevBaseUrl: (env.JEV_BASE_URL || "").replace(/\/$/, ""),
    jevApiKey: env.JEV_API_KEY || "",
    jevModel: env.JEV_MODEL || "",
    jevTimeout: integer("JEV_TIMEOUT_MS", 6000, 500),
    asrBaseUrl: (env.ASR_BASE_URL || "").replace(/\/$/, ""),
    asrApiKey: env.ASR_API_KEY || "",
    asrModel: env.ASR_MODEL || "whisper-1",
    dailyLimit: integer("DAILY_RUN_LIMIT", 10, 1),
    concurrency: integer("GLOBAL_CONCURRENCY", 2, 1),
    enabled: env.GENERATION_ENABLED !== "false",
  };
}
