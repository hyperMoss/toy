import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { Store, type Run } from "../server/db.js";
import { modelCall, type ModelCall } from "../server/model.js";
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
// Bind the exact loopback address Supertest connects to and reuse it for each test.
const listeners: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const listener of listeners.splice(0)) listener.close();
});
async function listen(app: ReturnType<typeof createApp>["app"]) {
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  listeners.push(server);
  return server;
}
async function setup(
  call: ModelCall = async () => delivered(),
  overrides = {},
) {
  const store = new Store(":memory:");
  const config = {
    ...readConfig(),
    jevBaseUrl: "",
    asrBaseUrl: "",
    origin,
    apiKey: "test-only",
    monthlyBudget: 2000000,
    dailyLimit: 10,
    timeout: 1000,
    ...overrides,
  };
  const context = createApp(config, call, store);
  const server = await listen(context.app);
  const a = request.agent(server);
  const b = request.agent(server);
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
  return { ...context, a, b, server };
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
  await request(ctx.server).get("/api/project").expect(401);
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
  assert.match(run.error ?? "", /结构化内容无法解析/);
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
    const login = await request(await listen(first.app))
      .post("/api/login")
      .set("Origin", origin)
      .send({ code })
      .expect(200);
    const cookie = login.headers["set-cookie"][0].split(";")[0];
    const response = await request(await listen(first.app))
      .post("/api/runs")
      .set("Cookie", cookie)
      .set("Origin", origin)
      .send({ prompt: "咖啡店", requestKey: randomUUID() })
      .expect(202);
    await settle(store, response.body.id);
    store.db.close();
    store = new Store(path);
    const second = createApp(config, async () => delivered(), store);
    const restored = await request(await listen(second.app))
      .get("/api/project")
      .set("Cookie", cookie)
      .expect(200);
    assert.equal(restored.body.versions.length, 1);
    assert.equal(restored.body.messages.length, 2);
    const page = await request(await listen(second.app))
      .get(`/api/versions/${restored.body.project.current_version}`)
      .set("Cookie", cookie)
      .expect(200);
    assert.match(page.body.html, /咖啡店/);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

import { decideWithJev } from "../server/jev.js";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  verifyGeneratedAppHtml,
  renderAppBundleHtml,
  createDefaultJobTrackerDefinition,
  createDefaultSampleRecords,
  verifyAppDefinition,
  createRuleFromAction,
} from "../shared/appModel.js";
type Context = Awaited<ReturnType<typeof setup>>;
function post(a: Context["a"], path: string, data = {}) {
  return a
    .post("/api/" + path)
    .set("Origin", origin)
    .send(data);
}
async function advance(c: Context, branch: string, prompt: string) {
  const { body } = await post(c.a, "workflow/branches/" + branch + "/advance", {
    prompt,
    requestKey: randomUUID(),
  }).expect(202);
  return settle(c.store, body.runId);
}
async function tree(c: Context) {
  return (await c.a.get("/api/workflow/tree")).body;
}
test("branch clarification is isolated, repaired once and reset after delivery", async () => {
  const seen: boolean[] = [];
  const c = await setup(async (msgs) => {
    seen.push(JSON.parse(msgs[1].content).alreadyClarified);
    return msgs.length > 2
      ? delivered()
      : {
          content: JSON.stringify({ kind: "clarify", question: "什么颜色？" }),
          truncated: false,
        };
  });
  const a = (await tree(c)).branches[0].id;
  assert.equal((await advance(c, a, "网页")).status, "awaiting_input");
  const { body: b } = await post(c.a, "workflow/branches", {
    name: "B",
    sourceNodeId: (await tree(c)).branches[0].head_node_id,
  }).expect(201);
  assert.equal(
    (await advance(c, b.branchId, "新网页")).status,
    "awaiting_input",
  );
  assert.equal((await advance(c, a, "红")).status, "completed");
  assert.equal((await advance(c, a, "再改")).status, "awaiting_input");
  assert.deepEqual(seen, [false, false, true, true, false]);
});
test("restore forks v1, leaves v2 on original branch and invalidates stale adoption", async () => {
  const inputs: string[] = [];
  const c = await setup(async (msgs) => {
    inputs.push(JSON.parse(msgs[1].content).currentHtml);
    return delivered("作品" + inputs.length);
  });
  const branch = (await tree(c)).branches[0].id;
  const versions: string[] = [];
  for (let i = 0; i < 2; i++) {
    await advance(c, branch, "生成" + i);
    const v = (await tree(c)).branches[0].candidate_version_id;
    versions.push(v);
    await post(c.a, "workflow/versions/" + v + "/adopt", {
      expectedBaselineRevision: i,
    }).expect(200);
  }
  const { body: r } = await post(
    c.a,
    "versions/" + versions[0] + "/restore",
  ).expect(200);
  assert.equal(r.baselineRevision, 3);
  const history = (await c.a.get("/api/project")).body.versions;
  assert.equal(history.length, 3);
  for (const v of history) assert.ok(v.adopted_at);
  await post(c.a, "workflow/versions/" + versions[1] + "/adopt", {
    expectedBaselineRevision: 2,
  }).expect(409);
  await advance(c, r.branchId, "继续");
  assert.match(inputs[2], /作品1/);
  assert.equal((await tree(c)).branches[0].candidate_version_id, versions[1]);
});
test("bounded Chinese choices, negation, direct selection and ambiguity", async () => {
  for (const [text, choice] of Object.entries({
    求职进度管理: "kanban",
    职位列表: "table",
    咖啡店官网: "showcase_html",
    不想做看板: "no_match",
    今天天气: "no_match",
    这里: "clarify",
    这次先试试: "try_once",
    先别保存规则: "try_once",
    撤销: "undo_action",
    "手机上用列表，刚才的规则保留": "layout_change",
    切回看板: "layout_change",
    以后进入面试就提醒我: "create_rule",
  })) {
    assert.equal((await decideWithJev({ text })).selectedId, choice, text);
  }
  assert.equal(
    (await decideWithJev({ text: "不是已投递，改成面试" })).targetStatus,
    "面试",
  );
  assert.equal(
    (await decideWithJev({ text: "不对，是Offer" })).targetStatus,
    "Offer",
  );
  assert.equal(
    (await decideWithJev({ text: "这里", selectedStatus: "面试" })).source,
    "direct_selection",
  );
  assert.equal(
    (
      await decideWithJev(
        { text: "改这个", selectedRecordId: "r" },
        { recordTitle: "星野工作室", recordStatus: "面试" },
      )
    ).ambiguous,
    true,
  );
});
async function state(a: Context["a"]) {
  return (await a.get("/api/app/state").expect(200)).body;
}
function move(
  a: Context["a"],
  rid: string,
  status: string,
  viewMode = "kanban",
) {
  return a
    .patch("/api/app/records/" + rid + "/status")
    .set("Origin", origin)
    .send({ status, viewMode })
    .expect(200);
}
async function confirm(a: Context["a"]) {
  const w = await state(a);
  const rid = w.records[0].id;
  await move(a, rid, "面试");
  assert.equal(
    (await post(a, "jev/decide", { text: "这里" })).body.decision.targetStatus,
    "面试",
  );
  const speech = {
    text: "以后进到这里，就加一条准备任务",
    utteranceId: randomUUID(),
  };
  const proposal = (await post(a, "jev/decide", speech).expect(200)).body;
  assert.equal(proposal.pendingRule.trigger.toStatus, "面试");
  assert.equal((await state(a)).definition.rules.length, 0);
  const body = { generateCandidate: false, requestKey: randomUUID() };
  const result = (await post(a, "app/rules/confirm", body).expect(200)).body;
  assert.equal(result.verification.passed, true);
  assert.deepEqual((await post(a, "app/rules/confirm", body)).body, result);
  assert.deepEqual((await post(a, "jev/decide", speech)).body, proposal);
  assert.equal((await state(a)).pendingRule, null);
  return w;
}
test("guests have separate quotas, drafts, records, tasks and versions", async () => {
  const c = await setup(undefined, { guestDailyLimit: 1 });
  const { a, b } = c;
  await a.post("/api/guest").expect(403);
  for (const agent of [a, b]) {
    await post(agent, "guest").expect(200);
    const { body } = await agent.get("/api/project");
    assert.equal(body.project.isGuest, true);
    assert.equal(body.service.dailyLimit, 1);
  }
  const w = await confirm(a);
  const rid = w.records[1].id;
  const t = (await move(a, rid, "面试")).body.createdTasks[0];
  await generate(c);
  const v = (await a.get("/api/project")).body.versions[0];
  await post(a, "runs", { prompt: "继续", requestKey: randomUUID() }).expect(
    429,
  );
  await b.get("/api/versions/" + v.id).expect(404);
  await b.get("/api/app/state?branchId=" + w.branchId).expect(404);
  await post(b, "app/rules/cancel", { branchId: w.branchId }).expect(404);
  await post(b, "app/branches/" + w.branchId + "/generate", {
    requestKey: randomUUID(),
  }).expect(404);
  await b
    .patch("/api/app/records/" + rid + "/status")
    .set("Origin", origin)
    .send({ status: "面试" })
    .expect(404);
  await b
    .patch("/api/app/tasks/" + t.id)
    .set("Origin", origin)
    .send({ completed: true })
    .expect(404);
  assert.equal((await state(b)).tasks.length, 0);
  assert.equal((await b.get("/api/project")).body.service.dailyRemaining, 1);
});
test("status rules, task suppression, undo and layout persist across reopen", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "toy-app-")),
    path = join(dir, "test.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { ...readConfig(), origin, jevBaseUrl: "" };
  const store = new Store(path),
    a = request.agent(await listen(createApp(config, undefined, store).app));
  const code = store.invite();
  await post(a, "login", { code }).expect(200);
  const w = await confirm(a),
    rid = w.records[1].id;
  const first = (await move(a, rid, "面试")).body;
  assert.equal(first.createdTasks.length, 1);
  await post(a, "app/actions/" + first.action.id + "/undo").expect(200);
  assert.equal((await state(a)).tasks.length, 0);
  assert.equal((await state(a)).records[1].status, "待投递");
  const second = (await move(a, rid, "面试", "table")).body;
  assert.equal(second.createdTasks[0].title, first.createdTasks[0].title);
  assert.equal((await move(a, rid, "Offer")).body.createdTasks.length, 0);
  assert.equal((await move(a, rid, "面试")).body.createdTasks.length, 0);
  const before = await state(a);
  const layout = (await post(a, "app/layout", { mobile: "table" }).expect(200))
    .body;
  assert.equal(layout.verification.passed, true);
  assert.deepEqual(layout.definition.rules, before.definition.rules);
  store.db.close();
  const reopened = new Store(path),
    b = request.agent(await listen(createApp(config, undefined, reopened).app));
  await post(b, "login", { code }).expect(200);
  const after = await state(b);
  assert.equal(after.definition.views.mobile, "table");
  assert.deepEqual(after.records, before.records);
  assert.deepEqual(after.tasks, before.tasks);
  reopened.db.close();
});
test("HTTP model repair, app bundle verification, adoption, layout and restore preserve live data", async (t) => {
  let calls = 0;
  const provider = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const ctx = JSON.parse(JSON.parse(raw).messages[1].content);
    const appDefinition = ctx.draftDefinition;
    if (++calls === 1) appDefinition.rules = [];
    const content = JSON.stringify({
      kind: "deliver_app",
      appDefinition,
      title: appDefinition.name,
      summary: "应用",
      requirements: "管理职位",
      assumptions: [],
    });
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ message: { content }, finish_reason: "stop" }],
        usage: { total_tokens: 100 },
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => {
    provider.close();
  });
  const address = provider.address();
  assert.ok(address && typeof address === "object");
  const config = {
    ...readConfig(),
    jevBaseUrl: "",
    asrBaseUrl: "",
    origin,
    baseUrl: "http://127.0.0.1:" + address.port,
    apiKey: "fixture",
    monthlyBudget: 2000000,
  };
  const store = new Store(":memory:"),
    a = request.agent(await listen(createApp(config, undefined, store).app));
  await post(a, "login", { code: store.invite() });
  const w = await confirm(a);
  await move(a, w.records[1].id, "面试");
  const before = await state(a);
  const path = "app/branches/" + w.branchId + "/generate",
    body = { requestKey: randomUUID() };
  const run = (await post(a, path, body).expect(202)).body;
  assert.deepEqual((await post(a, path, body)).body, run);
  assert.equal((await settle(store, run.runId)).status, "completed");
  assert.equal(calls, 2);
  const v = (await a.get("/api/project")).body.versions[0];
  const version = (await a.get("/api/versions/" + v.id)).body;
  assert.equal(version.app_mode, "app");
  assert.equal(JSON.parse(version.verification_report).checks.length, 4);
  assert.equal(
    verifyGeneratedAppHtml(
      prepareHtml(sourceHtml(version.html)),
      before.definition,
    ).ok,
    true,
  );
  assert.ok(version.html.includes(before.definition.rules[0].id));
  await post(a, "workflow/versions/" + v.id + "/adopt", {
    expectedBaselineRevision: 0,
  }).expect(200);
  assert.deepEqual((await state(a)).activeAdoptedDefinition, before.definition);
  const layout = (await post(a, "app/layout", { desktop: "table" }).expect(200))
    .body;
  assert.equal(layout.adopted, true);
  assert.equal(layout.baselineRevision, 2);
  const restore = (await post(a, "versions/" + v.id + "/restore").expect(200))
    .body;
  const after = (await a.get("/api/app/state?branchId=" + restore.branchId))
    .body;
  assert.deepEqual(after.definition, before.definition);
  assert.deepEqual(after.tasks, before.tasks);
  assert.deepEqual(after.records, before.records);
});
test("offline JSON escapes script boundaries and verification detects broken rules", () => {
  const d = createDefaultJobTrackerDefinition();
  d.name = "</script><input>";
  const html = prepareHtml(
    renderAppBundleHtml(d, createDefaultSampleRecords()),
  );
  assert.ok(verifyGeneratedAppHtml(html, d).ok);
  assert.equal(
    verifyGeneratedAppHtml(html.replace("toy-app-definition", "missing"), d).ok,
    false,
  );
  d.rules = [
    createRuleFromAction({
      record_title: "示例",
      old_value: "待投递",
      new_value: "不存在",
    }).rule,
  ];
  assert.equal(verifyAppDefinition(d).passed, false);
});
test("unconfigured ASR accepts raw audio and returns a clear fallback", async () => {
  const { a } = await setup(undefined, { asrBaseUrl: "", asrApiKey: "" });
  const r = await a
    .post("/api/asr/transcribe")
    .set("Origin", origin)
    .type("audio/webm")
    .send(Buffer.from("audio"))
    .expect(503);
  assert.match(r.body.error, /尚未配置语音转写服务/);
});

