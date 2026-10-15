import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { Store, type Run } from "../server/db.js";
import type { ModelCall } from "../server/model.js";
import { prepareHtml, sourceHtml } from "../server/html.js";

const html = (title = "咖啡店") =>
  `<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;background:#fffaf0;color:#333}main{max-width:900px;margin:auto;padding:30px}h1{font-size:36px}</style></head><body><main><h1>${title}</h1><p>营业时间：待补充</p><button id="show">展开介绍</button><p id="details" hidden>温暖的咖啡空间</p></main><script>document.getElementById('show').addEventListener('click',()=>{document.getElementById('details').hidden=false})</script></body></html>`;
const delivered = (title = "咖啡店") => ({
  content: JSON.stringify({
    kind: "deliver",
    title,
    html: html(title),
    summary: `创建${title}`,
    requirements: "咖啡店介绍，营业时间待补充",
    assumptions: ["营业时间待补充"],
  }),
  usage: 120,
  truncated: false,
});
const origin = "http://localhost:3000";
async function setup(
  call: ModelCall = async () => delivered(),
  overrides = {},
) {
  const store = new Store(":memory:");
  const config = {
    ...readConfig(),
    origin,
    apiKey: "test-only",
    monthlyBudget: 2000000,
    dailyLimit: 10,
    timeout: 1000,
    ...overrides,
  };
  const context = createApp(config, call, store);
  const a = request.agent(context.app);
  const b = request.agent(context.app);
  await a
    .post("/api/login")
    .set("Origin", origin)
    .send({ code: store.invite() })
    .expect(200);
  await b
    .post("/api/login")
    .set("Origin", origin)
    .send({ code: store.invite() })
    .expect(200);
  return { ...context, a, b };
}
async function settle(store: Store, runId: string) {
  for (let i = 0; i < 100; i++) {
    const run = store.get<Run>("SELECT * FROM runs WHERE id=?", runId)!;
    if (
      !["accepted", "generating", "checking", "repairing", "stopping"].includes(
        run.status,
      )
    )
      return run;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("Task did not settle");
}
async function generate(
  ctx: Awaited<ReturnType<typeof setup>>,
  prompt = "生成咖啡店页面",
) {
  const response = await ctx.a
    .post("/api/runs")
    .set("Origin", origin)
    .send({ prompt, requestKey: randomUUID() })
    .expect(202);
  return settle(ctx.store, response.body.id);
}

test("authentication, CSRF, and private project isolation", async () => {
  const ctx = await setup();
  await request(ctx.app).get("/api/project").expect(401);
  await ctx.a
    .post("/api/runs")
    .send({ prompt: "test", requestKey: randomUUID() })
    .expect(403);
  await ctx.a
    .post("/api/runs")
    .set("Origin", "https://evil.example")
    .send({ prompt: "test", requestKey: randomUUID() })
    .expect(403);
  const run = await generate(ctx);
  assert.equal(run.status, "completed");
  const project = (await ctx.a.get("/api/project")).body;
  assert.equal((await ctx.b.get("/api/project")).body.versions.length, 0);
  const version = project.versions[0].id;
  await ctx.b.get(`/api/versions/${version}`).expect(404);
  await ctx.b.get(`/api/versions/${version}/download`).expect(404);
  await ctx.b
    .post(`/api/versions/${version}/restore`)
    .set("Origin", origin)
    .expect(404);
  await ctx.b.get(`/api/runs/${run.id}/events`).expect(404);
  await ctx.b
    .post(`/api/runs/${run.id}/stop`)
    .set("Origin", origin)
    .expect(404);
  ctx.store.db.close();
});
test("generating twice, restore without deleting history, then edit restored source", async () => {
  const seen: string[] = [];
  let i = 0;
  const ctx = await setup(async (messages) => {
    seen.push(messages[1].content);
    return delivered(`版本内容${++i}`);
  });
  await generate(ctx);
  const first = (await ctx.a.get("/api/project")).body.versions[0].id;
  await generate(ctx, "改成绿色");
  await ctx.a
    .post(`/api/versions/${first}/restore`)
    .set("Origin", origin)
    .expect(200);
  let project = (await ctx.a.get("/api/project")).body;
  assert.equal(project.versions.length, 3);
  assert.equal(project.project.title, "版本内容1");
  const restored = (
    await ctx.a.get(`/api/versions/${project.project.current_version}`)
  ).body;
  assert.match(restored.html, /版本内容1/);
  assert.equal(restored.restored_from, first);
  await generate(ctx, "修改标题");
  assert.match(JSON.parse(seen[2]).currentHtml, /版本内容1/);
  assert.doesNotMatch(JSON.parse(seen[2]).currentHtml, /http-equiv/);
  project = (await ctx.a.get("/api/project")).body;
  assert.equal(project.versions.length, 4);
  const download = await ctx.a
    .get(`/api/versions/${first}/download`)
    .expect(200);
  assert.match(download.headers["content-disposition"], /attachment/);
  assert.match(download.text, /版本内容1/);
  ctx.store.db.close();
});
test("request deduplication prevents a second paid call", async () => {
  let calls = 0;
  const ctx = await setup(async () => {
    calls++;
    return delivered();
  });
  const body = { prompt: "咖啡", requestKey: randomUUID() };
  const one = await ctx.a
    .post("/api/runs")
    .set("Origin", origin)
    .send(body)
    .expect(202);
  await settle(ctx.store, one.body.id);
  const two = await ctx.a
    .post("/api/runs")
    .set("Origin", origin)
    .send(body)
    .expect(202);
  assert.equal(one.body.id, two.body.id);
  assert.equal(calls, 1);
  ctx.store.db.close();
});
test("one automatic repair then failure preserves the current version", async () => {
  let calls = 0;
  const ctx = await setup(async () =>
    ++calls === 1
      ? delivered()
      : { content: "invalid JSON", truncated: false, usage: 30 },
  );
  await generate(ctx);
  const before = (await ctx.a.get("/api/project")).body.project.current_version;
  const run = await generate(ctx, "修改主题");
  assert.equal(run.status, "failed");
  assert.equal(calls, 3);
  const after = (await ctx.a.get("/api/project")).body;
  assert.equal(after.project.current_version, before);
  assert.equal(after.versions.length, 1);
  assert.equal(
    ctx.store.get<{ n: number }>("SELECT count(*) n FROM usage")!.n,
    3,
  );
  ctx.store.db.close();
});
test("clarify only once, then repair a repeated question into a deliverable", async () => {
  let calls = 0;
  const ctx = await setup(async () =>
    ++calls < 3
      ? {
          content: JSON.stringify({
            kind: "clarify",
            question: "你的品牌名是什么？",
          }),
          usage: 40,
          truncated: false,
        }
      : delivered("山间咖啡"),
  );
  assert.equal((await generate(ctx)).status, "awaiting_input");
  assert.equal((await generate(ctx, "山间咖啡")).status, "completed");
  assert.equal(calls, 3);
  ctx.store.db.close();
});
test("cancelled late responses never commit; active run blocks restore and concurrent submission", async () => {
  let finish: (() => void) | undefined;
  let calls = 0;
  const ctx = await setup(async () => {
    if (++calls > 1)
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    return delivered();
  });
  await generate(ctx);
  const version = (await ctx.a.get("/api/project")).body.versions[0].id;
  const run = await ctx.a
    .post("/api/runs")
    .set("Origin", origin)
    .send({ prompt: "变色", requestKey: randomUUID() })
    .expect(202);
  await new Promise((r) => setTimeout(r, 20));
  await ctx.a
    .post("/api/runs")
    .set("Origin", origin)
    .send({ prompt: "另一条", requestKey: randomUUID() })
    .expect(409);
  await ctx.a
    .post(`/api/versions/${version}/restore`)
    .set("Origin", origin)
    .expect(409);
  await ctx.a
    .post(`/api/runs/${run.body.id}/stop`)
    .set("Origin", origin)
    .expect(200);
  finish!();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await settle(ctx.store, run.body.id)).status, "cancelled");
  assert.equal((await ctx.a.get("/api/project")).body.versions.length, 1);
  ctx.store.db.close();
});
test("budget is reserved before provider call and unknown usage remains charged conservatively", async () => {
  let calls = 0;
  const ctx = await setup(async () => {
    calls++;
    throw new Error("网络连接异常");
  });
  assert.equal((await generate(ctx)).status, "failed");
  const usage = ctx.store.get<{
    reserved: number;
    actual: number | null;
    status: string;
  }>("SELECT * FROM usage")!;
  assert.ok(usage.reserved > 12000);
  assert.equal(usage.actual, null);
  assert.equal(usage.status, "unconfirmed");
  assert.equal(ctx.runner.budgetUsed(), usage.reserved);
  ctx.runner.config.monthlyBudget = usage.reserved;
  await ctx.a
    .post("/api/runs")
    .set("Origin", origin)
    .send({ prompt: "再次", requestKey: randomUUID() })
    .expect(429);
  assert.equal(calls, 1);
  ctx.store.db.close();
});
test("daily quota and disabled model fail before generation", async () => {
  const ctx = await setup(undefined, { dailyLimit: 1 });
  await generate(ctx);
  await ctx.a
    .post("/api/runs")
    .set("Origin", origin)
    .send({ prompt: "再次", requestKey: randomUUID() })
    .expect(429);
  ctx.runner.config.apiKey = "";
  assert.equal((await ctx.a.get("/api/project")).body.service.ready, false);
  await ctx.a
    .post("/api/runs")
    .set("Origin", origin)
    .send({ prompt: "再次", requestKey: randomUUID() })
    .expect(503);
  ctx.store.db.close();
});
test("timeout aborts provider and ends run, restart interrupts pending runs", async () => {
  const ctx = await setup(
    async (_messages, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("timeout"))),
      ),
    { timeout: 30 },
  );
  assert.equal((await generate(ctx)).status, "failed");
  ctx.store.exec("UPDATE runs SET status='generating'");
  ctx.store.interrupt();
  assert.equal(ctx.store.get<Run>("SELECT * FROM runs")!.status, "interrupted");
  ctx.store.db.close();
});
test("preview policy rejects external capabilities and keeps offline interactivity", () => {
  const prepared = prepareHtml(html());
  assert.match(prepared, /Content-Security-Policy/);
  assert.match(prepared, /connect-src 'none'/);
  assert.match(prepared, /addEventListener/);
  assert.doesNotMatch(sourceHtml(prepared), /http-equiv/);
  for (const unsafe of [
    '<iframe src="https://x.test"></iframe>',
    '<script src="https://x.test/s.js"></script>',
    "<form></form>",
    '<a href="javascript:alert(1)">x</a>',
    '<img src="https://x.test/i.png">',
    '<meta http-equiv="refresh" content="0;url=https://x.test">',
    '<button onclick="alert(1)">x</button>',
  ])
    assert.throws(() =>
      prepareHtml(html().replace("</body>", `${unsafe}</body>`)),
    );
});

