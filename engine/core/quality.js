// 主流显卡与移动端五档画质预设（遵循 ARCHITECTURE.md + Step 5C 移动端自动降档）
export const QUALITY_PRESETS = {
  mobile: {
    id: "mobile",
    label: "Mobile（手机省电 · 0.60x）",
    renderScale: 0.60,
    maxDpr: 1.5,
    msaaSamples: 1,
    pbrTexSize: 512,
    shadowCascades: 2,
    shadowSize: 1024,
    shadowPcfTaps: 4,
    gtaoEnabled: false,
    gtaoSteps: 0,
    ssrEnabled: false,
    ssrSteps: 0,
    rainCount: 900,
    volumetricFog: false,
    fogSteps: 0,
    bloomEnabled: true,
  },
  low: {
    id: "low",
    label: "Low（核显省电）",
    renderScale: 0.65,
    maxDpr: 1.0,
    msaaSamples: 1,
    pbrTexSize: 1024,
    shadowCascades: 2,
    shadowSize: 1024,
    shadowPcfTaps: 4,
    gtaoEnabled: false,
    gtaoSteps: 0,
    ssrEnabled: false,
    ssrSteps: 0,
    rainCount: 1400,
    volumetricFog: false,
    fogSteps: 0,
    bloomEnabled: true,
  },
  medium: {
    id: "medium",
    label: "Medium（主流默认）",
    renderScale: 0.85,
    maxDpr: 1.5,
    msaaSamples: 1,
    pbrTexSize: 1024,
    shadowCascades: 2,
    shadowSize: 1536,
    shadowPcfTaps: 4,
    gtaoEnabled: true,
    gtaoSteps: 3,
    ssrEnabled: true,
    ssrSteps: 16,
    rainCount: 1600,
    volumetricFog: true,
    fogSteps: 12,
    bloomEnabled: true,
  },
  high: {
    id: "high",
    label: "High（主流独显 · 4x MSAA）",
    renderScale: 1.0,
    maxDpr: 1.5,
    msaaSamples: 4,
    pbrTexSize: 2048,
    shadowCascades: 3,
    shadowSize: 2048,
    shadowPcfTaps: 8,
    gtaoEnabled: true,
    gtaoSteps: 4,
    ssrEnabled: true,
    ssrSteps: 28,
    rainCount: 2800,
    volumetricFog: true,
    fogSteps: 16,
    bloomEnabled: true,
  },
  ultra: {
    id: "ultra",
    label: "Ultra（高配极致 · 4x MSAA）",
    renderScale: 1.0,
    maxDpr: 2.0,
    msaaSamples: 4,
    pbrTexSize: 2048,
    shadowCascades: 3,
    shadowSize: 2048,
    shadowPcfTaps: 12,
    gtaoEnabled: true,
    gtaoSteps: 6,
    ssrEnabled: true,
    ssrSteps: 36,
    rainCount: 3600,
    volumetricFog: true,
    fogSteps: 24,
    bloomEnabled: true,
  },
};

export function isMobileDevice() {
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;
  const ua = navigator.userAgent || "";
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const touchPts = (navigator.maxTouchPoints || 0) > 0;
  return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua) || (coarse && touchPts && Math.min(window.innerWidth, window.innerHeight) <= 920);
}

export function recommendQualityPreset(adapterInfo = {}) {
  const text = `${adapterInfo.vendor || ""} ${adapterInfo.architecture || ""} ${adapterInfo.description || ""}`.toLowerCase();
  if (isMobileDevice() || /adreno|mali|immortalis|powervr|xclipse/.test(text)) {
    return "mobile";
  }
  if (/swiftshader|llvmpipe|basic render|uhd graphics|hd graphics/.test(text)) {
    return "low";
  }
  if (/lovelace|blackwell|ada|rtx 40|rtx 50|rx 79|rx 90/.test(text)) {
    return "high";
  }
  return "medium";
}

export function computeRenderResolution(cssWidth, cssHeight, presetId) {
  const preset = QUALITY_PRESETS[presetId] || QUALITY_PRESETS.medium;
  const dpr = Math.min(window.devicePixelRatio || 1, preset.maxDpr);
  const w = Math.max(64, Math.floor(cssWidth * dpr * preset.renderScale));
  const h = Math.max(64, Math.floor(cssHeight * dpr * preset.renderScale));
  return { width: w, height: h, preset };
}
