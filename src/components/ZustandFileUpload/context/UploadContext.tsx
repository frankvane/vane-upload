import React, { createContext, useEffect, useMemo } from "react";
import {
  DEFAULT_AUTO_UPLOAD_DELAY_MS,
  UploadConfig,
  UploadSettingsSource,
  UploadUIMode,
  UploadAuthConfig,
  UploadColumnKey,
  MessageLevel,
  ZustandFileUploadProps,
} from "../types/upload";
import { API_BASE_URL, API_PATHS } from "../../../config/api";
import { createUploadStorage } from "../services/uploadStorageInstance";
import { createFileRegistry } from "../services/fileRegistry";
import { createUploadWorkerPool } from "../services/uploadWorkerBridge";
import { DEFAULT_CHUNK_CACHE_MAX_FILE_SIZE } from "../services/chunkCache";
import { createUploadStore, UploadStoreContext } from "../store/upload";
import { UploadEngine, UploadEngineContext } from "./UploadEngineContext";
import { warnIfStaticAuthToken } from "../../../shared/authHeaders";

const DEFAULT_CONFIG: UploadConfig = {
  baseURL: API_BASE_URL,
  uploadApi: API_PATHS.file.upload,
  checkApi: API_PATHS.file.instant,
  mergeApi: API_PATHS.file.merge,
  chunkSize: 1024 * 1024,
  fileConcurrency: 2,
  chunkConcurrency: 2,
  maxRetries: 3,
  hashMode: "full",
  maxFileSize: 100 * 1024 * 1024,
  allowedFileTypes: [],
  maxFiles: 100,
  chunkCacheMaxFileSize: DEFAULT_CHUNK_CACHE_MAX_FILE_SIZE,
};

export interface UploadContextType extends UploadConfig, UploadAuthConfig {
  onUploadStart?: ZustandFileUploadProps["onUploadStart"];
  onUploadProgress?: ZustandFileUploadProps["onUploadProgress"];
  onUploadProgressDetail?: ZustandFileUploadProps["onUploadProgressDetail"];
  onUploadComplete?: ZustandFileUploadProps["onUploadComplete"];
  onUploadError?: ZustandFileUploadProps["onUploadError"];
  onBatchComplete?: ZustandFileUploadProps["onBatchComplete"];
  customFileValidator?: ZustandFileUploadProps["customFileValidator"];
  customUploadHandler?: ZustandFileUploadProps["customUploadHandler"];
  autoUpload: boolean;
  autoCleanup: boolean;
  cleanupDelay: number;
  networkDisplayMode: "tooltip" | "direct";
  uiMode: UploadUIMode;
  /** 是否启用粘贴上传（默认 true） */
  pasteToUpload: boolean;
  /** 粘贴图片命名前缀（默认 "截图"；false 表示不重命名） */
  pasteImageName: string | false;
  /** 库内轻提示等级（已按 uiMode 计算有效值，见 UploadProvider） */
  messageLevel: MessageLevel;
  settingsSource: UploadSettingsSource;
  /** 上传表格可见列（key 数组）；缺省显示全部内置列 */
  visibleColumns?: UploadColumnKey[];
}

export const UploadContext = createContext<UploadContextType | undefined>(
  undefined
);

interface UploadProviderProps extends ZustandFileUploadProps {
  children: React.ReactNode;
}

