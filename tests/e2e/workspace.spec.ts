import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const click = (p: Page, name: string) => button(p, name).click();
async function guest(p: Page) {
  await p.goto("/");
  await click(p, "免注册立即体验");
  await expect(p.getByText("星野工作室", { exact: true })).toBeVisible();
}
async function send(p: Page, text: string) {
  const box = p.getByLabel("描述应用需求");
  await box.fill(text);
  await box.press("Enter");
}
const state = async (p: Page) => (await p.request.get("/api/app/state")).json();
const job = (p: Page, name: string) => p.getByRole("article", { name });
async function move(p: Page, name: string, s: string) {
  await job(p, name).getByRole("button", { name: s, exact: true }).click();
  await expect(job(p, name)).toContainText("· " + s);
}
const tasks = (p: Page) =>
  p.getByRole("region", { name: "准备任务" }).getByRole("checkbox");
test("guest workbench", async ({ page: p }) => {
  await guest(p);
  await send(p, "最近在投简历，想知道投到哪一步了");
  await expect(p.getByText(/本地快速决策 · 看板$/)).toBeVisible();
  await expect(p.getByText("示例", { exact: true })).toHaveCount(4);
  await click(p, "列表");
  await expect(p.locator(".jobs article")).toHaveCount(4);
  await click(p, "看板");
  await move(p, "星野工作室", "面试");
  await expect(p.getByText(/刚才把「星野工作室」/)).toBeVisible();
  await click(p, "撤销");
  await expect(job(p, "星野工作室")).toContainText("· 已投递");
  await move(p, "星野工作室", "面试");
  await send(p, "以后进到这里，就加一条面试准备任务");
  for (const t of ["会触发示例 ·", "不会触发示例", "仅对确认后的状态变动生效"])
    await expect(p.getByText(t, { exact: false }).first()).toBeVisible();
  await click(p, "确认并生成候选应用");
  await expect(p.getByText(/正在试用方案候选/)).toBeVisible();
  await expect(p.getByText(/^通过 ·/).first()).toBeVisible();
  await click(p, "查看生成代码");
  await expect(p.locator("pre")).toContainText("<html");
  await click(p, "查看生成代码");
  await move(p, "北极星科技", "面试");
  await expect(tasks(p)).toHaveCount(1);
  await move(p, "北极星科技", "已投递");
  await move(p, "北极星科技", "面试");
  await expect(tasks(p)).toHaveCount(1);
  await tasks(p).check();
  expect((await state(p)).tasks).toHaveLength(0);
  await click(p, "采用为当前作品");
  await expect(p.getByText(/正在试用方案候选/)).toHaveCount(0);
  await expect(p.getByRole("link", { name: "下载网页" })).toBeVisible();
  await move(p, "北极星科技", "面试");
  await expect(tasks(p)).toHaveCount(1);
  await move(p, "明月交互", "已结束");
  await expect(tasks(p)).toHaveCount(1);
  await click(p, "列表");
  await move(p, "青禾数据", "面试");
  await expect(tasks(p)).toHaveCount(2);
  await p.reload();
  await expect(tasks(p)).toHaveCount(2);
  await expect(job(p, "青禾数据")).toContainText("· 面试");
  await send(p, "手机上用列表，刚才的规则保留");
  await expect(p.getByText(/规则已锁定/)).toBeVisible();
  await expect(p.locator(".board")).toBeVisible();
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(p.locator(".jobs")).toBeVisible();
  await move(p, "明月交互", "面试");
  await expect(tasks(p)).toHaveCount(3);
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
  await p.screenshot({ path: "test-results/mobile.png" });
  await tasks(p).first().click();
  await expect(tasks(p).first()).toBeChecked();
  await p.getByText("新增职位", { exact: true }).click();
  await p.getByPlaceholder("职位名称").fill("林间设计");
  await click(p, "保存职位");
  await expect(job(p, "林间设计")).not.toContainText("示例");
  await p.reload();
  await expect(p.locator(".jobs")).toBeVisible();
  await expect(tasks(p).first()).toBeChecked();
  await expect(job(p, "林间设计")).toBeVisible();
  await expect(p.getByText(/规则已锁定/)).toBeVisible();
});
test("voice staging and isolation", async ({ page: p, browser }) => {
  await p.addInitScript(() =>
    Object.assign(window, {
      SpeechRecognition: undefined,
      webkitSpeechRecognition: class {
        onresult!: (e: unknown) => void;
        start() {
          const results = [
            Object.assign([{ transcript: "这里" }], { isFinal: true }),
          ];
          this.onresult({ results });
          this.onresult({ results });
        }
        stop() {}
      },
    }),
  );
  await guest(p);
  let count = 0;
  p.on("request", (r) => {
    if (r.method() !== "GET") count++;
  });
  const box = p.getByLabel("确认语音内容");
  await click(p, "按住说话");
  await expect(box).toHaveValue("这里");
  await box.fill("取消此操作");
  await click(p, "取消");
  expect(count).toBe(0);
  await click(p, "按住说话");
  await box.fill("不要看板也不要列表");
  await click(p, "确认执行");
  await expect(button(p, "看板视图")).toBeVisible();
  expect(count).toBe(1);
  await send(p, "这里");
  await expect(p.getByText(/请先移动一条职位/)).toBeVisible();
  expect((await state(p)).tasks).toHaveLength(0);
  await send(p, "以后进入面试就加一条任务");
  await click(p, "确认规则");
  await expect(p.getByText(/^通过 ·/).first()).toBeVisible();
  await move(p, "星野工作室", "面试");
  await expect(tasks(p)).toHaveCount(1);
  const beforeNegation = await state(p);
  await send(p, "不要换成列表");
  await expect(p.getByText(/不要换成列表 · .*请手动选择/)).toBeVisible();
  await expect(job(p, "星野工作室")).toContainText("· 面试");
  await expect(tasks(p)).toHaveCount(1);
  expect((await state(p)).tasks).toEqual(beforeNegation.tasks);
  await click(p, "生成候选应用");
  await expect(p.getByText(/正在试用方案候选/)).toBeVisible();
  const context = await browser.newContext();
  try {
    const b = await context.newPage();
    await guest(b);
    expect((await state(b)).tasks).toHaveLength(0);
    expect(
      (await (await b.request.get("/api/project")).json()).versions,
    ).toHaveLength(0);
  } finally {
    await context.close();
  }
});
test("showcase restore and sandbox", async ({ page: p }) => {
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto("/");
  await p
    .getByLabel("邀请码", { exact: true })
    .fill(JSON.parse(readFileSync(".local/e2e-invite.json", "utf8")).code);
  await click(p, "进入工作空间");
  await button(p, "展示网页").first().click();
  const frame = p.frameLocator("iframe");
  async function generate(text: string) {
    await p.getByLabel("描述你的网页或修改要求").fill(text);
    await click(p, "发送需求");
    await click(p, "采用为当前作品");
    await expect(p.getByText(/尚未成为当前作品/)).toHaveCount(0);
  }
  await generate("慢时光咖啡");
  await expect(frame.locator("h1")).toContainText("慢时光咖啡");
  await generate("把背景改为绿色");
  await expect(frame.locator("body")).toHaveCSS(
    "background-color",
    "rgb(220, 235, 221)",
  );
  await p.getByRole("button", { name: /^版本历史/ }).click();
  await p
    .getByRole("dialog")
    .getByRole("button")
    .filter({ hasText: "版本 1" })
    .click();
  await click(p, "恢复这个版本");
  await expect(p.getByText(/正在查看历史版本/)).toHaveCount(0);
  await expect(frame.locator("h1")).toContainText("慢时光咖啡");
  await p.getByRole("button", { name: /^版本历史/ }).click();
  await p
    .getByRole("dialog")
    .getByRole("button")
    .filter({ hasText: "版本 2" })
    .click();
  await expect(p.getByText("正在查看历史版本 2")).toBeVisible();
  await expect(p.getByText(/尚未成为当前作品/)).toHaveCount(0);
  await click(p, "回到当前");
  await click(p, "步骤历史");
  await expect(p.locator(".branch-switcher .active")).toContainText(
    "恢复自 v1",
  );
  await click(p, "关闭步骤");
  await generate("标题改成山间咖啡");
  await expect(frame.locator("h1")).toContainText("山间咖啡");
  await expect(frame.locator("body")).toHaveCSS(
    "background-color",
    "rgb(247, 241, 229)",
  );
  const f = p.frames()[1];
  expect(
    await f.evaluate(() => {
      try {
        return !!parent.document;
      } catch {
        return false;
      }
    }),
  ).toBe(false);
  expect(
    await f.evaluate(() =>
      fetch("/api/project").then(
        () => true,
        () => false,
      ),
    ),
  ).toBe(false);
  const download = p.waitForEvent("download");
  await p.getByRole("link", { name: "下载网页" }).click();
  expect((await download).suggestedFilename()).toMatch(/^toy-v\d+\.html$/);
  expect(errors).toEqual([]);
});