import { runInNewContext } from "node:vm";
test("prepared offline script switches views and runs the same automation on clicks", () => {
  const d = createDefaultJobTrackerDefinition();
  d.rules = [
    createRuleFromAction({
      record_title: "星野工作室",
      old_value: "已投递",
      new_value: "面试",
    }).rule,
  ];
  const html = prepareHtml(
    renderAppBundleHtml(d, createDefaultSampleRecords()),
  );
  class Element {
    children: Element[] = [];
    textContent = "";
    click?: () => void;
    constructor(public tag: string) {}
    append(e: Element) {
      this.children.push(e);
    }
    replaceChildren() {
      this.children = [];
    }
    addEventListener(type: string, fn: () => void) {
      assert.equal(type, "click");
      this.click = fn;
    }
    find(text: string): Element | undefined {
      if (this.textContent.includes(text)) return this;
      for (const el of this.children) {
        const hit = el.find(text);
        if (hit) return hit;
      }
    }
  }
  const main = new Element("main"),
    nav = new Element("nav");
  const document = {
    createElement: (tag: string) => new Element(tag),
    querySelector: (name: string) =>
      name === "main" ? main : name === "nav" ? nav : new Element(name),
    getElementById: () => ({
      textContent: html.match(
        /id="toy-app-definition">([\s\S]*?)<\/script>/,
      )![1],
    }),
  };
  runInNewContext(
    html.match(/<script>([\s\S]*?)<\/script>/)![1],
    { document, innerWidth: 900 },
    { timeout: 1000 },
  );
  nav.find("列表")!.click!();
  assert.equal(main.children[0].tag, "table");
  main.find("面试")!.click!();
  assert.ok(main.find("准备青禾数据的面试"));
  nav.find("看板")!.click!();
  assert.ok(main.find("准备青禾数据的面试"));
});

