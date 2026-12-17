import { test, expect, type Page } from "@playwright/test";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { E2E_UPLOADS_DIR } from "./e2e-paths";

/**
 * 粘贴上传浏览器级 E2E：在真实浏览器里构造 ClipboardEvent + DataTransfer + File，
 * 派发到 document，验证文件入队并完成上传，产物 md5 与源一致。
 * 覆盖 simple（e2e.html）与 full（e2e-full.html）两种 uiMode；
 * minimal 的粘贴链路由组件级 index.paste.test.tsx 的 describe.each 覆盖。
 */

const UPLOADS_DIR = E2E_UPLOADS_DIR;
const RUN_SALT =
  Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);

function md5(buf: Buffer): string {
  return crypto.createHash("md5").update(buf).digest("hex");
}

function randContent(size: number, seed: string): Buffer {
  const buf = Buffer.alloc(size);
  let s = seed;
  for (let i = 0; i < size; i += 1) {
    s = crypto.createHash("md5").update(s).digest("hex");
    buf[i] = s.charCodeAt(i % s.length) & 0xff;
  }
  return buf;
}

async function findProductFile(expected: string): Promise<string | null> {
  if (!fs.existsSync(UPLOADS_DIR)) return null;
  for (const f of fs.readdirSync(UPLOADS_DIR)) {
    const p = path.join(UPLOADS_DIR, f);
    try {
      if (md5(fs.readFileSync(p)) === expected) return p;
    } catch {
      /* 跳过临时/锁文件 */
    }
  }
  return null;
}

const fileInput = (page: Page) => page.locator("#root input[type=file]");

/**
 * 在浏览器页面内派发「粘贴文件」事件。
 * 用 DataTransfer.items.add(File) 构造真实的 clipboardData.items，
 * 与用户 Ctrl+V 截图/复制文件走同一条 ClipboardEvent 路径。
 */
async function pasteFiles(
  page: Page,
  files: { name: string; mimeType: string; bytes: number[] }[],
): Promise<void> {
  await page.evaluate((specs) => {
    const dt = new DataTransfer();
    for (const spec of specs) {
      const file = new File([new Uint8Array(spec.bytes)], spec.name, {
        type: spec.mimeType,
      });
      dt.items.add(file);
    }
    const evt = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    document.dispatchEvent(evt);
  }, files);
}

/** 派发「粘贴纯文本」事件：items 全是 kind==='string'，应被忽略。 */
async function pasteText(page: Page, text: string): Promise<void> {
  await page.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", t);
    const evt = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    document.dispatchEvent(evt);
  }, text);
}

async function waitRowStatus(
  page: Page,
  fileName: string,
  statusText: string,
  timeout = 45_000,
) {
  const row = page.locator("tbody tr", {
    has: page.locator("td", { hasText: fileName }),
  });
  await expect(row.getByText(statusText, { exact: true })).toBeVisible({
    timeout,
  });
}

test.beforeEach(async ({ page }) => {
  // 确保焦点不在任何可编辑元素上（body 默认即可），避免粘贴被放行逻辑忽略
  await page.goto("/e2e.html");
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur?.());
  await expect(fileInput(page)).toBeAttached();
});

test("VU-PASTE-1 simple 模式粘贴文件入队并完成，产物 md5 一致", async ({
  page,
}) => {
  const content = randContent(64 * 1024, "paste-simple" + RUN_SALT);
  const expectedMd5 = md5(content);

  await pasteFiles(page, [
    {
      name: "pasted-simple.bin",
      mimeType: "application/octet-stream",
      bytes: Array.from(content),
    },
  ]);

  await waitRowStatus(page, "pasted-simple.bin", "已完成");
  expect(await findProductFile(expectedMd5)).not.toBeNull();
});

test("VU-PASTE-2 full 模式粘贴文件入队并完成", async ({ page }) => {
  await page.goto("/e2e-full.html");
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur?.());
  await expect(fileInput(page)).toBeAttached();

  const content = randContent(32 * 1024, "paste-full" + RUN_SALT);
  await pasteFiles(page, [
    {
      name: "pasted-full.bin",
      mimeType: "application/octet-stream",
      bytes: Array.from(content),
    },
  ]);

  await waitRowStatus(page, "pasted-full.bin", "已完成");
});

test("VU-PASTE-3 粘贴纯文本被忽略，不入队", async ({ page }) => {
  await pasteText(page, "这是一段普通文字，不应触发上传");

  // 稳定等待一小段时间，确认没有任何行出现
  await page.waitForTimeout(1200);
  await expect(page.locator("tbody tr")).toHaveCount(0);
});

test("VU-PASTE-4 多文件一次粘贴全部入队", async ({ page }) => {
  const a = randContent(16 * 1024, "paste-multi-a" + RUN_SALT);
  const b = randContent(16 * 1024, "paste-multi-b" + RUN_SALT);

  await pasteFiles(page, [
    { name: "paste-a.bin", mimeType: "application/octet-stream", bytes: Array.from(a) },
    { name: "paste-b.bin", mimeType: "application/octet-stream", bytes: Array.from(b) },
  ]);

  await waitRowStatus(page, "paste-a.bin", "已完成");
  await waitRowStatus(page, "paste-b.bin", "已完成");
  expect(await findProductFile(md5(a))).not.toBeNull();
  expect(await findProductFile(md5(b))).not.toBeNull();
});

test("VU-PASTE-5 兜底名 image.png 粘贴后按「截图-时间戳.png」命名", async ({
  page,
}) => {
  // 1x1 透明 PNG，模拟浏览器截图 / 网页复制图片在剪贴板里的兜底名
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await pasteFiles(page, [
    { name: "image.png", mimeType: "image/png", bytes: Array.from(png) },
  ]);

  // 表格里应出现重命名后的名字，且不再有裸 image.png 行
  const namedRow = page.locator("tbody tr").filter({
    has: page.locator("td", { hasText: /^截图-\d{8}-\d{6}\.png$/ }),
  });
  await expect(namedRow).toBeVisible({ timeout: 20_000 });
  await expect(
    page.locator("tbody tr").filter({
      has: page.locator("td", { hasText: /^image\.png$/ }),
    }),
  ).toHaveCount(0);
});
