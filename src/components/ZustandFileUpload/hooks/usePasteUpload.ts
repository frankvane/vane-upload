import { useEffect, useRef } from "react";

/**
 * 粘贴上传的跨实例协调状态（模块级单例）。
 *
 * 粘贴事件挂在 document 上，页面里若有多个上传实例，一次 Ctrl+V 会被所有人收到。
 * 这里把事件路由到唯一目标：
 *  - 用户点击过某实例 → 该实例成为 activeTarget；
 *  - 没点过但当前只有一个实例 → 交给它（单实例零点击即可粘贴）；
 *  - 多实例且没点过 → 谁都不处理，避免一次粘贴被重复上传。
 *
 * 焦点在输入框 / 可编辑区时整体放行，不干扰用户正常粘贴文本。
 */
interface PasteTarget {
  onFiles: (files: File[]) => void;
}

const registeredTargets = new Set<PasteTarget>();
let activeTarget: PasteTarget | null = null;

const isEditableTarget = (el: EventTarget | null): boolean => {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
};

/** 只取 clipboardData.items 中 kind === "file" 的条目；文本 / HTML 一律忽略 */
const extractFiles = (e: ClipboardEvent): File[] => {
  const items = e.clipboardData?.items;
  if (!items) return [];
  const files: File[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files;
};

export interface UsePasteUploadOptions {
  /** 文件入队的统一入口，来自 useFileProcessor.processFiles */
  processFiles: (files: File[]) => Promise<void>;
  /** 是否启用粘贴上传（对应 pasteToUpload 配置） */
  enabled: boolean;
}

export interface UsePasteUploadResult {
  /** 绑到组件根容器，用于多实例场景下判断点击归属 */
  containerRef: React.RefObject<HTMLDivElement | null>;
}

export function usePasteUpload({
  processFiles,
  enabled,
}: UsePasteUploadOptions): UsePasteUploadResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  // processFiles 身份随渲染变化；用 ref 镜像，effect 不因它反复重注册
  const processFilesRef = useRef(processFiles);
  useEffect(() => {
    processFilesRef.current = processFiles;
  });

  useEffect(() => {
    if (!enabled) return;

    const target: PasteTarget = {
      onFiles: (files) => {
        void processFilesRef.current(files);
      },
    };
    registeredTargets.add(target);

    const handleMouseDown = (e: MouseEvent) => {
      const container = containerRef.current;
      if (container && e.target instanceof Node && container.contains(e.target)) {
        activeTarget = target;
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      // 焦点在输入框 / 可编辑区：让用户正常粘贴文本，不劫持
      if (
        isEditableTarget(document.activeElement) ||
        isEditableTarget(e.target)
      ) {
        return;
      }

      // 选定目标实例
      let targetToUse: PasteTarget | null = null;
      if (activeTarget && registeredTargets.has(activeTarget)) {
        targetToUse = activeTarget;
      } else if (registeredTargets.size === 1) {
        targetToUse = registeredTargets.values().next().value ?? null;
      }
      // 多实例且未指定目标：谁都不处理，避免串台
      if (!targetToUse || targetToUse !== target) return;

      const files = extractFiles(e);
      if (files.length === 0) return;

      e.preventDefault();
      target.onFiles(files);
    };

    document.addEventListener("mousedown", handleMouseDown, true);
    document.addEventListener("paste", handlePaste);

    return () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      document.removeEventListener("paste", handlePaste);
      registeredTargets.delete(target);
      if (activeTarget === target) activeTarget = null;
    };
  }, [enabled]);

  return { containerRef };
}