test("remote choices are pruned, invalid choices fall back, direct references skip HTTP", async (t) => {
  let calls = 0;
  const provider = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { candidates } = JSON.parse(JSON.parse(raw).messages[1].content);
    assert.deepEqual(candidates, ["kanban", "table", "no_match"]);
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                selectedId: ++calls === 1 ? "showcase_html" : "table",
              }),
            },
          },
        ],
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => {
    provider.close();
  });
  const address = provider.address();
  assert.ok(address && typeof address === "object");
  const cfg = {
    ...readConfig(),
    jevBaseUrl: "http://127.0.0.1:" + address.port,
    jevApiKey: "fixture",
    jevModel: "fixture",
  };
  assert.equal(
    (await decideWithJev({ text: "求职管理" }, {}, cfg)).source,
    "local_bounded",
  );
  assert.equal(
    (await decideWithJev({ text: "求职管理" }, {}, cfg)).selectedId,
    "table",
  );
  assert.equal(
    (await decideWithJev({ text: "这里", selectedStatus: "面试" }, {}, cfg))
      .source,
    "direct_selection",
  );
  assert.equal(calls, 2);
});
test("guest rate limits cover trailing slashes and empty workspaces stay empty", async () => {
  const { a, store } = await setup();
  const guest = (await post(a, "guest").expect(200)).body;
  assert.equal((await state(a)).records.length, 4);
  store.exec("DELETE FROM app_records WHERE project_id=?", guest.projectId);
  assert.equal((await state(a)).records.length, 0);
  for (let i = 1; i < 10; i++) await post(a, "guest/").expect(200);
  await post(a, "guest").expect(429);
});

