import type localforage from "localforage";

import type { UploadAuthConfig } from "../utils/auth";
import type { MessageLevel } from "../../../ui/message";

export type { UploadAuthConfig };
export type { MessageLevel };

export enum UploadStatus {
  // Waiting in queue.
  QUEUED = "queued",
  // Queued and waiting for actual upload.
  QUEUED_FOR_UPLOAD = "queued-for-upload",
  // Preparing upload request and chunks.
  PREPARING_UPLOAD = "preparing-upload",
  // Uploading chunks.
  UPLOADING = "uploading",
  // Paused by user or runtime condition (T3.3：分片边界安全暂停，可继续续传).
  PAUSED = "paused",
  // Upload completed.
  DONE = "done",
  // Instant upload (already exists on server).
  INSTANT = "instant",
  // Upload failed.
  ERROR = "error",
}

export interface UploadFile {
  id: string; // Unique id
  fileName: string; // File name
  fileSize: number; // File size
  fileType: string; // MIME type
  lastModified: number; // Last modified timestamp
  status: UploadStatus; // Upload status
  progress: number; // Progress [0-100]
  /** P2-4：落盘 schema 版本；读取时按它决定是否需要迁移 */
  schemaVersion?: number;
  hash?: string; // File hash
  chunkSize?: number; // Chunk size
  chunkCount?: number; // Total chunk count
  uploadedChunks?: number; // Uploaded chunk count
  pausedChunks?: number[]; // Uploaded chunk indexes while paused
  errorMessage?: string; // Error message
  createdAt: number; // Created timestamp
  order: number; // Queue order
  /**
   * 运行时文件引用（T3.1）：
   * 不持久化进 IndexedDB，仅当前会话内存持有。刷新后本字段丢失，
   * 但分片字节已由分片缓存（方案 A）持久化，可零点击续传；
   * 仅当缓存不可用 / 超过大小上限时才需要用户重新选择同一文件。
   */
  fileRef?: File;
  /** 本条记录使用的哈希模式（影响队列 id / 服务端分片键，会话间不宜变更） */
  hashMode?: UploadHashMode;
  /** 刷新后等待用户重新选择文件：为 true 时 uploadAll 跳过并提示 */
  awaitingReselect?: boolean;
  /**
   * T3.4：UI 派生即时字段（不持久化）。当前瞬时速率（字节/秒）与预计剩余时间
   * （秒），由 store 的 speedMap/etaMap 经 dataSource 注入表格行，供进度列展示。
   */
  speed?: number;
  /** T3.4：UI 派生即时字段（不持久化）。预计剩余时间（秒） */
  eta?: number;
}

export interface ProcessingStats {
  total: number;
  processed: number;
  success: number;
  failed: number;
  oversized: number;
  startTime: number;
  endTime?: number;
  totalTime?: number;
}

/** UI 模式：full 完整工具栏+表格；simple 仅选择文件+表格；minimal 极简仅选择文件+一条聚合进度细线 */
export type UploadUIMode = "full" | "simple" | "minimal";
export type UploadSettingsSource = "localStorage" | "props";
/**
 * 文件哈希模式（T3.1）：
 * - "full"（默认）：全量流式哈希——按 1MB 分块顺序读入 Worker 增量计算，
 *   内存驻留与文件大小无关；哈希值与文件内容一一对应，服务端合并时强校验。
 * - "sample"：采样哈希——首 4MB + 中间 3 个 4MB 采样点 + 尾 4MB + 文件大小，
 *   大文件可跳过绝大部分读取；代价是存在极低概率的采样碰撞（同大小且采样
 *   区内容一致的不同文件会被视为同一文件），服务端合并时退化为
 *   「大小 + 逐分片 md5」校验（分片级仍全覆盖，不含糊）。
 */
export type UploadHashMode = "sample" | "full";

// Upload component props.
export interface ZustandFileUploadProps extends UploadAuthConfig {
  // API config
  baseURL?: string;
  uploadApi?: string;
  checkApi?: string;
  mergeApi?: string;
  /**
   * 续传状态查询接口（T-19）。默认由 `checkApi` 按 `/instant → /status` 推导，
   * 推导不出来时回落 `/api/file/status`。自定义了接口路径、且服务端状态接口
   * 不符合该命名约定时必须显式传，否则续传会静默退化成「全部重传」。
   */
  statusApi?: string;
  /**
   * 删除文件时清理服务端分片的接口（T-19）。默认由 `uploadApi` 按
   * `/upload → /abort` 推导，推导不出来时回落 `/api/file/abort`。
   */
  abortApi?: string;

