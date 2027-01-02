import { recommendQualityPreset, isMobileDevice } from "../core/quality.js";

function isInAppBrowser() {
  if (typeof navigator === "undefined") return false;
  return /MicroMessenger|QQ\/|MQQBrowser|Weibo|DingTalk|ByteLocale/i.test(navigator.userAgent || "");
}

export async function createGPUContext(canvas, options = {}) {
  const isMobile = isMobileDevice();
  const inApp = isInAppBrowser();
  if (!navigator.gpu) {
    const isFileProto = typeof location !== "undefined" && location.protocol === "file:";
    const hint = inApp
      ? "检测到当前在微信 / QQ 等应用内置浏览器中打开，内置内核通常未启用 WebGPU。请点击右上角「...」菜单，选择「在默认浏览器中打开」（推荐 Android Chrome 或 iOS Safari）。"
      : (isFileProto
        ? "当前浏览器在 file:// 本地路径下未启用 WebGPU，请使用 tools/start.bat 本地服务或上传至 HTTPS（如 GitHub Pages）打开。"
        : (isMobile
          ? "当前手机浏览器未开启 WebGPU。请使用 iOS 26+ Safari 或 Android 12+ 新版 Chrome，并通过 HTTPS 链接访问。"
          : "当前浏览器未启用 WebGPU，请使用新版桌面端 Chrome 或 Edge 打开。"));
    throw new Error(hint);
  }

  const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent || "");
  const adapterOptions = isWindows ? {} : { powerPreference: isMobile ? "low-power" : "high-performance" };
  let adapter = await navigator.gpu.requestAdapter(adapterOptions);
  if (!adapter && !isWindows) {
    adapter = await navigator.gpu.requestAdapter();
  }

  if (!adapter) {
    const hint = inApp
      ? "微信 / QQ 内置浏览器未能分配 WebGPU 显卡适配器。请点击右上角「...」选择「在默认浏览器中打开」（如 Chrome / Safari）。"
      : (isMobile
        ? "当前手机芯片驱动或浏览器暂未开放 WebGPU 适配器（部分机型需在 Chrome 地址栏开启 chrome://flags/#enable-unsafe-webgpu 后重启）。"
        : "未检测到可用的 WebGPU 显卡适配器，请确认浏览器已开启硬件加速。");
    throw new Error(hint);
  }

  const hasTimestampQuery = adapter.features.has("timestamp-query");
  const hasFloat32Filterable = adapter.features.has("float32-filterable");
  const hasClipDistances = adapter.features.has("clip-distances");
  const hasShaderF16 = adapter.features.has("shader-f16");
  const requiredFeatures = [];
  if (hasTimestampQuery) requiredFeatures.push("timestamp-query");
  if (hasFloat32Filterable) requiredFeatures.push("float32-filterable");
  if (hasClipDistances) requiredFeatures.push("clip-distances");
  if (hasShaderF16) requiredFeatures.push("shader-f16");

  const requiredLimits = {};
  if (adapter.limits) {
    const capBuf = 1024 * 1024 * 1024; // 1 GiB cap
    if (adapter.limits.maxBufferSize > 268435456) {
      requiredLimits.maxBufferSize = Math.min(adapter.limits.maxBufferSize, capBuf);
    }
    if (adapter.limits.maxStorageBufferBindingSize > 134217728) {
      requiredLimits.maxStorageBufferBindingSize = Math.min(adapter.limits.maxStorageBufferBindingSize, capBuf);
    }
  }
  const device = await adapter.requestDevice({ requiredFeatures, requiredLimits });

  device.lost.then((info) => {
    if (typeof options.onDeviceLost === "function") {
      options.onDeviceLost(info);
    } else if (info.reason !== "destroyed") {
      console.warn(`[APEIRON RHI] WebGPU 设备丢失 (${info.reason}): ${info.message}`);
    }
  });

  const context = canvas.getContext("webgpu");
  if (!context) {
    throw new Error("无法从 Canvas 获取 WebGPU 上下文。");
  }

  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format,
    alphaMode: "opaque",
  });

  // 严格遵循纯 WebGPU 规范，仅读取原生 adapter.info 硬件架构标识
  const adapterInfo = adapter.info || {};
  const gpuName = [adapterInfo.vendor, adapterInfo.architecture, adapterInfo.description]
    .filter(Boolean)
    .join(" · ") || (isMobile ? "Mobile WebGPU" : "WebGPU Device");

  const limits = {
    maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize,
    maxBufferSize: device.limits.maxBufferSize,
    maxComputeWorkgroupsPerDimension: device.limits.maxComputeWorkgroupsPerDimension,
    minUniformBufferOffsetAlignment: device.limits.minUniformBufferOffsetAlignment,
  };

  return {
    adapter,
    device,
    context,
    format,
    limits,
    hasTimestampQuery,
    hasFloat32Filterable,
    hasClipDistances,
    hasShaderF16,
    isMobile,
    gpuName,
    recommendedPreset: recommendQualityPreset(adapterInfo),
  };
}