test("confirmed draft rules stay inactive until adoption", async ({
  page: p,
}) => {
  await guest(p);
  await click(p, "生成候选应用");
  await click(p, "采用为当前作品");
  await expect(p.getByText("当前生效规则")).toBeVisible();
  await send(p, "以后进入面试就加一条任务");
  await click(p, "确认规则");
  const draft = p
    .locator("section")
    .filter({ has: p.getByText("草稿待生成规则", { exact: true }) })
    .last();
  await expect(draft).toContainText("进入「面试」");
  await move(p, "星野工作室", "面试");
  await expect(tasks(p)).toHaveCount(0);
  await draft.getByRole("button", { name: "生成候选应用" }).click();
  await click(p, "采用为当前作品");
  await expect(p.getByText("草稿待生成规则")).toHaveCount(0);
  await expect(p.getByText("当前生效规则")).toBeVisible();
  await move(p, "北极星科技", "面试");
  await expect(tasks(p)).toHaveCount(1);
});
test("MediaRecorder stops after 30 seconds and oversized audio never leaves the browser", async ({
  page: p,
}) => {
  await p.route("**/api/project", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (json.service) json.service.asrConfigured = true;
    await route.fulfill({ response, json });
  });
  await p.addInitScript(() => {
    Object.defineProperties(window, {
      SpeechRecognition: { value: undefined },
      webkitSpeechRecognition: { value: class {} },
      MediaRecorder: {
        value: class {
          state = "inactive";
          mimeType = "audio/webm";
          ondataavailable!: (e: { data: Blob }) => void;
          onstop!: () => void;
          start() {
            this.state = "recording";
          }
          stop() {
            this.state = "inactive";
            this.ondataavailable({
              data: new Blob([
                new Uint8Array(
                  window.name === "short" ? 8 : 2 * 1024 * 1024 + 1,
                ),
              ]),
            });
            this.onstop();
          }
        },
      },
    });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => ({ getTracks: () => [] }) },
    });
  });
  let uploads = 0;
  p.on("request", (req) => {
    if (req.url().endsWith("/api/asr/transcribe")) uploads++;
  });
  await guest(p);
  await p.clock.install();
  await button(p, "按住说话").press("Enter");
  await expect(button(p, "结束录音")).toBeVisible();
  await p.clock.fastForward(29000);
  await expect(button(p, "结束录音")).toBeVisible();
  await p.clock.fastForward(1100);
  await expect(p.getByText(/录音超过 2 MB/)).toBeVisible();
  expect(uploads).toBe(0);
  await p.evaluate(() => {
    window.name = "short";
  });
  await p.route("**/api/asr/transcribe", (route) =>
    route.fulfill({ json: { text: "切换到列表" } }),
  );
  await button(p, "按住说话").press("Enter");
  await button(p, "结束录音").press("Enter");
  await expect(p.getByLabel("确认语音内容")).toHaveValue("切换到列表");
  expect(uploads).toBe(1);
});
