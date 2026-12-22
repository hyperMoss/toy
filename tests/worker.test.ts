import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/db.js";
import { settings } from "../server/settings.js";
import { decideWithJev } from "../server/jev.js";
import { whisper } from "../server/worker.js";
import { fetchRouter } from "../server/fetchRouter.js";
import { mountApi } from "../server/api.js";

test("TypeSafe uses named System One choices and rejects out-of-scope answers", async (t) => {
  const config = settings({
    JEV_BASE_URL: "https://api.typesafe.ai/v1",
    JEV_API_KEY: "fixture",
    JEV_MODEL: "jev-fixture",
  });
  let choice = "table";
  const spy = t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, _init: RequestInit) =>
      Response.json({ answers: { view: { type: "choice", choice } } }),
  );
  const decide = () => decideWithJev({ text: "求职进度" }, {}, config);
  const decision = await decide();
  assert.equal(decision.source, "remote");
  assert.equal(decision.selectedId, "table");
  const [url, init] = spy.mock.calls[0].arguments;
  assert.equal(url, "https://api.typesafe.ai/v1/systemone");
  assert.ok(init);
  assert.equal(init.redirect, "manual");
  const body = JSON.parse(init.body as string);
  assert.equal(body.state, "求职进度");
  assert.equal(body.questions.view.type, "choice");
  assert.deepEqual(Object.keys(body.questions.view.criteria), [
    "kanban",
    "table",
    "no_match",
  ]);
  choice = "showcase_html";
  assert.equal((await decide()).source, "local_bounded");
});

test("Workers adapter checks trusted origin, audio size, Whisper input, and guest quotas", async (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  const { router, handle, json, raw } = fetchRouter();
  const calls: unknown[] = [];
  const ai = {
    run: async (...args: unknown[]) => {
      calls.push(args);
      return { text: "你好", segments: [] };
    },
  } as unknown as Parameters<typeof whisper>[0];
  mountApi(
    router,
    {
      ...settings({ GUEST_AUX_DAILY_LIMIT: "1" }),
      transcribe: (audio) => whisper(ai, audio),
    },
    db,
    json,
    raw,
    undefined,
    () => {},
  );
  const origin = "https://fixture.invalid";
  const post = (
    path: string,
    headers: Record<string, string> = {},
    body = "",
  ) =>
    handle(
      new Request(origin + "/api/" + path, {
        method: "POST",
        headers: { origin, ...headers },
        body,
      }),
    );
  assert.equal(
    (
      await post("guest", {
        origin: "https://evil.invalid",
        "x-atoms-origin": "https://evil.invalid",
      })
    ).status,
    403,
  );
  async function guest() {
    const header = (await post("guest")).headers.get("set-cookie")!;
    assert.match(header, /Secure/);
    return header.split(";")[0];
  }
  const audio = (cookie: string, data = "abc") =>
    post(
      "asr/transcribe",
      { cookie, "content-type": "audio/webm;codecs=opus" },
      data,
    );
  const a = await guest();
  assert.equal((await audio(a, "x".repeat(2097153))).status, 413);
  assert.deepEqual(await (await audio(a)).json(), { text: "你好" });
  assert.deepEqual(calls, [
    [
      "@cf/openai/whisper-large-v3-turbo",
      { audio: "YWJj", language: "zh", task: "transcribe" },
    ],
  ]);
  assert.equal((await audio(a)).status, 429);
  assert.equal((await audio(await guest())).status, 200);
  assert.equal(calls.length, 2);
});
