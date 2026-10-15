import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
test("invitation → generate → modify twice → restore → download → return", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "开始你的创作" }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/login-desktop.png",
    fullPage: true,
  });
  const { code } = JSON.parse(readFileSync(".local/e2e-invite.json", "utf8"));
  await page.getByLabel("邀请码", { exact: true }).fill(code);
  await page.getByRole("button", { name: "进入工作空间" }).click();
  await expect(page.getByText("今天，想做点什么？")).toBeVisible();
  await page.screenshot({
    path: "test-results/empty-workspace.png",
    fullPage: true,
  });
  const input = page.getByRole("textbox", { name: "描述你的网页或修改要求" });
  async function send(text: string, number: number) {
    await input.fill(text);
    await page.getByRole("button", { name: "发送需求" }).click();
    await expect(
      page.getByRole("button", {
        name: `版本 ${number} 查看网页 · 已保存`,
        exact: true,
      }),
    ).toBeVisible({ timeout: 15000 });
  }
  await send("创建一个咖啡店介绍页", 1);
  const frame = page.frameLocator('iframe[title="生成网页预览"]');
  await expect(
    frame.getByRole("heading", { name: /慢时光咖啡/ }),
  ).toBeVisible();
  await frame.getByRole("button", { name: "了解我们的故事" }).click();
  await expect(frame.locator("#story")).toBeVisible();
  const preview = page.frames().find((f) => f !== page.mainFrame())!;
  expect(
    await preview.evaluate(() => {
      try {
        return parent.document.body.innerHTML;
      } catch {
        return "blocked";
      }
    }),
  ).toBe("blocked");
  expect(
    await preview.evaluate(async () => {
      try {
        await fetch("/api/project");
        return "allowed";
      } catch {
        return "blocked";
      }
    }),
  ).toBe("blocked");
  await send("把背景改为绿色", 2);
  await expect(frame.locator("body")).toHaveCSS(
    "background-color",
    "rgb(220, 235, 221)",
  );
  await send("标题改成山间咖啡", 3);
  await expect(frame.getByRole("heading", { name: /山间咖啡/ })).toBeVisible();
  await page.screenshot({
    path: "test-results/generated-workspace.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: /^版本历史/ }).click();
  await page
    .getByRole("dialog", { name: "版本历史" })
    .getByRole("button")
    .filter({ hasText: "版本 1" })
    .click();
  await page.getByRole("button", { name: "恢复这个版本" }).click();
  await expect(
    page.getByRole("button", { name: "版本 4 查看网页 · 已保存", exact: true }),
  ).toBeVisible();
  await expect(
    frame.getByRole("heading", { name: /慢时光咖啡/ }),
  ).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "下载网页" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("toy-v4.html");
  const path = await download.path();
  const source = readFileSync(path!, "utf8");
  expect(source).toContain("慢时光咖啡");
  expect(source).not.toContain("山间咖啡");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "版本 4 查看网页 · 已保存", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "退出工作空间" }).click();
  await page.getByLabel("邀请码", { exact: true }).fill(code);
  await page.getByRole("button", { name: "进入工作空间" }).click();
  await expect(
    frame.getByRole("heading", { name: /慢时光咖啡/ }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("button", { name: "对话", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await page.getByRole("button", { name: "手机预览", exact: true }).click();
  await expect(
    frame.getByRole("heading", { name: /慢时光咖啡/ }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await frame
      .locator("html")
      .evaluate(
        (el) => el.scrollWidth <= el.ownerDocument.defaultView!.innerWidth,
      ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/workspace-mobile.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
