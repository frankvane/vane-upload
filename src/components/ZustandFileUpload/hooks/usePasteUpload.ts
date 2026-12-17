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

/**
 * 浏览器对「剪贴板位图」（截图 / 网页复制图片）的兜底文件名。
 * 这些名字没有语义、无法区分，需要按配置重命名；
 * 文件管理器复制的真实文件（如 `头像.png`、`合同.pdf`）不在此列，保留原名。
 */
const BROWSER_FALLBACK_IMAGE_NAMES = /^image\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

const isBrowserFallbackImage = (file: File): boolean =>
  file.type.startsWith("image/") &&
  BROWSER_FALLBACK_IMAGE_NAMES.test(file.name);

/** 本地时间戳：YYYYMMDD-HHmmss，避免同秒多次粘贴完全同名 */
const timestampTag = (d: Date): string => {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
};

/** 从兜底名提取扩展名（含点），如 image.jpeg → .jpeg；异常时回落 .png */
const imageExtension = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot) : ".png";
};

/**
 * 只取 clipboardData.items 中 kind === "file" 的条目；文本 / HTML 一律忽略。
 * imageName 非 false 时，把浏览器兜底命名的图片改成「前缀-时间戳[-序号].扩展名」。
 */
const extractFiles = (e: ClipboardEvent, imageName: string | false): File[] => {
  const items = e.clipboardData?.items;
  if (!items) return [];
  const files: File[] = [];
  const now = new Date();
  let imageSeq = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (!file) continue;
      if (imageName !== false && file.name && isBrowserFallbackImage(file)) {
        imageSeq += 1;
        const suffix = imageSeq > 1 ? `-${imageSeq}` : "";
        const named = new File([file], `${imageName}-${timestampTag(now)}${suffix}${imageExtension(file.name)}`, {
          type: file.type,
          lastModified: file.lastModified,
        });
        files.push(named);
      } else {
        files.push(file);
      }
    }
  }
  return files;
};

export interface UsePasteUploadOptions {
  /** 文件入队的统一入口，来自 useFileProcessor.processFiles */
  processFiles: (files: File[]) => Promise<void>;
  /** 是否启用粘贴上传（对应 pasteToUpload 配置） */
  enabled: boolean;
  /** 粘贴图片命名前缀；false 表示保留浏览器原始名 */
  imageName: string | false;
}

export interface UsePasteUploadResult {
  /** 绑到组件根容器，用于多实例场景下判断点击归属 */
  containerRef: React.RefObject<HTMLDivElement | null>;
}

export function usePasteUpload({
  processFiles,
  enabled,
  imageName,
}: UsePasteUploadOptions): UsePasteUploadResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  // processFiles 身份随渲染变化；用 ref 镜像，effect 不因它反复重注册
  const processFilesRef = useRef(processFiles);
  const imageNameRef = useRef(imageName);
  useEffect(() => {
    processFilesRef.current = processFiles;
    imageNameRef.current = imageName;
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

      const files = extractFiles(e, imageNameRef.current);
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
