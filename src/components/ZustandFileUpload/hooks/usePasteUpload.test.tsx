import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePasteUpload } from "./usePasteUpload";

/**
 * usePasteUpload 行为断言：
 *  1) 只提取 clipboardData.items 中 kind==="file" 的条目
 *  2) 焦点在输入框 / 可编辑区时放行，不劫持文本粘贴
 *  3) 单实例零点击即可响应；多实例需点击指定目标，避免串台
 *  4) enabled=false 时完全不监听
 *  5) 卸载后解绑，不再响应
 *  6) 纯文本 / 空剪贴板不触发 processFiles
 *
 * 模块级注册表（registeredTargets / activeTarget）跨用例共享，
 * 每个用例都靠 unmount 清理；beforeEach 兜底清理残留焦点。
 */

const makeFileItem = (name: string, type = "image/png"): DataTransferItem => {
  const file = new File([new Uint8Array([1, 2, 3])], name, { type });
  return {
    kind: "file",
    type,
    getAsFile: () => file,
    getAsString: () => undefined as unknown as void,
    webkitGetAsEntry: () => null,
  } as unknown as DataTransferItem;
};

const makeStringItem = (text: string): DataTransferItem =>
  ({
    kind: "string",
    type: "text/plain",
    getAsFile: () => null,
    getAsString: (cb: (s: string) => void) => {
      cb(text);
    },
    webkitGetAsEntry: () => null,
  }) as unknown as DataTransferItem;

/** 派发一个带指定 items 的 paste 事件到 document */
const dispatchPaste = (items: DataTransferItem[]): ClipboardEvent => {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", {
    value: { items } as unknown as DataTransfer,
  });
  document.dispatchEvent(event);
  return event;
};

const dispatchMouseDown = (target: Node): void => {
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
};

beforeEach(() => {
  (document.activeElement as HTMLElement | null)?.blur?.();
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("usePasteUpload", () => {
  it("单实例：粘贴文件即调用 processFiles，且阻止默认行为", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const fileItem = makeFileItem("shot.png");

    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    let event!: ClipboardEvent;
    act(() => {
      event = dispatchPaste([fileItem]);
    });

    expect(processFiles).toHaveBeenCalledTimes(1);
    const files = processFiles.mock.calls[0]![0] as File[];
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe("shot.png");
    expect(event.defaultPrevented).toBe(true);

    unmount();
  });

  it("只取 kind==='file' 的条目，纯文本 / 混合剪贴板忽略文本", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    act(() => {
      dispatchPaste([makeStringItem("一段文字")]);
    });
    expect(processFiles).not.toHaveBeenCalled();

    act(() => {
      dispatchPaste([makeStringItem("文字"), makeFileItem("img.png")]);
    });
    expect(processFiles).toHaveBeenCalledTimes(1);
    const files = processFiles.mock.calls[0]![0] as File[];
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe("img.png");

    unmount();
  });

  it("空剪贴板（无 items）不触发", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    act(() => {
      dispatchPaste([]);
    });
    expect(processFiles).not.toHaveBeenCalled();

    unmount();
  });

  it("焦点在输入框时放行，不劫持正常文本粘贴", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    act(() => {
      dispatchPaste([makeFileItem("ignored.png")]);
    });
    expect(processFiles).not.toHaveBeenCalled();

    unmount();
  });

  it("enabled=false 时完全不监听", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: false, imageName: "截图" })
    );

    act(() => {
      dispatchPaste([makeFileItem("x.png")]);
    });
    expect(processFiles).not.toHaveBeenCalled();

    unmount();
  });

  it("卸载后解绑，不再响应粘贴", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    unmount();
    act(() => {
      dispatchPaste([makeFileItem("after-unmount.png")]);
    });
    expect(processFiles).not.toHaveBeenCalled();
  });

  it("多实例：未点击时一次粘贴只被一个实例消费，不串台", () => {
    const processA = vi.fn(async (_files: File[]) => undefined);
    const processB = vi.fn(async (_files: File[]) => undefined);
    const a = renderHook(() => usePasteUpload({ processFiles: processA, enabled: true, imageName: "截图" }));
    const b = renderHook(() => usePasteUpload({ processFiles: processB, enabled: true, imageName: "截图" }));

    act(() => {
      dispatchPaste([makeFileItem("shared.png")]);
    });

    // 两个实例都注册了，但 activeTarget 为空 → 谁都不处理
    expect(processA).not.toHaveBeenCalled();
    expect(processB).not.toHaveBeenCalled();

    a.unmount();
    b.unmount();
  });

  it("多实例：点击目标容器后，仅该实例接收粘贴", () => {
    const processA = vi.fn(async (_files: File[]) => undefined);
    const processB = vi.fn(async (_files: File[]) => undefined);
    const a = renderHook(() => usePasteUpload({ processFiles: processA, enabled: true, imageName: "截图" }));
    const b = renderHook(() => usePasteUpload({ processFiles: processB, enabled: true, imageName: "截图" }));

    // 把 A 的容器挂进 DOM，mousedown 命中它 → A 成为 activeTarget
    const containerA = document.createElement("div");
    document.body.appendChild(containerA);
    a.result.current.containerRef.current = containerA;

    act(() => {
      dispatchMouseDown(containerA);
    });
    act(() => {
      dispatchPaste([makeFileItem("targeted.png")]);
    });

    expect(processA).toHaveBeenCalledTimes(1);
    expect(processB).not.toHaveBeenCalled();

    a.unmount();
    b.unmount();
  });
});