test("Jev recommendations, correction, draft cancellation and explicit business undo stay separate", async () => {
  const { a } = await setup(undefined, { jevBaseUrl: "" });
  const decide = async (text: string) =>
    (await post(a, "jev/decide", { text }).expect(200)).body;
  for (const text of [
    "最近在投简历，想知道投到哪一步了",
    "想看每个岗位到哪一步",
  ]) {
    const { decision } = await decide(text);
    assert.equal(decision.selectedId, "kanban");
    assert.deepEqual(decision.options, ["kanban", "table"]);
  }
  for (const text of [
    "手机上用列表，刚才的规则保留",
    "手机上用看板，不对，是列表",
  ]) {
    const { decision: d } = await decide(text);
    assert.deepEqual(
      [d.selectedId, d.viewportScope, d.targetView, d.preserveRules],
      ["layout_change", "mobile", "table", true],
    );
  }
  const w = await confirm(a);
  const {
    body: { action },
  } = await move(a, w.records[1].id, "面试");
  const proposal = await decide("以后进到这里，就加一条面试准备任务");
  assert.equal(proposal.decision.selectedId, "create_rule");
  assert.equal(proposal.decision.targetStatus, "面试");
  const before = await state(a);
  for (const text of [
    "不要换成列表",
    "不想切回看板",
    "别换列表",
    "别撤销",
    "不是这个",
    "不要创建任务",
  ]) {
    const { decision, stateHint } = await decide(text);
    assert.equal(decision.selectedId, "no_match");
    if (/列表|看板/.test(text))
      assert.deepEqual(decision.options, ["kanban", "table"]);
    assert.equal(stateHint.undoActionId, undefined);
    assert.deepEqual(await state(a), before);
  }
  for (const text of ["取消", "撤销草稿", "取消规则"]) {
    const d = await decide(text);
    assert.equal(d.decision.selectedId, "undo_draft");
    assert.equal(d.stateHint.undoActionId, undefined);
    assert.equal((await state(a)).pendingRule, null);
  }
  for (const text of ["撤销", "撤回", "刚才不算", "退回上一步", "还原"]) {
    const d = await decide(text);
    assert.equal(d.decision.selectedId, "undo_action");
    assert.equal(d.stateHint.undoActionId, action.id);
  }
});
test("record creation rejects unknown statuses and foreign branches", async () => {
  const { a, b } = await setup();
  const w = await state(a);
  await post(a, "app/records", {
    title: "测试",
    status: "未知",
    branchId: w.branchId,
  }).expect(400);
  await post(a, "app/records", {
    title: "测试",
    status: "面试",
    branchId: (await state(b)).branchId,
  }).expect(404);
  assert.deepEqual(await state(a), w);
});
test("layout changes respect branch ownership and compare the fresh revision", async () => {
  const { a } = await setup();
  const branchId = (await state(a)).branchId;
  const v = (
    await post(a, "app/layout", { branchId, mobile: "table" }).expect(200)
  ).body.version;
  await post(a, "workflow/versions/" + v.id + "/adopt", {
    expectedBaselineRevision: 0,
  }).expect(200);
  const b = (await post(a, "workflow/branches", { name: "B" }).expect(201))
    .body;
  const other = (
    await post(a, "app/layout", {
      branchId: b.branchId,
      desktop: "table",
      expectedBaselineRevision: 0,
    }).expect(200)
  ).body;
  assert.equal(other.adopted, false);
  assert.equal(other.version.adopted_at, null);
  assert.equal(other.baselineRevision, 1);
  await post(a, "app/layout", {
    branchId,
    desktop: "table",
    expectedBaselineRevision: 0,
  }).expect(409);
  const snap = (await a.get("/api/project")).body;
  assert.equal(snap.project.current_version, v.id);
  assert.equal(snap.versions.length, 2);
  const live = (
    await post(a, "app/layout", {
      branchId,
      desktop: "table",
      expectedBaselineRevision: 1,
    }).expect(200)
  ).body;
  assert.ok(live.version.adopted_at);
  assert.equal(live.baselineRevision, 2);
});
test("app_codegen allows one clarification and repairs a repeated question", async () => {
  const seen: boolean[] = [];
  const c = await setup(async (msgs) => {
    const ctx = JSON.parse(msgs[1].content);
    seen.push(ctx.alreadyClarified);
    return {
      truncated: false,
      content: JSON.stringify(
        msgs.length > 2
          ? {
              kind: "deliver_app",
              title: "求职",
              summary: "应用",
              requirements: "求职",
              assumptions: [],
              appDefinition: ctx.draftDefinition,
            }
          : { kind: "clarify", question: "需要什么颜色？" },
      ),
    };
  });
  const path = "app/branches/" + (await state(c.a)).branchId + "/generate";
  for (const status of ["awaiting_input", "completed"]) {
    const { body } = await post(c.a, path, {
      prompt: "生成应用",
      requestKey: randomUUID(),
    }).expect(202);
    assert.equal((await settle(c.store, body.runId)).status, status);
  }
  assert.deepEqual(seen, [false, true, true]);
});
function audio(a: Context["a"], size = 5) {
  return a
    .post("/api/asr/transcribe")
    .set("Origin", origin)
    .type("audio/webm")
    .send(Buffer.alloc(size));
}
test("ASR preserves payload-too-large status before contacting a provider", async () => {
  const { a } = await setup();
  await audio(a, 2 * 1024 * 1024 + 1).expect(413, {
    error: "上传内容过大，请缩短录音或减小输入体积。",
  });
});
test("remote Jev and ASR share reservations, concurrency and daily limits while local decisions remain available", async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    started = new Promise<void>((resolve) => (entered = resolve));
  let calls = 0;
  const provider = createServer(async (req, res) => {
    req.resume();
    if (++calls === 1) {
      entered();
      await gate;
    }
    if (calls === 3) {
      res.writeHead(500).end();
      return;
    }
    res.end(
      JSON.stringify(
        req.url === "/audio/transcriptions"
          ? { text: "转写" }
          : { choices: [{ message: { content: '{"selectedId":"kanban"}' } }] },
      ),
    );
  });
  listeners.push(provider);
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const addr = provider.address();
  assert.ok(addr && typeof addr === "object");
  const url = "http://127.0.0.1:" + addr.port;
  const { a, b, store } = await setup(undefined, {
    jevBaseUrl: url,
    jevApiKey: "test",
    jevModel: "test",
    asrBaseUrl: url,
    asrApiKey: "test",
    auxDailyLimit: 2,
    guestAuxDailyLimit: 1,
    auxConcurrency: 1,
  });
  const remote = (client: Context["a"]) =>
    post(client, "jev/decide", { text: "求职进度" });
  const first = remote(a)
    .expect(200)
    .then((r) => r.body);
  await started;
  try {
    assert.equal(
      store.get<{ status: string }>("SELECT status FROM aux_usage")?.status,
      "reserved",
    );
    await audio(b).expect(429);
  } finally {
    release();
  }
  assert.equal((await first).decision.source, "remote");
  await audio(a).expect(200, { text: "转写" });
  await remote(a).expect(429);
  await audio(a).expect(429);
  await post(a, "jev/decide", { text: "别换列表" }).expect(200);
  await post(b, "guest").expect(200);
  await audio(b).expect(502);
  await remote(b).expect(429);
  assert.equal(calls, 3);
  assert.deepEqual(
    store
      .all<{ status: string }>("SELECT status FROM aux_usage ORDER BY rowid")
      .map((x) => x.status),
    ["settled", "settled", "failed"],
  );
});
test("short window limits are shared across endpoints and isolated by project", async () => {
  const { a, b } = await setup();
  for (let i = 0; i < 60; i++)
    await post(a, "jev/decide", { text: "别换列表" }).expect(200);
  await audio(a).expect(429);
  await post(a, "jev/decide", { text: "别换列表" }).expect(429);
  await post(b, "jev/decide", { text: "别换列表" }).expect(200);
});