  // Network/upload tuning
  chunkSize?: number;
  fileConcurrency?: number;
  chunkConcurrency?: number;
  maxRetries?: number;
  /**
   * 文件哈希模式（T3.1）。默认 "full"（全量流式哈希，内存与文件大小无关）；
   * "sample" 为采样哈希，适合超大文件、可容忍极低概率采样碰撞的场景。
   */
  hashMode?: UploadHashMode;

  // File constraints
  maxFileSize?: number; // Per-file limit in bytes
  allowedFileTypes?: string[]; // Allowed MIME types/extensions
  maxFiles?: number; // Max file count

  // UI behavior
  autoUpload?: boolean;
  /**
   * 自动上传的「合并窗口」（毫秒）：文件预处理完成后等这么久再开跑，
   * 让连续几次选择合并成一批上传。默认 120ms。
   *
   * 它是行为开关而不是性能优化：调大能合并更多次选择（少一轮 `/merge`），
   * 代价是「选完到首个请求」的等待。传 0 表示立即上传；
   * 负数 / NaN / Infinity 回落默认值，上限 5000ms。
   */
  autoUploadDelay?: number;
  autoCleanup?: boolean;
  cleanupDelay?: number;
  networkDisplayMode?: "tooltip" | "direct";
  uiMode?: UploadUIMode;
  /**
   * 是否允许通过 Ctrl+V / 右键粘贴把剪贴板中的文件直接加入上传队列（默认 true）。
   * 三种 uiMode（full / simple / minimal）均支持。
   * 焦点在输入框 / 可编辑区时自动放行，不干扰正常文本粘贴；
   * 同页多实例时点击目标组件区域即可指定接收者，避免一次粘贴被多个实例重复消费。
   */
  pasteToUpload?: boolean;
  /**
   * 粘贴图片时的命名规则（默认 `"截图"`）。
   *
   * 截图 / 网页复制的图片在剪贴板里没有原始文件名，浏览器统一兜底为 `image.png`
   * 一类通用名，上传后难以分辨。开启后这类图片按「前缀-时间戳.扩展名」重命名，
   * 如 `截图-20261216-180615.png`；同一次粘贴多张时追加序号避免互相覆盖。
   *
   * - 传字符串：作为文件名前缀；
   * - 传 `false`：关闭重命名，保留浏览器给的原始名（如 `image.png`）。
   *
   * 只作用于「浏览器兜底通用名」的图片；从文件管理器复制、带真实文件名的图片
   * （如 `头像.png`）不受影响。非图片文件一律不改名。
   */
  pasteImageName?: string | false;
  /**
   * 库内轻提示（toast）等级，控制「处理完成 / 存储警告 / 网络断开」等内部消息：
   * - `all`：全部显示（默认）；
   * - `warning-error`：仅显示警告与错误，成功/info 静默（正式版推荐）；
   * - `none`：完全静默，由消费方通过 on* 回调自行呈现。
   *
   * 仅影响组件库内部提示，不影响 onUploadStart/onBatchComplete 等回调。
   * 缺省时 minimal 极简模式自动用 `warning-error`，其余模式用 `all`。
   */
  messageLevel?: MessageLevel;
  settingsSource?: UploadSettingsSource;
  /** 调试日志开关：默认 false。开启后 Worker 输出分片级日志（200ms 节流） */
  debug?: boolean;

  /**
   * 分片缓存上限（字节），默认不限制（`Infinity`）。
   *
   * 默认按浏览器真实可用空间判断：`navigator.storage.estimate()` 的
   * `quota - usage` 留出 20% 安全余量后，足够容纳「尚未确认上传的分片字节」
   * 即写入缓存——不再用固定阈值把大文件直接拒之门外。
   * 此配置仅作为可选保险（判定口径同样是待缓存分片字节，非整个文件大小）；
   * `<=0` 或 `Infinity` 表示不限制。超过上限时不写缓存并明确提示。
   */
  chunkCacheMaxFileSize?: number;

  // Callbacks
  onUploadStart?: (files: UploadFile[]) => void;
  /**
   * 上传进度回调（兼容旧签名：仅百分比）。
   * @deprecated 自 v2.0.0 起建议使用 {@link onUploadProgressDetail} 获取字节级速率/剩余时间；
   * 旧签名仍保留，回调参数为 `detail.progress`（0-100）。
   */
  onUploadProgress?: (file: UploadFile, progress: number) => void;
  /** 上传进度回调（v2.0.0 新增）：携带字节级进度、速率与预计剩余时间 */
  onUploadProgressDetail?: (file: UploadFile, detail: UploadProgressDetail) => void;
  onUploadComplete?: (file: UploadFile, success: boolean) => void;
  onUploadError?: (file: UploadFile, error: string) => void;
  onBatchComplete?: (results: {
    success: number;
    failed: number;
    total: number;
    /**
     * T-14：排队期间被跳过的数量（记录已被用户删除，未执行也不计失败）。
     * 可选以保持向后兼容 —— 旧宿主不读这个字段也不受影响。
     */
    skipped?: number;
  }) => void;

