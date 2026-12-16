import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ZustandFileUpload from "./index";
import type { UploadUIMode } from "./types/upload";

/**
 * 组件级粘贴测试：验证 full / simple / minimal 三种 uiMode 都接通了粘贴链路，
 * 以及 pasteToUpload={false} 时链路被切断。
 *
 * 手法：只 mock useFileProcessor（把 processFiles 换成 spy），其余 hook 保持真实，
 * 这样 usePasteUpload → document paste → processFiles 的连接是真实走的。
 * 文件校验 / 哈希 / 入队细节由 useFileProcessor.test.tsx 与 usePasteUpload.test.tsx 覆盖。
 */

const h = vi.hoisted(() => ({
  processFiles: vi.fn(async (_files: File[]) => undefined),
  handleFileChange: vi.fn(async () => undefined),
}));

vi.mock("./hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./hooks")>();
  return {
    ...actual,
    useFileProcessor: () => ({
      processFiles: h.processFiles,
      handleFileChange: h.handleFileChange,
    }),
  };
});

const dispatchPasteWithFile = () => {
  const file = new File([new Uint8Array([1, 2, 3])], "pasted.png", {
    type: "image/png",
  });
  const item = {
    kind: "file",
    type: "image/png",
    getAsFile: () => file,
    getAsString: () => undefined,
    webkitGetAsEntry: () => null,
  } as unknown as DataTransferItem;
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", {
    value: { items: [item] } as unknown as DataTransfer,
  });
  document.dispatchEvent(event);
};

const renderMode = (uiMode: UploadUIMode, pasteToUpload?: boolean) =>
  render(
    <ZustandFileUpload
      uiMode={uiMode}
      settingsSource="props"
      pasteToUpload={pasteToUpload}
    />
  );

beforeEach(() => {
  localStorage.clear();
  h.processFiles.mockClear();
});

describe.each<UploadUIMode>(["full", "simple", "minimal"])(
  "ZustandFileUpload %s 模式粘贴上传",
  (uiMode) => {
    it("粘贴文件会调用 processFiles 入队", async () => {
      const { unmount } = renderMode(uiMode);
      // 等组件挂载、usePasteUpload effect 注册完监听（含恢复 effect 的异步刷新）
      await waitFor(() => {
        expect(document.querySelector("input[data-testid='file-input']")).not.toBeNull();
      });

      dispatchPasteWithFile();

      await waitFor(() => {
        expect(h.processFiles).toHaveBeenCalledTimes(1);
      });
      const files = h.processFiles.mock.calls[0]![0] as File[];
      expect(files[0]!.name).toBe("pasted.png");

      unmount();
    });

    it("pasteToUpload={false} 时不响应粘贴", async () => {
      const { unmount } = renderMode(uiMode, false);
      await waitFor(() => {
        expect(document.querySelector("input[data-testid='file-input']")).not.toBeNull();
      });

      dispatchPasteWithFile();
      // 给一个 tick，确保即便有异步也没被触发
      await Promise.resolve();

      expect(h.processFiles).not.toHaveBeenCalled();
      unmount();
    });
  }
);