test("Groq-compatible ASR forwards the model and audio and preserves throttling", async () => {
  const requests: { path?: string; auth?: string; body: string }[] = [];
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, auth: req.headers.authorization, body });
    if (requests.length > 1) res.writeHead(429).end("private upstream detail");
    else res.end(JSON.stringify({ text: "切换到列表" }));
  });
  listeners.push(provider);
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const addr = provider.address();
  assert.ok(addr && typeof addr === "object");
  const { a } = await setup(undefined, {
    asrBaseUrl: "http://127.0.0.1:" + addr.port + "/openai/v1",
    asrApiKey: "test",
    asrModel: "whisper-large-v3-turbo",
  });
  await audio(a).expect(200, { text: "切换到列表" });
  assert.equal(requests[0].path, "/openai/v1/audio/transcriptions");
  assert.equal(requests[0].auth, "Bearer test");
  assert.match(requests[0].body, /name="file"; filename="speech\./);
  assert.match(requests[0].body, /name="model"\r\n\r\nwhisper-large-v3-turbo/);
  await audio(a).expect(429, { error: "语音转写服务限流，请稍后重试。" });
});

test("modelCall streams SSE chunks including split UTF-8, usage, and length truncation", async () => {
  let mode: "stop" | "length" = "stop";
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const reqJson = JSON.parse(body);
    assert.equal(reqJson.stream, true);
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    const part1 = Buffer.from(
      'data: {"choices":[{"delta":{"content":"{\\"name\\":\\"青',
      "utf8",
    );
    const part2 = Buffer.from(
      `岚\\"}"}}]}\r\nid: 0\r\n\r\ndata: {"choices":[{"delta":{},"finish_reason":"${mode}"}],"usage":{"total_tokens":42}}\r\n\r\ndata: [DONE]\r\n\r\n`,
      "utf8",
    );
    // Split mid-UTF-8 character ("青" = E9 9D 92).
    const splitAt = part1.length - 1;
    res.write(part1.subarray(0, splitAt));
    res.write(Buffer.concat([part1.subarray(splitAt), part2]));
    res.end();
  });
  listeners.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const call = modelCall({
    ...readConfig(),
    baseUrl: `http://127.0.0.1:${addr.port}`,
    apiKey: "test-only",
    model: "test-stream",
  });
  const ok = await call(
    [{ role: "user", content: "hi" }],
    new AbortController().signal,
  );
  assert.deepEqual(ok, {
    content: '{"name":"青岚"}',
    truncated: false,
    usage: 42,
  });
  mode = "length";
  const truncated = await call(
    [{ role: "user", content: "hi" }],
    new AbortController().signal,
  );
  assert.equal(truncated.truncated, true);
});