describe("usePasteUpload 图片命名（pasteImageName）", () => {
  /** 浏览器兜底名 image.png 的 item（截图 / 网页复制图片走这条） */
  const makeFallbackImageItem = (name = "image.png", type = "image/png") =>
    makeFileItem(name, type);

  it("浏览器兜底名 image.png 重命名为「前缀-时间戳.扩展名」", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    act(() => {
      dispatchPaste([makeFallbackImageItem()]);
    });

    const files = processFiles.mock.calls[0]![0] as File[];
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toMatch(/^截图-\d{8}-\d{6}\.png$/);
    unmount();
  });

  it("真实文件名（头像.png）不改名", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    act(() => {
      dispatchPaste([makeFallbackImageItem("头像.png")]);
    });

    const files = processFiles.mock.calls[0]![0] as File[];
    expect(files[0]!.name).toBe("头像.png");
    unmount();
  });

  it("非图片文件（image.pdf 伪装名）不改名", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    act(() => {
      dispatchPaste([makeFallbackImageItem("image.bin", "application/octet-stream")]);
    });

    const files = processFiles.mock.calls[0]![0] as File[];
    expect(files[0]!.name).toBe("image.bin");
    unmount();
  });

  it("imageName=false 时保留浏览器原始名 image.png", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: false })
    );

    act(() => {
      dispatchPaste([makeFallbackImageItem()]);
    });

    const files = processFiles.mock.calls[0]![0] as File[];
    expect(files[0]!.name).toBe("image.png");
    unmount();
  });

  it("同一次粘贴多张兜底名图片时追加序号，避免互相覆盖", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "截图" })
    );

    act(() => {
      dispatchPaste([
        makeFallbackImageItem("image.png"),
        makeFallbackImageItem("image.png"),
      ]);
    });

    const files = processFiles.mock.calls[0]![0] as File[];
    expect(files).toHaveLength(2);
    expect(files[0]!.name).toMatch(/^截图-\d{8}-\d{6}\.png$/);
    expect(files[1]!.name).toMatch(/^截图-\d{8}-\d{6}-2\.png$/);
    unmount();
  });

  it("自定义前缀生效", () => {
    const processFiles = vi.fn(async (_files: File[]) => undefined);
    const { unmount } = renderHook(() =>
      usePasteUpload({ processFiles, enabled: true, imageName: "UI截图" })
    );

    act(() => {
      dispatchPaste([makeFallbackImageItem("image.png")]);
    });

    const files = processFiles.mock.calls[0]![0] as File[];
    expect(files[0]!.name).toMatch(/^UI截图-\d{8}-\d{6}\.png$/);
    unmount();
  });
});