  // Custom handlers
  customFileValidator?: (file: File) => { valid: boolean; message?: string };
  customUploadHandler?: (
    file: UploadFile,
    config: UploadConfig
  ) => Promise<boolean>;

  /**
   * 实例标识（T3.2 单例治理）。用于隔离同页多个 <FileUpload> 的 IndexedDB
   * 存储（storeName 后缀）。不传时回落到默认 storeName，保持单实例刷新续传行为。
   * 多实例场景传入不同 id 即可互不串数据。
   */
  instanceId?: string;

  /**
   * 上传表格可见列控制。传入列 key 数组，仅显示并**按数组顺序**排列这些列；
   * 缺省（不传）显示全部内置列（编号/文件名/大小/分片数/状态/进度/操作）。
   * 注意：隐藏「操作」列后，表格内将不再提供暂停/继续/重试/删除按钮。
   */
  visibleColumns?: UploadColumnKey[];
}

// 上传表格列 key（供 {@link ZustandFileUploadProps.visibleColumns} 使用）
export type UploadColumnKey =
  | "index"
  | "fileName"
  | "fileSize"
  | "chunkCount"
  | "status"
  | "progress"
  | "action";

// Internal upload config.
export interface UploadConfig {
  baseURL: string;
  uploadApi: string;
  checkApi: string;
  mergeApi: string;
  /** 见 ZustandFileUploadProps.statusApi；推导仅作兜底。 */
  statusApi?: string;
  /** 见 ZustandFileUploadProps.abortApi；推导仅作兜底。 */
  abortApi?: string;
  chunkSize: number;
  fileConcurrency: number;
  chunkConcurrency: number;
  maxRetries: number;
  /** 文件哈希模式：full=全量流式（默认），sample=采样。见 UploadHashMode 说明 */
  hashMode: UploadHashMode;
  maxFileSize: number;
  allowedFileTypes: string[];
  maxFiles: number;
  /** 是否以 credentials:'include' 发送请求（携带 Cookie）。默认 false。见 utils/auth.ts 说明。 */
  withCredentials?: boolean;
  /** 调试日志开关（Worker 内分片级日志，200ms 节流）。默认 false。 */
  debug?: boolean;
  /** 库内轻提示等级（all / warning-error / none），见 `ZustandFileUploadProps.messageLevel`。 */
  messageLevel?: MessageLevel;
  /** 自动上传合并窗口（毫秒）。默认 120，见 `ZustandFileUploadProps.autoUploadDelay`。 */
  autoUploadDelay?: number;
  /**
   * 分片缓存上限（字节，可选）：尚未确认上传成功的分片会写入 IndexedDB，
   * 使刷新后可零点击续传。默认不限制，按浏览器可用空间判断；显式配置后
   * 超过该上限不缓存并提示（判定口径为待缓存分片字节）。
   */
  chunkCacheMaxFileSize?: number;
}

/**
 * T-58：上传 Worker 实际消费的 API 配置（**单一来源**）。
 *
 * 此前存在三处漂移的定义：
 *  - `types/workerProtocol.ts` 的 `UploadWorkerRequest.uploadConfig`（**缺 `statusApi`**，
 *    且 `networkParams` 仍含已删的 `networkType/fileConcurrency/chunkSize`）；
 *  - `worker/uploadWorkerTypes.ts` 的 `UploadWorkerMessage.uploadConfig`（含 `statusApi`）；
 *  - `services/uploadWorkerBridge.ts` 的本地 `UploadWorkerApiConfig`。
 * 三者收敛到这一处后，Worker 读取端（`uploadWorker.ts:186` 真实消费 `statusApi`）
 * 与发送端契约不可能再分歧——`m.uploadConfig.statusApi` 不再触发 TS2339。
 */