test("game creation offers only interactive HTML without changing tracker state", async () => {
  for (const text of [
    "做个2048游戏",
    "做个原创数字合并游戏，每次点击自动计分",
    "做个小游戏，手机上用列表展示分数",
  ]) {
    const result = await decideWithJev({ text });
    assert.deepEqual(result, {
      selectedId: "interactive_html",
      source: "local_bounded",
      options: ["interactive_html"],
    });
  }
  assert.equal(
    (await decideWithJev({ text: "游戏公司职位列表" })).selectedId,
    "table",
  );
  assert.equal(
    (await decideWithJev({ text: "不要做游戏" })).selectedId,
    "no_match",
  );
});

test("confirmed plans reach full generation and edits retain the chosen brief", async () => {
  const prompt = "【新建已确认】\n做个原创数字合并游戏\n方案：滑动方阵";
  const contexts: any[] = [];
  const c = await setup(async (messages) => {
    contexts.push(JSON.parse(messages[1].content));
    return delivered("方阵");
  });
  assert.equal((await generate(c, prompt)).status, "completed");
  assert.equal((await generate(c, "把背景换成深蓝")).status, "completed");
  assert.equal(contexts[0].request, prompt);
  assert.equal(contexts[1].requirements, prompt);
  assert.match(contexts[1].currentHtml, /方阵/);
  c.store.db.close();
});