export const UploadProvider: React.FC<UploadProviderProps> = ({
  children,
  baseURL = DEFAULT_CONFIG.baseURL,
  uploadApi = DEFAULT_CONFIG.uploadApi,
  checkApi = DEFAULT_CONFIG.checkApi,
  mergeApi = DEFAULT_CONFIG.mergeApi,
  statusApi,
  abortApi,
  chunkSize = DEFAULT_CONFIG.chunkSize,
  fileConcurrency = DEFAULT_CONFIG.fileConcurrency,
  chunkConcurrency = DEFAULT_CONFIG.chunkConcurrency,
  maxRetries = DEFAULT_CONFIG.maxRetries,
  hashMode = DEFAULT_CONFIG.hashMode,
  maxFileSize = DEFAULT_CONFIG.maxFileSize,
  allowedFileTypes = DEFAULT_CONFIG.allowedFileTypes,
  maxFiles = DEFAULT_CONFIG.maxFiles,
  chunkCacheMaxFileSize = DEFAULT_CONFIG.chunkCacheMaxFileSize,
  autoUpload = true,
  autoUploadDelay = DEFAULT_AUTO_UPLOAD_DELAY_MS,
  autoCleanup = true,
  cleanupDelay = 10,
  networkDisplayMode = "tooltip",
  uiMode = "full",
  pasteToUpload = true,
  pasteImageName = "截图",
  messageLevel,
  settingsSource = "localStorage",
  debug = false,
  visibleColumns,
  onUploadStart,
  onUploadProgress,
  onUploadProgressDetail,
  onUploadComplete,
  onUploadError,
  onBatchComplete,
  customFileValidator,
  customUploadHandler,
  authToken,
  getAuthToken,
  getAuthHeaders,
  authScheme,
  withCredentials = false,
  instanceId,
}) => {
  // 渲染期就提示一次，别等首次上传才发现 token 是硬编码的。告警本身带模块级
  // 单次标记，StrictMode 双渲染与多实例不会刷屏；生产构建里是空调用。
  warnIfStaticAuthToken({ authToken, getAuthToken });

  // 极简模式默认降噪到 warning-error：只保留失败/警告，成功与 info 由细进度线表达。
  // 消费方显式传 messageLevel 时以显式值为准（含想强制 all 的场景）。
  const effectiveMessageLevel: MessageLevel =
    messageLevel ?? (uiMode === "minimal" ? "warning-error" : "all");

  // T3.2 单例治理：每个 <FileUpload> 实例持有一套独立的引擎资源
  // （store / storage / fileRegistry / workerPool），经 context 下发，
  // 实现多实例互不串数据；卸载时仅释放自身资源。
  //
  // VU-16：改为 useMemo(instanceId)，instanceId 变化时重建引擎；下方 effect 的
  // cleanup 会在切换前释放旧引擎，解决「instanceId 变更不生效 + 旧资源泄漏」。
  // 工厂本身只创建轻量对象（worker 是懒创建），不会在 render 期产生外部副作用。
  const engine = useMemo<UploadEngine>(() => {
    const storage = createUploadStorage(instanceId);
    const fileRegistry = createFileRegistry();
    const workerPool = createUploadWorkerPool();
    const store = createUploadStore(storage);
    return {
      instanceId: instanceId ?? "default",
      storage,
      fileRegistry,
      workerPool,
      store,
    };
  }, [instanceId]);

  useEffect(() => {
    return () => {
      engine.workerPool.dispose();
      engine.fileRegistry.releaseAllFileRefs();
    };
  }, [engine]);

  // VU-45：非原始 props（数组）按内容签名规范化成稳定引用，再参与 value 的
  // useMemo 依赖。避免宿主传入内容相同的新数组时击穿整棵子树。
  // T-59：用 JSON.stringify 作签名而非 join("|")——既能区分 [] 与 [""]（| 拼接二者都成
  // 空串），又避免元素含 |（自定义 MIME / 别名 `a|b`）时被拆成多段，导致引用破裂。
  const allowedFileTypesKey = JSON.stringify(allowedFileTypes ?? []);
  const stableAllowedFileTypes = useMemo(
    () => allowedFileTypes ?? [],
    // 刻意只依赖内容签名：加回 allowedFileTypes 会让内容相同的新数组击穿引用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allowedFileTypesKey]
  );
  const visibleColumnsKey =
    visibleColumns === undefined ? undefined : JSON.stringify(visibleColumns);
  const stableVisibleColumns = useMemo<UploadColumnKey[] | undefined>(() => {
    if (visibleColumns === undefined) return undefined;
    return visibleColumns;
    // 同上：只依赖内容签名，原数组每次渲染都是新引用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleColumnsKey]);

  // VU-16 / VU-45：context value 只在这些原语 / 稳定引用变化时才换身份，
  // 宿主无关重渲染（如 notify toast）不再让所有 Consumer 重渲染。
  const value = useMemo<UploadContextType>(
    () => ({
      baseURL,
      uploadApi,
      checkApi,
      mergeApi,
      statusApi,
      abortApi,
      chunkSize,
      fileConcurrency,
      chunkConcurrency,
      maxRetries,
      hashMode,
      maxFileSize,
      allowedFileTypes: stableAllowedFileTypes,
      maxFiles,
      chunkCacheMaxFileSize,
      autoUpload,
      autoUploadDelay,
      autoCleanup,
      cleanupDelay,
      networkDisplayMode,
      uiMode,
      pasteToUpload,
      pasteImageName,
      messageLevel: effectiveMessageLevel,
      settingsSource,
      debug,
      visibleColumns: stableVisibleColumns,
      onUploadStart,
      onUploadProgress,
      onUploadProgressDetail,
      onUploadComplete,
      onUploadError,
      onBatchComplete,
      customFileValidator,
      customUploadHandler,
      authToken,
      getAuthToken,
      getAuthHeaders,
      authScheme,
      withCredentials,
    }),
    [
      baseURL,
      uploadApi,
      checkApi,
      mergeApi,
      statusApi,
      abortApi,
      chunkSize,
      fileConcurrency,
      chunkConcurrency,
      maxRetries,
      hashMode,
      maxFileSize,
      stableAllowedFileTypes,
      maxFiles,
      chunkCacheMaxFileSize,
      autoUpload,
      autoUploadDelay,
      autoCleanup,
      cleanupDelay,
      networkDisplayMode,
      uiMode,
      pasteToUpload,
      pasteImageName,
      effectiveMessageLevel,
      settingsSource,
      debug,
      stableVisibleColumns,
      onUploadStart,
      onUploadProgress,
      onUploadProgressDetail,
      onUploadComplete,
      onUploadError,
      onBatchComplete,
      customFileValidator,
      customUploadHandler,
      authToken,
      getAuthToken,
      getAuthHeaders,
      authScheme,
      withCredentials,
    ]
  );

  return (
    <UploadStoreContext.Provider value={engine.store}>
      <UploadEngineContext.Provider value={engine}>
        <UploadContext.Provider value={value}>{children}</UploadContext.Provider>
      </UploadEngineContext.Provider>
    </UploadStoreContext.Provider>
  );
};
