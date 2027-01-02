// APEIRON-WGPU v0.0.1 — Zero-Asset Pure WebGPU Rain Harbor Tactical FPS Showcase
// 统一三通道架构：worldObj (真实米制静态雨港+湿滑雨洼+海面+80+贴花) + combatObj (160B动态敌军/弹道) + vmObj (4x MSAA防穿墙步枪)

import {
  APEIRON_VERSION,
  createGPUContext,
  ApeironRenderer,
  isMobileDevice,
  computeRenderResolution,
  FPSController,
  TouchControls,
  perspectiveReverseZ,
  lookAt,
  multiplyMat4,
  buildPlanarSceneWgsl,
  PLANAR_SKY_WGSL,
  PLANAR_MIP_CS_WGSL,
} from "../../engine/index.js";
/* @APEIRON_DEBUG_START */
import { ApeironProfiler } from "../../engine/debug/apeiron_profiler.js";
/* @APEIRON_DEBUG_END */
import { bakeHarborPBRBank } from "./harbor_pbr_baker.js";
import { createIndustrialYardScene } from "./harbor_scene.js";
import { HarborCombatSystem } from "./harbor_combat.js";
import { PortSoundscape } from "./port_audio.js";

function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

const WEATHER_PRESETS = {
  sunset: { label: "晚霞港湾", sunDeg: 9,    sunAzim: 0.88, rainPct: 72, exp: 1.08, fog: 0.0046, fogFalloff: 0.110 },
  clear:  { label: "晴朗北海", sunDeg: 30,   sunAzim: 1.15, rainPct: 0,  exp: 0.98, fog: 0.0018, fogFalloff: 0.145 },
  storm:  { label: "暴雨夜雾", sunDeg: -3.4, sunAzim: 0.82, rainPct: 90, exp: 1.32, fog: 0.0058, fogFalloff: 0.095 },
};