export interface WorkerUploadConfig {
  baseURL: string;
  uploadApi: string;
  checkApi: string;
  mergeApi: string;
  /** T-19：显式续传状态接口；缺省时 Worker 按命名约定推导 */
  statusApi?: string;
  /** 已在主线程解析好的鉴权头（序列化传入 Worker） */
  authHeaders?: Record<string, string>;
  /** 是否携带 Cookie（credentials:'include'）；默认 false（same-origin） */
  withCredentials?: boolean;
  /** 调试日志开关（默认 false，关闭时 Worker 内不产生日志） */
  debug?: boolean;
  /** 文件哈希模式：sample 时服务端合并跳过全量 md5 强校验（分片级校验保留） */
  hashMode?: UploadHashMode;
}

/**
 * T-58：Worker 实际消费的网络并发 / 重试参数（**单一来源**）。
 * 仅含 `uploadWorker.ts:157-161` 真正读取的字段；
 * `networkType` / `fileConcurrency` / `chunkSize` 只服务主线程 UI / 批次 / 分片键，
 * Worker 从不消费，故不在此（此前曾被错误塞入 `UploadWorkerRequest.networkParams`）。
 */
export interface WorkerNetworkParams {
  chunkConcurrency: number;
  maxRetries: number;
  timeout?: number;
  retryInterval?: number;
}

/**
 * T-58：把内部 `UploadConfig` 白名单组装成 `WorkerUploadConfig`（比照 T-18 逐字段）。
 * 即使调用方（含 JS 库消费方直接调 `runUploadTask`）在传入对象上挂了额外字段，
 * 也只有白名单字段进入 Worker 消息体——与 bridge 处 `networkParams` 的白名单同源保证。
 *
 * @param config 主线程合并后的完整配置（含 API / 运行时字段）
 * @param authHeaders 已在主线程解析好的鉴权头（不持久化、不进 `UploadConfig`）
 */
export function buildWorkerUploadConfig(
  config: UploadConfig,
  authHeaders: Record<string, string>,
): WorkerUploadConfig {
  return {
    baseURL: config.baseURL,
    uploadApi: config.uploadApi,
    checkApi: config.checkApi,
    mergeApi: config.mergeApi,
    statusApi: config.statusApi,
    authHeaders,
    withCredentials: config.withCredentials,
    debug: config.debug,
    hashMode: config.hashMode,
  };
}

export const statusMap: Record<string, { text: string; color: string }> = {
  queued: { text: "排队中", color: "default" },
  "queued-for-upload": { text: "待上传", color: "default" },
  "preparing-upload": { text: "准备上传", color: "processing" },
  uploading: { text: "上传中", color: "processing" },
  paused: { text: "已暂停", color: "orange" },
  done: { text: "已完成", color: "green" },
  instant: { text: "秒传成功", color: "cyan" },
  error: { text: "上传失败", color: "red" },
};

/** 字节级上传进度详情（T3.4）：供 onUploadProgressDetail 回调与 UI 速率展示 */
export interface UploadProgressDetail {
  /** 整体百分比 [0-100] */
  progress: number;
  /** 已上传字节数 */
  uploadedBytes: number;
  /** 文件总字节数 */
  totalBytes: number;
  /** 瞬时速率（字节/秒），已做 0 除与极值保护 */
  speed: number;
  /** 预计剩余时间（秒），无法估算时为 0 */
  eta: number;
}

export type AlignItem = "left" | "center" | "right";

/**
 * 自动上传合并窗口默认值（毫秒）：在「合并连续选择」与「首字节等待」之间取平衡。
 * 一次选多个文件本来就是同一批 change，窗口长短不影响它们，只影响间隔选择。
 * 该值可由 autoUploadDelay 覆盖。
 */
export const DEFAULT_AUTO_UPLOAD_DELAY_MS = 120;

export interface BatchInfo {
  current: number; // Processed count
  total: number; // Total count
  queued: number; // Queued count
  active: number; // Active count
  completed: number; // Completed count
  failed: number; // Failed count
  retried: number; // Retried count
  countdown?: number; // Cleanup countdown in seconds
  /** T-14：本批跳过数（排队期间被删除的记录，既不算成功也不算失败） */
  skipped?: number;
}

export interface ProcessProgress {
  processed: number;
  total: number;
  success: number;
  failed: number;
  oversized: number;
}

/**
 * 上传引擎使用的键值存储类型（T-10）。
 *
 * `localforage` 的类型包里，`interface LocalForage` 是**全局声明**且没有 export
 * （`export = localforage` 只导出实例值）。此前各文件直接写 `LocalForage` 用的是
 * 隐式全局类型 —— 换存储实现、给 `compilerOptions.types` 加白名单，或包某天改成
 * 具名导出时，这些位置都会静默失效。用 `typeof` 从默认导出反推实例类型并具名导出，
 * 让「存储是什么类型」只有一处定义。
 */
export type UploadStorage = typeof localforage;