test("HTML rejection identifies a forbidden attribute without exposing model output", async () => {
  const c = await setup(async () => {
    const r = delivered();
    r.content = r.content.replace("<body>", "<body onprivate-marker='x'>");
    return r;
  });
  const result = await generate(c);
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /禁用属性/);
  assert.doesNotMatch(result.error ?? "", /private-marker/);
  c.store.db.close();
});

test("a storage failure never triggers a second paid model request", async () => {
  let calls = 0;
  const c = await setup(async () => {
    calls++;
    return delivered();
  });
  c.store.db.exec(
    "CREATE TRIGGER fail_save BEFORE INSERT ON versions BEGIN SELECT RAISE(ABORT, 'private-marker'); END",
  );
  const run = await generate(c);
  assert.equal(calls, 1);
  assert.equal(run.status, "failed");
  assert.match(run.error ?? "", /保存结果失败/);
  assert.doesNotMatch(run.error ?? "", /private-marker/);
  c.store.db.close();
});

test("research validates branch and rejects free text before reserving quota", async () => {
  const c = await setup();
  const branchId = (await c.a.get("/api/workflow/tree")).body.branches[0].id;
  const data = { branchId, topic: "merge", tags: ["滑动"] };
  await c.b
    .post("/api/jev/research")
    .set("Origin", origin)
    .send(data)
    .expect(404);
  await c.a
    .post("/api/jev/research")
    .set("Origin", origin)
    .send({ ...data, text: "private" })
    .expect(400);
  await c.a
    .post("/api/jev/research")
    .set("Origin", origin)
    .send({ ...data, tags: ["private"] })
    .expect(400);
  assert.equal(
    c.store.get<{ n: number }>("SELECT count(*) n FROM aux_usage")!.n,
    0,
  );
  c.store.db.close();
});