export async function startHarborCombatApp() {
  const canvas = document.getElementById("gl");
  const panelEl = document.getElementById("panel");
  const bootEl = document.getElementById("boot");
  const bootMsg = document.getElementById("boot-msg");
  const fatalEl = document.getElementById("fatal");
  const crosshairEl = document.getElementById("crosshair");
  const hitmarkerEl = document.getElementById("hitmarker");
  const dmgVignetteEl = document.getElementById("dmg-vignette");
  const bannerEl = document.getElementById("banner");
  const bannerTitle = document.getElementById("banner-title");
  const bannerSub = document.getElementById("banner-sub");
  const combatBarEl = document.getElementById("combat-bar");
  const missionBoxEl = document.getElementById("mission-box");
  const hpFillEl = document.getElementById("hp-fill");
  const hpNumEl = document.getElementById("hp-num");
  const ammoNumEl = document.getElementById("ammo-num");
  const ammoSubEl = document.getElementById("ammo-sub");
  const mJammersEl = document.getElementById("mission-jammers");
  const mHostilesEl = document.getElementById("mission-hostiles");
  const mTimeEl = document.getElementById("mission-time");

  const stGpuEl = document.getElementById("st-gpu");
  const stResEl = document.getElementById("st-res");
  const stFpsEl = document.getElementById("st-fps");
  const stGpuMsEl = document.getElementById("st-gpu-ms");
  const stSceneEl = document.getElementById("st-scene");

  const fail = (err) => {
    const msg = err && err.message ? err.message : String(err);
    fatalEl.style.display = "block";
    fatalEl.textContent = `APEIRON-WGPU 雨港实战启动失败：${msg}`;
    if (bootEl) bootEl.classList.add("done");
    console.error("[APEIRON-Harbor]", err);
  };

  try {
    const qs = new URLSearchParams(location.search);
    const mobile = isMobileDevice();
    const benchMode = qs.get("bench") === "1";

    const gpu = await createGPUContext(canvas);
    const initialPreset = qs.get("quality") || gpu.recommendedPreset || "high";

    // 默认对齐经典雨港 v2.1.3 琥珀雨港受光角度与氛围：太阳 9° / 方位 0.88 rad + 72% 降雨 + 1.08 曝光 + 共享 SSR 开 + AgX
    const renderer = new ApeironRenderer(gpu, canvas, {
      preset: initialPreset,
      planarShaders: { buildPlanarSceneWgsl, PLANAR_SKY_WGSL, PLANAR_MIP_CS_WGSL },
      ssrToggle: true,
      planarToggle: false,
      planarY: 2.66,
      planarStrength: 0.72,
      planarMaxRough: 0.28,
      planarUpdateInterval: 1,
      rainToggle: true,
      rainAmount: 0.72,
      gtaoToggle: true,
      motionBlurToggle: true,
      agxToggle: true,
      agxMix: 0.96,
      agxContrast: 1.14,
      agxSaturation: 1.18,
      vignetteStrength: 0.21,
      iblDiffuseIntensity: 0.62,
      iblSpecIntensity: 0.92,
      fogStartDist: 18.0,
      fogSunScatter: 0.68,
      rippleStrength: 1.45,
      rippleScale: 0.28,
      ssrStrength: 0.96,
      bloomStrength: 0.20,
      streakStrength: 0.12,
      deckY: 2.6,
      seaY: 0.0,
      sunElevation: (9 * Math.PI) / 180,
      sunAzimuth: 0.88,
      exposure: 1.08,
      autoExposureToggle: false,
      sunFlareStrength: 0.92,
      lensDirtStrength: 0.68,
      weatheringStrength: 0.95,
      fogDensity: 0.0046,
      fogHeightFalloff: 0.110,
    });
    renderer.ssrStrength = 0.96;

    const bakeSize = Math.min(mobile ? 512 : 2048, renderer.preset.pbrTexSize || (mobile ? 512 : 1024));
    bootMsg.textContent = `正在通过 WebGPU Compute Shader 烘焙 16 层 ${bakeSize}px 工业 PBR 贴图...`;
    const pbrBank = bakeHarborPBRBank(gpu.device, renderer.mipPipeline, renderer.mipSampler, bakeSize);

    bootMsg.textContent = "正在生成零外部资产雨港码头、重装机甲与第一人称脉冲步枪...";
    const sceneData = createIndustrialYardScene(pbrBank);
    renderer.deckY = sceneData.deckY;
    renderer.planarY = sceneData.planarY;
    renderer.extraLights = sceneData.lights;

    const worldObj = renderer.addGLTF(sceneData.worldAsset, {
      name: "harbor_world",
      castShadow: true,
      playAnimation: false,
    });
    const combatObj = renderer.addGLTF(sceneData.combatAsset, {
      name: "harbor_combat_dyn",
      castShadow: true,
      externalSync: true,
      playAnimation: false,
    });
    const vmObj = renderer.addGLTF(sceneData.vmAsset, {
      name: "harbor_vm_rifle",
      castShadow: false,
      isViewModel: true,
      externalSync: true,
      playAnimation: false,
    });

    const totalTrisK = Math.round(
      ((sceneData.worldAsset.totalTriangles || 0) +
       (sceneData.combatAsset.totalTriangles || 0) +
       (sceneData.vmAsset.totalTriangles || 0)) / 1000
    );

    const doResize = () => {
      const { width, height } = computeRenderResolution(window.innerWidth, window.innerHeight, renderer.presetId);
      renderer.resize(width, height);
    };
    doResize();
    window.addEventListener("resize", doResize);

    bootMsg.textContent = "正在异步并行预热 WebGPU 渲染管线与 GPURenderBundle...";
    const warm = await renderer.warmupPipelinesAsync();

    let hasProfiler = false;
    /* @APEIRON_DEBUG_START */
    const profiler = new ApeironProfiler(renderer);
    hasProfiler = true;
    /* @APEIRON_DEBUG_END */

    const audio = new PortSoundscape();
    let audioUnlocked = false;
    const ensureAudio = () => {
      if (audioUnlocked) return;
      audioUnlocked = true;
      audio.setEnabled(true);
      audio.setRainAmount(renderer.rainToggle ? renderer.rainAmount : 0);
      syncUI();
    };

    let camMode = benchMode ? "orbit" : "fps"; // "fps" | "free" | "orbit"
    let activeWeather = "sunset";
    let hitTimer = 0;
    let dmgTimer = 0;
    let missionState = "active";
    let panelHidden = mobile;
    if (panelHidden) panelEl.classList.add("hidden");

    // 自由飞行相机状态
    const freePos = new Float32Array([-1.2, sceneData.deckY + 4.2, 16.0]);
    let freeYaw = 0.12;
    let freePitch = -0.18;
    let freeDrag = false;
    let freeLx = 0, freeLy = 0;
    const freeKeys = new Set();
    window.addEventListener("keydown", (e) => {
      freeKeys.add(e.code);
      if (e.code === "KeyH") {
        panelHidden = !panelHidden;
        panelEl.classList.toggle("hidden", panelHidden);
        syncUI();
      } else if (e.code === "KeyM") {
        audioUnlocked = true;
        audio.setEnabled(!audio.enabled);
        audio.setRainAmount(renderer.rainToggle ? renderer.rainAmount : 0);
        syncUI();
      }
    });
    window.addEventListener("keyup", (e) => freeKeys.delete(e.code));
    canvas.addEventListener("mousedown", (e) => {
      if (camMode === "free" && e.button === 0) {
        freeDrag = true; freeLx = e.clientX; freeLy = e.clientY;
      }
    });
    window.addEventListener("mouseup", () => { freeDrag = false; });
    window.addEventListener("mousemove", (e) => {
      if (camMode !== "free" || !freeDrag) return;
      const dx = e.clientX - freeLx, dy = e.clientY - freeLy;
      freeLx = e.clientX; freeLy = e.clientY;
      freeYaw -= dx * 0.004;
      freePitch = Math.max(-1.42, Math.min(1.42, freePitch - dy * 0.004));
    });

    // 控件引用（提前初始化，避免构造 combat 时回调触发 TDZ）
    const camBtns = Array.from(document.querySelectorAll("#cam-row button[data-cam]"));
    const weatherBtns = Array.from(document.querySelectorAll("#weather-row button[data-w]"));
    const presetSel = document.getElementById("preset-sel");
    const btnSsr = document.getElementById("btn-ssr");
    const btnPlanar = document.getElementById("btn-planar");
    const btnRain = document.getElementById("btn-rain");
    const btnGtao = document.getElementById("btn-gtao");
    const btnMb = document.getElementById("btn-mb");
    const btnCombat = document.getElementById("btn-combat");
    const btnAgx = document.getElementById("btn-agx");
    const btnTac = document.getElementById("btn-tac");
    const btnReset = document.getElementById("btn-reset");
    const btnProf = document.getElementById("btn-prof");
    const btnAudio = document.getElementById("btn-audio");
    const btnHide = document.getElementById("btn-hide");
    const slRain = document.getElementById("sl-rain");
    const valRain = document.getElementById("val-rain");
    const slSun = document.getElementById("sl-sun");
    const valSun = document.getElementById("val-sun");
    const slExp = document.getElementById("sl-exp");
    const valExp = document.getElementById("val-exp");

    let combat = null;

    const updateBanner = () => {
      if (benchMode || camMode !== "fps" || (combat && !combat.enabled)) {
        bannerEl.classList.add("hide");
        return;
      }
      if (missionState === "victory") {
        bannerTitle.textContent = "任务完成 · 北港 04 泊位已肃清";
        bannerSub.textContent = "按 F 键或点击左侧「重置战局」重新开始实战";
        bannerEl.classList.remove("hide");
      } else if (missionState === "defeated") {
        bannerTitle.textContent = "护甲击穿 · 战术撤离";
        bannerSub.textContent = "按 F 键或点击左侧「重置战局」重新部署";
        bannerEl.classList.remove("hide");
      } else {
        bannerEl.classList.add("hide");
      }
    };

    const syncUI = () => {
      const combatOn = combat ? combat.enabled : true;
      const tacOn = combat ? combat.tacLightOn : false;
      for (const b of camBtns) b.classList.toggle("on", b.dataset.cam === camMode);
      for (const b of weatherBtns) b.classList.toggle("amber", b.dataset.w === activeWeather);
      presetSel.value = renderer.presetId;

      btnSsr.classList.toggle("on", renderer.ssrToggle && !renderer.planarToggle);
      btnSsr.textContent = `SSR 倒影: ${renderer.ssrToggle && !renderer.planarToggle ? "开" : "关"}`;
      btnPlanar.classList.toggle("on", renderer.planarToggle);
      btnPlanar.textContent = `平面镜像反射: ${renderer.planarToggle ? "开" : "关"}`;
      btnRain.classList.toggle("on", renderer.rainToggle);
      btnRain.textContent = `共享雨洼湿滑: ${renderer.rainToggle ? "开" : "关"}`;
      btnGtao.classList.toggle("on", renderer.gtaoToggle);
      btnGtao.textContent = `共享 GTAO: ${renderer.gtaoToggle ? "开" : "关"}`;
      btnMb.classList.toggle("on", renderer.motionBlurToggle);
      btnMb.textContent = `运动模糊: ${renderer.motionBlurToggle ? "开" : "关"}`;
      btnCombat.classList.toggle("amber", combatOn);
      btnCombat.textContent = `脉冲枪战模式: ${combatOn ? "开" : "关"}`;
      btnAgx.classList.toggle("on", renderer.agxToggle);
      btnAgx.textContent = `调色: ${renderer.agxToggle ? "AgX 电影" : "ACES 标准"}`;
      btnTac.classList.toggle("on", tacOn);
      btnTac.textContent = `战术枪灯: ${tacOn ? "开" : "关"}`;
      btnAudio.classList.toggle("on", audio.enabled);
      btnAudio.textContent = `环境音效: ${audio.enabled ? "开" : "关"} (M)`;
      btnHide.textContent = panelHidden ? "展开面板 (H)" : "隐藏面板 (H)";

      const rPct = Math.round(renderer.rainAmount * 100);
      const sDeg = Math.round((renderer.sunElevation * 180) / Math.PI);
      slRain.value = String(rPct);
      valRain.textContent = `${rPct}%`;
      slSun.value = String(sDeg);
      valSun.textContent = `${sDeg}°`;
      slExp.value = renderer.exposure.toFixed(2);
      valExp.textContent = renderer.exposure.toFixed(2);

      const showCombatHud = combatOn && camMode === "fps";
      combatBarEl.classList.toggle("hide", !showCombatHud);
      missionBoxEl.style.display = combatOn ? "block" : "none";
    };

    const fpsCtrl = new FPSController(canvas, {
      deckY: sceneData.deckY,
      bounds: sceneData.walkBounds,
      colliders: sceneData.colliders,
      surfaceZones: sceneData.surfaceZones,
      defaultSurface: "asphalt",
      startPos: [-1.2, sceneData.deckY, 15.6],
      startYaw: 0.10,
      startPitch: -0.02,
      onFootstep: (surface, vol) => {
        if (audio.enabled) audio.playFootstep(surface, vol);
      },
      onLockChange: (locked) => {
        if (locked) ensureAudio();
        updateBanner();
      },
    });
    fpsCtrl.setActive(camMode === "fps");

    let lastHpPctStr = "";
    let lastHpBg = "";
    let lastHpNum = "";
    let lastAmmoNum = "";
    let lastAmmoSub = "";
    let lastJammersTxt = "";
    let lastHostilesTxt = "";
    let lastTimeTxt = "";
    let lastMissionState = "";
    combat = new HarborCombatSystem(sceneData, renderer, combatObj, vmObj, fpsCtrl, audio, {
      onHudUpdate: (st) => {
        const stateChanged = st.missionState !== lastMissionState;
        missionState = st.missionState;
        lastMissionState = st.missionState;
        const hpPct = Math.max(0, Math.min(100, (st.hp / Math.max(1, st.maxHp)) * 100));
        const hpPctStr = `${hpPct.toFixed(1)}%`;
        if (hpPctStr !== lastHpPctStr) {
          lastHpPctStr = hpPctStr;
          hpFillEl.style.width = hpPctStr;
        }
        const hpBg = hpPct > 45
          ? "linear-gradient(90deg, #10b981, #34d399)"
          : (hpPct > 22 ? "linear-gradient(90deg, #d97706, #fbbf24)" : "linear-gradient(90deg, #dc2626, #f87171)");
        if (hpBg !== lastHpBg) {
          lastHpBg = hpBg;
          hpFillEl.style.background = hpBg;
        }
        const hpNum = String(st.hp);
        if (hpNum !== lastHpNum) { lastHpNum = hpNum; hpNumEl.textContent = hpNum; }
        const ammoNum = st.reloading ? "RELOAD" : `${st.ammo} / ${st.magSize}`;
        if (ammoNum !== lastAmmoNum) { lastAmmoNum = ammoNum; ammoNumEl.textContent = ammoNum; }
        const ammoSub = st.reloading ? "正在更换脉冲弹匣..." : "M41-APEIRON · PULSE";
        if (ammoSub !== lastAmmoSub) { lastAmmoSub = ammoSub; ammoSubEl.textContent = ammoSub; }
        const jTxt = `干扰信标: ${st.remJammers} / ${st.totalJammers}`;
        if (jTxt !== lastJammersTxt) { lastJammersTxt = jTxt; mJammersEl.textContent = jTxt; }
        const hTxt = `敌方单位: ${st.remHostiles} / ${st.totalHostiles}`;
        if (hTxt !== lastHostilesTxt) { lastHostilesTxt = hTxt; mHostilesEl.textContent = hTxt; }
        const tTxt = `用时: ${formatClock(st.missionTime)}`;
        if (tTxt !== lastTimeTxt) { lastTimeTxt = tTxt; mTimeEl.textContent = tTxt; }
        if (stateChanged) updateBanner();
      },
      onHitMarker: (killed) => {
        hitTimer = killed ? 0.22 : 0.13;
        hitmarkerEl.classList.toggle("kill", !!killed);
        hitmarkerEl.classList.add("on");
      },
      onPlayerDamage: () => {
        dmgTimer = 0.28;
        dmgVignetteEl.classList.add("on");
      },
      onMissionEvent: (ev) => {
        if (ev === "victory") missionState = "victory";
        else if (ev === "defeated") missionState = "defeated";
        else if (ev === "reset") missionState = "active";
        updateBanner();
      },
    });

    const touchCtrl = new TouchControls({
      showCombat: true,
      onFirstTouch: () => ensureAudio(),
      onMove: (moveF, moveR) => {
        fpsCtrl.touchMoveF = moveF;
        fpsCtrl.touchMoveR = moveR;
      },
      onLook: (dx, dy) => fpsCtrl.addLookDelta(dx, dy),
      onJump: () => fpsCtrl.jump(),
      onSprintChange: (on) => { fpsCtrl.touchSprint = on; },
      onCrouchChange: (on) => { fpsCtrl.touchCrouch = on; },
      onFireChange: (on) => { combat.touchFire = on; },
      onReload: () => combat.startReload(),
    });
    touchCtrl.setEnabled(mobile && camMode === "fps");

    const setCamMode = (mode) => {
      camMode = mode;
      fpsCtrl.setActive(mode === "fps");
      touchCtrl.setEnabled(mobile && mode === "fps");
      if (mode === "free") {
        freePos[0] = fpsCtrl.pos[0];
        freePos[1] = Math.max(sceneData.deckY + 2.4, fpsCtrl.pos[1] + 2.0);
        freePos[2] = fpsCtrl.pos[2];
        freeYaw = fpsCtrl.yaw;
        freePitch = fpsCtrl.pitch;
      }
      updateBanner();
      syncUI();
    };

    const applyWeather = (key) => {
      const w = WEATHER_PRESETS[key];
      if (!w) return;
      activeWeather = key;
      renderer.sunElevation = (w.sunDeg * Math.PI) / 180;
      if (w.sunAzim !== undefined) renderer.sunAzimuth = w.sunAzim;
      renderer.rainAmount = w.rainPct / 100;
      renderer.rainToggle = w.rainPct > 0;
      renderer.exposure = w.exp;
      renderer.fogDensity = w.fog;
      renderer.fogHeightFalloff = w.fogFalloff;
      audio.setRainAmount(renderer.rainToggle ? renderer.rainAmount : 0);
      syncUI();
    };

    // 阻止面板内点击透传到画布误开火
    panelEl.addEventListener("mousedown", (e) => e.stopPropagation());
    document.getElementById("top-right").addEventListener("mousedown", (e) => e.stopPropagation());

    for (const b of camBtns) b.addEventListener("click", () => setCamMode(b.dataset.cam));
    for (const b of weatherBtns) b.addEventListener("click", () => applyWeather(b.dataset.w));
    presetSel.addEventListener("change", () => {
      renderer.applyPreset(presetSel.value);
      doResize();
      syncUI();
    });
    btnSsr.addEventListener("click", () => {
      if (renderer.planarToggle) {
        renderer.planarToggle = false;
        renderer.ssrToggle = true;
      } else {
        renderer.ssrToggle = !renderer.ssrToggle;
      }
      syncUI();
    });
    btnPlanar.addEventListener("click", () => {
      renderer.planarToggle = !renderer.planarToggle;
      if (renderer.planarToggle) renderer.ssrToggle = false;
      syncUI();
    });
    btnRain.addEventListener("click", () => {
      renderer.rainToggle = !renderer.rainToggle;
      if (renderer.rainToggle && renderer.rainAmount < 0.1) renderer.rainAmount = 0.75;
      audio.setRainAmount(renderer.rainToggle ? renderer.rainAmount : 0);
      syncUI();
    });
    btnGtao.addEventListener("click", () => { renderer.gtaoToggle = !renderer.gtaoToggle; syncUI(); });
    btnMb.addEventListener("click", () => { renderer.motionBlurToggle = !renderer.motionBlurToggle; syncUI(); });
    btnCombat.addEventListener("click", () => {
      combat.setEnabled(!combat.enabled);
      updateBanner();
      syncUI();
    });
    btnAgx.addEventListener("click", () => { renderer.agxToggle = !renderer.agxToggle; syncUI(); });
    btnTac.addEventListener("click", () => {
      combat.tacLightOn = !combat.tacLightOn;
      if (audio.playFlashlightClick) audio.playFlashlightClick();
      syncUI();
    });
    btnReset.addEventListener("click", () => {
      fpsCtrl.teleport(-1.2, 15.6, 0.10, -0.02);
      combat.setEnabled(true);
      if (camMode !== "fps") setCamMode("fps");
      updateBanner();
      syncUI();
    });
    if (!hasProfiler) {
      btnProf.textContent = "全屏沉浸 (F11)";
    }
    btnProf.addEventListener("click", () => {
      if (hasProfiler) {
        /* @APEIRON_DEBUG_START */
        profiler.toggle();
        /* @APEIRON_DEBUG_END */
      } else if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });
    btnAudio.addEventListener("click", () => {
      audioUnlocked = true;
      audio.setEnabled(!audio.enabled);
      audio.setRainAmount(renderer.rainToggle ? renderer.rainAmount : 0);
      syncUI();
    });
    btnHide.addEventListener("click", () => {
      panelHidden = !panelHidden;
      panelEl.classList.toggle("hidden", panelHidden);
      syncUI();
    });

    slRain.addEventListener("input", () => {
      activeWeather = "";
      renderer.rainAmount = Number(slRain.value) / 100;
      renderer.rainToggle = renderer.rainAmount > 0.01;
      audio.setRainAmount(renderer.rainToggle ? renderer.rainAmount : 0);
      syncUI();
    });
    slSun.addEventListener("input", () => {
      activeWeather = "";
      renderer.sunElevation = (Number(slSun.value) * Math.PI) / 180;
      syncUI();
    });
    slExp.addEventListener("input", () => {
      activeWeather = "";
      renderer.exposure = Number(slExp.value);
      syncUI();
    });

    syncUI();
    updateBanner();

    bootEl.classList.add("done");
    setTimeout(() => { bootEl.style.display = "none"; }, 400);

    // 静态硬件/烘焙统计一次性写入 DOM（避免每 380ms 无效重排）
    const initStats = renderer.getStats();
    stGpuEl.textContent = initStats.gpuName || "WebGPU";
    stResEl.textContent = `${initStats.res[0]}×${initStats.res[1]} (${renderer.presetId})`;
    stSceneEl.textContent = `~${totalTrisK}K面 · 烘${pbrBank.bakeMs.toFixed(0)}ms · 预${warm.ms.toFixed(0)}ms`;

    // 零 GC 预分配帧矩阵与向量
    const eye = new Float32Array(3);
    const target = new Float32Array(3);
    const upVec = new Float32Array([0, 1, 0]);
    const viewMat = new Float32Array(16);
    const projMat = new Float32Array(16);
    const viewProjMat = new Float32Array(16);
    const dtHist = new Float32Array(120);
    const dtSorted = new Float32Array(120);
    let dtHead = 0, dtCount = 0, warmupFrames = 0;

    let prevMs = 0;
    let fpsSmooth = 0;
    let hudAccMs = 0;
    let tSec = 0;
    let rafId = 0;
    let lastCrosshairOn = null;
    let lastResTxt = stResEl.textContent;
    let lastFpsTxt = "";
    let lastGpuMsTxt = "";

    const scheduleRaf = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(frame);
    };

    const frame = (nowMs) => {
      rafId = 0;
      /* @APEIRON_DEBUG_START */
      profiler.beginFrame();
      /* @APEIRON_DEBUG_END */

      const rawMs = prevMs > 0 ? (nowMs - prevMs) : 16.667;
      prevMs = nowMs;
      const dt = Math.min(0.05, Math.max(0.0005, rawMs * 0.001));
      tSec += dt;
      // 跳过启动前 3 帧暖机与切标签页恢复帧（>120ms），避免单次外部暂停污染 1% Low
      if (warmupFrames < 3) {
        warmupFrames++;
      } else if (rawMs > 0.5 && rawMs < 120.0) {
        const instFps = 1000 / rawMs;
        fpsSmooth = fpsSmooth ? (fpsSmooth * 0.92 + instFps * 0.08) : instFps;
        dtHist[dtHead] = rawMs;
        dtHead = (dtHead + 1) % dtHist.length;
        if (dtCount < dtHist.length) dtCount++;
      }

      if (hitTimer > 0) {
        hitTimer -= dt;
        if (hitTimer <= 0) hitmarkerEl.classList.remove("on");
      }
      if (dmgTimer > 0) {
        dmgTimer -= dt;
        if (dmgTimer <= 0) dmgVignetteEl.classList.remove("on");
      }

      if (camMode === "orbit") {
        const ang = tSec * 0.22;
        eye[0] = Math.sin(ang) * 18.5;
        eye[1] = sceneData.deckY + 4.8 + Math.sin(tSec * 0.5) * 0.9;
        eye[2] = Math.cos(ang) * 15.5;
        target[0] = 0; target[1] = sceneData.deckY + 1.8; target[2] = 1.5;
        combat.update(dt, eye, "orbit", tSec);
      } else if (camMode === "free") {
        const fx = -Math.sin(freeYaw) * Math.cos(freePitch);
        const fy =  Math.sin(freePitch);
        const fz = -Math.cos(freeYaw) * Math.cos(freePitch);
        const rx =  Math.cos(freeYaw), rz = -Math.sin(freeYaw);
        const spd = (freeKeys.has("ShiftLeft") || freeKeys.has("ShiftRight") ? 18.0 : 8.5) * dt;
        if (freeKeys.has("KeyW")) { freePos[0] += fx * spd; freePos[1] += fy * spd; freePos[2] += fz * spd; }
        if (freeKeys.has("KeyS")) { freePos[0] -= fx * spd; freePos[1] -= fy * spd; freePos[2] -= fz * spd; }
        if (freeKeys.has("KeyD")) { freePos[0] += rx * spd; freePos[2] += rz * spd; }
        if (freeKeys.has("KeyA")) { freePos[0] -= rx * spd; freePos[2] -= rz * spd; }
        if (freeKeys.has("Space") || freeKeys.has("KeyE")) freePos[1] += spd;
        if (freeKeys.has("KeyC") || freeKeys.has("KeyQ")) freePos[1] -= spd;
        freePos[1] = Math.max(0.8, Math.min(48.0, freePos[1]));
        eye[0] = freePos[0]; eye[1] = freePos[1]; eye[2] = freePos[2];
        target[0] = eye[0] + fx * 10; target[1] = eye[1] + fy * 10; target[2] = eye[2] + fz * 10;
        combat.update(dt, eye, "orbit", tSec);
      } else {
        fpsCtrl.update(dt, eye, target, tSec);
        combat.update(dt, eye, "fps", tSec);
      }

      if (audio.enabled) audio.update(dt);

      const fovY = (camMode === "fps" && combat.enabled) ? combat.getDynamicFovY() : ((54 * Math.PI) / 180);
      renderer.viewModelFov = fovY;
      const showCrosshair = (camMode === "fps" && combat.enabled && combat.adsFactor < 0.55);
      if (showCrosshair !== lastCrosshairOn) {
        lastCrosshairOn = showCrosshair;
        crosshairEl.style.opacity = showCrosshair ? "1" : "0";
      }

      const aspect = (canvas.width || 1) / Math.max(1, canvas.height || 1);
      lookAt(viewMat, eye, target, upVec);
      perspectiveReverseZ(projMat, fovY, aspect, 0.08, 450.0);
      multiplyMat4(viewProjMat, projMat, viewMat);

      renderer.render(viewMat, projMat, viewProjMat, eye, fovY, aspect, tSec);

      /* @APEIRON_DEBUG_START */
      profiler.endFrame();
      /* @APEIRON_DEBUG_END */

      hudAccMs += dt * 1000;
      if (hudAccMs >= 420) {
        hudAccMs = 0;
        if (!panelHidden && dtCount > 0) {
          const st = renderer.getStats();
          for (let i = 0; i < dtCount; i++) dtSorted[i] = dtHist[i];
          const viewSort = dtSorted.subarray(0, dtCount);
          viewSort.sort();
          // 严格 P99（1% Low）统计：取第 99 百分位帧耗时，过滤极偶然单帧 OS 调度毛刺
          const p99Idx = Math.min(dtCount - 1, Math.floor((dtCount - 1) * 0.99));
          const p99Ms = viewSort[p99Idx];
          const lowFps = p99Ms > 0.1 ? (1000 / p99Ms) : fpsSmooth;
          const pt = st.passTimesMs || {};
          const fmtP = (v) => (typeof v === "number" && v >= 0) ? v.toFixed(1) : "-";
          const resTxt = `${st.res[0]}×${st.res[1]} (${renderer.presetId})`;
          if (resTxt !== lastResTxt) { lastResTxt = resTxt; stResEl.textContent = resTxt; }
          const fpsTxt = `${fpsSmooth.toFixed(0)} FPS / ${lowFps.toFixed(0)}`;
          if (fpsTxt !== lastFpsTxt) { lastFpsTxt = fpsTxt; stFpsEl.textContent = fpsTxt; }
          const gpuMsTxt = `${fmtP(pt.shadow)} / ${fmtP(pt.preGtao)} / ${fmtP(pt.pbrSsr)} / ${fmtP(pt.fogPost)} ms`;
          if (gpuMsTxt !== lastGpuMsTxt) { lastGpuMsTxt = gpuMsTxt; stGpuMsEl.textContent = gpuMsTxt; }
        }
      }

      renderer.scheduleNextFrame(scheduleRaf);
    };

    window.__apeironHarbor = { version: APEIRON_VERSION, renderer, worldObj, combatObj, vmObj, combat, fpsCtrl, audio };
    scheduleRaf();
  } catch (err) {
    fail(err);
  }
}