test("projects, sessions and immutable snapshots persist across database reopen", async () => {
  const directory = mkdtempSync(join(tmpdir(), "toy-persistence-"));
  const path = join(directory, "state.sqlite");
  const config = {
    ...readConfig(),
    database: path,
    origin,
    apiKey: "test",
    monthlyBudget: 2000000,
  };
  let store = new Store(path);
  try {
    const code = store.invite();
    const first = createApp(config, async () => delivered(), store);
    const login = await request(first.app)
      .post("/api/login")
      .set("Origin", origin)
      .send({ code })
      .expect(200);
    const cookie = login.headers["set-cookie"][0].split(";")[0];
    const response = await request(first.app)
      .post("/api/runs")
      .set("Cookie", cookie)
      .set("Origin", origin)
      .send({ prompt: "咖啡店", requestKey: randomUUID() })
      .expect(202);
    await settle(store, response.body.id);
    store.db.close();
    store = new Store(path);
    const second = createApp(config, async () => delivered(), store);
    const restored = await request(second.app)
      .get("/api/project")
      .set("Cookie", cookie)
      .expect(200);
    assert.equal(restored.body.versions.length, 1);
    assert.equal(restored.body.messages.length, 2);
    const page = await request(second.app)
      .get(`/api/versions/${restored.body.project.current_version}`)
      .set("Cookie", cookie)
      .expect(200);
    assert.match(page.body.html, /咖啡店/);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
