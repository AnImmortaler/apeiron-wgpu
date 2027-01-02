// APEIRON-WGPU v0.0.1 — Zero-Asset Pure WebGPU 3D Starter Showcase
// Demonstrates: Procedural GPU PBR Texture Baking, 4x MSAA, 2048 CSM Shadows,
// 5-Tap Planar Reflections (+ clip-distances), Hi-Z Culling, shader-f16,
// RenderBundles, GPU Vertex Pulse, Dynamic Point Lights, GPU Particles & F3 Profiler.

import {
  APEIRON_VERSION,
  createGPUContext,
  ApeironRenderer,
  WebGPUTextureBaker,
  createProceduralAsset,
  createPlane,
  createBox,
  createSphere,
  createCapsule,
  createTorus,
  createLathe,
  createCatmullRomTube,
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

// Pure-code procedural wet basalt plaza floor shader (transpiled to WGSL by WebGPUTextureBaker)
const PLAZA_TILE_SHADER = `
void surf(vec2 uv) {
  vec2 g = uv * 6.0;
  vec2 cell = floor(g);
  vec2 f = fract(g);
  float seamX = smoothstep(0.0, 0.022, f.x) * smoothstep(0.0, 0.022, 1.0 - f.x);
  float seamY = smoothstep(0.0, 0.022, f.y) * smoothstep(0.0, 0.022, 1.0 - f.y);
  float tile = seamX * seamY;

  float tileTone = h3(cell, vec2(6.0, 6.0), 3.0).x;
  float macro = fbm(uv, vec2(4.0, 4.0), 4, 11.0);
  float fine = fbm(uv, vec2(24.0, 24.0), 3, 29.0);
  float puddle = smoothstep(0.46, 0.62, macro);

  vec3 drySlate = mix(vec3(0.068, 0.080, 0.098), vec3(0.132, 0.148, 0.172), fine * 0.72 + tileTone * 0.28);
  vec3 seamCol = vec3(0.028, 0.034, 0.044);
  vec3 col = mix(seamCol, drySlate, tile);
  col = mix(col, col * 0.56, puddle * 0.85);

  float rough = mix(0.46, 0.24, fine);
  rough = mix(0.68, rough, tile);
  rough = mix(rough, 0.065, puddle);

  float h = mix(0.18, 0.55 + fine * 0.30, tile);
  h = mix(h, 0.28, puddle * 0.72);
  float ao = mix(0.46, 0.94, tile);
  emit(col, 1.0, h, ao, rough, 0.04);
}
`;

function createSoftGlowAtlas(size = 64) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const ctx = cv.getContext("2d");
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, "rgba(255,255,255,1)");
  grad.addColorStop(0.32, "rgba(255,255,255,0.65)");
  grad.addColorStop(0.75, "rgba(255,255,255,0.12)");
  grad.addColorStop(1.0, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return cv;
}

function setAxisAngleQuat(out, ax, ay, az, angle) {
  const inv = 1.0 / Math.max(1e-6, Math.hypot(ax, ay, az));
  const half = angle * 0.5;
  const s = Math.sin(half) * inv;
  out[0] = ax * s;
  out[1] = ay * s;
  out[2] = az * s;
  out[3] = Math.cos(half);
}

function buildStarterScene(baker) {
  const scene = createProceduralAsset("apeiron_starter_plaza");

  // 1. GPU-bake 1024x1024 wet basalt plaza PBR maps (albedo + ORM + Sobel normal, 0 external files)
  const plazaMaps = baker.bakeSurfacePBR({
    width: 1024,
    height: 1024,
    fragmentShader: PLAZA_TILE_SHADER,
    seed: 17.0,
    normalStrength: [2.6, 2.6],
  });

  // Materials
  const mPlaza = scene.addMaterial({
    name: "wet_basalt_plaza",
    albedo: plazaMaps.albedo,
    orm: plazaMaps.orm,
    normal: plazaMaps.normal,
    uvScale: [0.15, 0.15],
    metallic: 0.10,
    roughness: 0.95,
    normalScale: 1.0,
    macroParams: [0.16, 0.14, 0.08, 0.0],
    wetParams: [0.35, 0.58, 0.72, 0.75],
    detailParams: [0, 0, 0, 0],
  });
  const mGold = scene.addMaterial({
    name: "brushed_gold",
    baseColor: [0.96, 0.76, 0.34, 1.0],
    metallic: 0.96,
    roughness: 0.16,
  });
  const mTitanium = scene.addMaterial({
    name: "dark_titanium",
    baseColor: [0.22, 0.26, 0.33, 1.0],
    metallic: 0.88,
    roughness: 0.26,
  });
  const mStone = scene.addMaterial({
    name: "architectural_concrete",
    baseColor: [0.42, 0.45, 0.50, 1.0],
    metallic: 0.04,
    roughness: 0.74,
    macroParams: [0.14, 0.10, 0.18, 0.15],
  });
  const mBeaconCyan = scene.addMaterial({
    name: "beacon_cyan_pulse",
    baseColor: [0.15, 0.85, 1.0, 1.0],
    emissive: [0.18, 0.88, 1.0],
    emissiveStrength: 5.5,
    unlit: true,
    pulse: true,
  });
  const mBeaconAmber = scene.addMaterial({
    name: "beacon_amber_pulse",
    baseColor: [1.0, 0.62, 0.18, 1.0],
    emissive: [1.0, 0.56, 0.14],
    emissiveStrength: 5.5,
    unlit: true,
    pulse: true,
  });

  // Procedural meshes via proc_geo_core.js
  const pFloor = scene.addPrimitive(createPlane(260, 260, 1, 1, { color: [1, 1, 1] }));
  const pPedestal = scene.addPrimitive(createLathe([
    [0.0, 0.0], [2.4, 0.0], [2.35, 0.32], [1.95, 0.50], [1.85, 0.95], [1.55, 1.08], [0.0, 1.08],
  ], 36, { color: [0.88, 0.90, 0.94] }));
  const pOuterRing = scene.addPrimitive(createTorus(2.35, 0.24, 24, 56, { color: [1, 1, 1] }));
  const pInnerRing = scene.addPrimitive(createTorus(1.42, 0.15, 20, 44, { color: [1, 1, 1] }));
  const pCoreSphere = scene.addPrimitive(createSphere(0.72, 36, 24, { color: [1, 1, 1] }));
  const pPillar = scene.addPrimitive(createBox(1.15, 7.2, 1.15, { pivot: "bottom", color: [0.92, 0.94, 0.96] }));
  const pBeam = scene.addPrimitive(createBox(12.8, 0.65, 1.25, { color: [0.85, 0.88, 0.92] }));
  const pCalibSphere = scene.addPrimitive(createSphere(0.46, 28, 18, { color: [1, 1, 1] }));
  const pArchTube = scene.addPrimitive(createCatmullRomTube([
    [-8.5, 0.0, -7.5], [-6.8, 5.4, -7.5], [0.0, 7.6, -7.5], [6.8, 5.4, -7.5], [8.5, 0.0, -7.5],
  ], 0.22, { tubularSegs: 80, radialSegs: 24, color: [0.9, 0.92, 0.96] }));

  // Wet plaza ground at y = 0 (aligned with planarY = 0)
  scene.addInstance({ name: "plaza_floor", primId: pFloor, materialIndex: mPlaza, position: [0, 0, 0] });

  // Central monument
  scene.addInstance({ name: "center_pedestal", primId: pPedestal, materialIndex: mStone, position: [0, 0, 0] });
  const outerRingNode = scene.addInstance({ name: "hero_outer_ring", primId: pOuterRing, materialIndex: mGold, position: [0, 3.85, 0], rotation: [0.32, 0, 0] });
  const innerRingNode = scene.addInstance({ name: "hero_inner_ring", primId: pInnerRing, materialIndex: mTitanium, position: [0, 3.85, 0], rotation: [0.9, 0.4, 0.2] });
  const coreNode = scene.addInstance({ name: "hero_core", primId: pCoreSphere, materialIndex: mGold, position: [0, 3.85, 0] });

  // Architectural colonnade & arch framing
  scene.addInstance({ name: "rear_arch", primId: pArchTube, materialIndex: mTitanium, position: [0, 0, 0] });
  const pillarCoords = [
    [-9.5, -5.5], [-9.5, 0.0], [-9.5, 5.5],
    [9.5, -5.5],  [9.5, 0.0],  [9.5, 5.5],
  ];
  for (let i = 0; i < pillarCoords.length; i++) {
    const [px, pz] = pillarCoords[i];
    scene.addInstance({ name: `pillar_${i}`, primId: pPillar, materialIndex: mStone, position: [px, 0, pz] });
  }
  scene.addInstance({ name: "lintel_left", primId: pBeam, materialIndex: mTitanium, position: [-9.5, 7.45, 0], rotation: [0, Math.PI * 0.5, 0] });
  scene.addInstance({ name: "lintel_right", primId: pBeam, materialIndex: mTitanium, position: [9.5, 7.45, 0], rotation: [0, Math.PI * 0.5, 0] });

  // PBR Material Calibration Spheres (roughness 0.08 -> 0.83)
  for (let i = 0; i < 6; i++) {
    const rough = 0.08 + i * 0.15;
    const isMetal = i % 2 === 0;
    const matIdx = scene.addMaterial({
      name: `calib_${i}`,
      baseColor: isMetal ? [0.86, 0.89, 0.94, 1.0] : [0.76, 0.22, 0.18, 1.0],
      metallic: isMetal ? 0.95 : 0.02,
      roughness: rough,
    });
    scene.addInstance({
      name: `calib_sphere_${i}`,
      primId: pCalibSphere,
      materialIndex: matIdx,
      position: [-4.5 + i * 1.8, 0.46, 5.6],
    });
  }

  // 4 GPU Vertex-Pulsing Beacons (zero CPU writeBuffer upload!)
  const beaconCoords = [[-6.2, 1.2, -5.0], [6.2, 1.2, -5.0], [-6.2, 1.2, 4.8], [6.2, 1.2, 4.8]];
  for (let i = 0; i < beaconCoords.length; i++) {
    const [bx, by, bz] = beaconCoords[i];
    const pPulseCap = scene.addPrimitive(
      createCapsule(0.18, 0.55, 8, 16, { color: [1, 1, 1] }),
      { pulse: [1.8 + i * 0.35, i * 0.25, 0.42] }
    );
    scene.addInstance({ name: `beacon_base_${i}`, primId: pCalibSphere, materialIndex: mTitanium, position: [bx, 0.28, bz], scale: [1.0, 0.55, 1.0] });
    scene.addInstance({
      name: `beacon_${i}`,
      primId: pPulseCap,
      materialIndex: i % 2 === 0 ? mBeaconCyan : mBeaconAmber,
      position: [bx, by, bz],
    });
  }

  return {
    asset: scene.build(),
    animatedNodes: { outerRingNode, innerRingNode, coreNode },
    bakeMs: baker.stats.totalMs,
  };
}

export async function startStarterApp() {
  const canvas = document.getElementById("gl");
  const hudMeta = document.getElementById("hud-meta");
  const bootEl = document.getElementById("boot");
  const bootMsg = document.getElementById("boot-msg");
  const fatalEl = document.getElementById("fatal");

  const fail = (err) => {
    const msg = err && err.message ? err.message : String(err);
    fatalEl.style.display = "block";
    fatalEl.textContent = `APEIRON-WGPU 启动失败：${msg}`;
    if (bootEl) bootEl.classList.add("done");
    console.error("[APEIRON-Starter]", err);
  };

  try {
    const qs = new URLSearchParams(location.search);
    const gpu = await createGPUContext(canvas);
    const initialPreset = qs.get("quality") || gpu.recommendedPreset || "high";

    const renderer = new ApeironRenderer(gpu, canvas, {
      preset: initialPreset,
      planarShaders: { buildPlanarSceneWgsl, PLANAR_SKY_WGSL, PLANAR_MIP_CS_WGSL },
      planarToggle: true,
      planarY: 0.0,
      planarStrength: 0.78,
      planarMaxRough: 0.26,
      planarUpdateInterval: 1,
      rainToggle: true,
      rainAmount: 0.38,
      sunElevation: 0.16,
      sunAzimuth: 2.45,
      exposure: 1.05,
      fogDensity: 0.0052,
      fogStartDist: 16.0,
      fogHeightFalloff: 0.135,
    });

    bootMsg.textContent = "正在通过纯 WebGPU 烘焙程序化 PBR 纹理并构建场景...";
    const baker = new WebGPUTextureBaker(gpu.device, renderer.mipPipeline, renderer.mipSampler);
    const built = buildStarterScene(baker);
    const worldObj = renderer.addGLTF(built.asset, {
      name: "starter_plaza",
      castShadow: true,
      playAnimation: false,
    });
    baker.destroy();

    // Register lightweight GPU additive spark particles with soft radial glow atlas
    const SPARK_COUNT = 72;
    const sparkAtlas = createSoftGlowAtlas(64);
    const sparkBatch = renderer.registerParticleBatch({ capacity: SPARK_COUNT, lit: false, atlasImage: sparkAtlas, cols: 1, rows: 1 });
    const spPos = new Float32Array(SPARK_COUNT * 4);
    const spAxis = new Float32Array(SPARK_COUNT * 4);
    const spCol = new Float32Array(SPARK_COUNT * 4);
    const spMisc = new Float32Array(SPARK_COUNT * 4);

    // Resize & async parallel pipeline warmup (eliminates first-frame stutter)
    const doResize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, renderer.preset.dprCap || 1.5);
      renderer.resize(Math.floor(window.innerWidth * dpr), Math.floor(window.innerHeight * dpr));
    };
    doResize();
    window.addEventListener("resize", doResize);

    bootMsg.textContent = "正在异步并行预热 WebGPU 渲染管线与 RenderBundle...";
    const warm = await renderer.warmupPipelinesAsync();

    /* @APEIRON_DEBUG_START */
    const profiler = new ApeironProfiler(renderer);
    /* @APEIRON_DEBUG_END */

    // Camera & controls (Orbit + WASD)
    let autoOrbit = qs.get("bench") === "1" || qs.get("orbit") !== "0";
    let yaw = 0.58, pitch = 0.22, dist = 14.5;
    const target = [0, 2.35, 0];
    const camPos = new Float32Array(3);
    const viewMat = new Float32Array(16);
    const projMat = new Float32Array(16);
    const viewProjMat = new Float32Array(16);
    const keys = new Set();

    let dragging = false, lastX = 0, lastY = 0;
    canvas.addEventListener("pointerdown", (e) => {
      dragging = true; lastX = e.clientX; lastY = e.clientY;
      autoOrbit = false; syncButtons();
    });
    window.addEventListener("pointerup", () => { dragging = false; });
    window.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      yaw -= (e.clientX - lastX) * 0.0055;
      pitch = Math.max(0.05, Math.min(1.32, pitch + (e.clientY - lastY) * 0.0045));
      lastX = e.clientX; lastY = e.clientY;
    });
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      dist = Math.max(4.5, Math.min(34.0, dist * (1 + Math.sign(e.deltaY) * 0.08)));
    }, { passive: false });
    window.addEventListener("keydown", (e) => keys.add(e.code));
    window.addEventListener("keyup", (e) => keys.delete(e.code));

    // UI Controls
    const btnPlanar = document.getElementById("btn-planar");
    const btnRain = document.getElementById("btn-rain");
    const btnOrbit = document.getElementById("btn-orbit");
    const presetBtns = Array.from(document.querySelectorAll("#preset-row button[data-preset]"));

    const syncButtons = () => {
      for (const b of presetBtns) b.classList.toggle("on", b.dataset.preset === renderer.presetId);
      btnPlanar.classList.toggle("on", renderer.planarToggle);
      btnPlanar.textContent = `平面反射: ${renderer.planarToggle ? "开" : "关"}`;
      btnRain.classList.toggle("on", renderer.rainToggle);
      btnRain.textContent = `雨天: ${renderer.rainToggle ? "开" : "关"}`;
      btnOrbit.classList.toggle("on", autoOrbit);
      btnOrbit.textContent = `自动环绕: ${autoOrbit ? "开" : "关"}`;
    };
    for (const b of presetBtns) {
      b.addEventListener("click", () => {
        renderer.applyPreset(b.dataset.preset);
        doResize();
        syncButtons();
      });
    }
    btnPlanar.addEventListener("click", () => { renderer.planarToggle = !renderer.planarToggle; syncButtons(); });
    btnRain.addEventListener("click", () => {
      renderer.rainToggle = !renderer.rainToggle;
      renderer.rainAmount = renderer.rainToggle ? 0.38 : 0.0;
      syncButtons();
    });
    btnOrbit.addEventListener("click", () => { autoOrbit = !autoOrbit; syncButtons(); });
    syncButtons();

    bootEl.classList.add("done");
    setTimeout(() => { bootEl.style.display = "none"; }, 400);

    // Pre-allocated dynamic lights (zero per-frame allocations)
    renderer.extraLights = [
      { pos: [0, 2.8, 0], color: [0.22, 0.82, 1.0], intensity: 22, radius: 16 },
      { pos: [0, 2.8, 0], color: [1.0, 0.56, 0.18], intensity: 22, radius: 16 },
      { pos: [0, 4.6, 0], color: [0.58, 0.44, 1.0], intensity: 16, radius: 15 },
      { pos: [0, 3.2, 0], color: [0.28, 1.0, 0.72], intensity: 14, radius: 14 },
    ];

    let prevMs = performance.now();
    let fpsSmooth = 0;
    let hudAccMs = 0;
    let tSec = 0;
    let rafId = 0;

    const scheduleRaf = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(frame);
    };

    const frame = (nowMs) => {
      rafId = 0;
      /* @APEIRON_DEBUG_START */
      profiler.beginFrame();
      /* @APEIRON_DEBUG_END */

      const dt = Math.min(0.05, Math.max(0.0005, (nowMs - prevMs) * 0.001));
      prevMs = nowMs;
      tSec += dt;
      fpsSmooth = fpsSmooth ? (fpsSmooth * 0.92 + (1 / dt) * 0.08) : (1 / dt);

      if (autoOrbit) yaw += dt * 0.24;

      // WASD free movement
      const spd = 8.0 * dt;
      const fwdX = -Math.sin(yaw), fwdZ = -Math.cos(yaw);
      const rgtX = Math.cos(yaw), rgtZ = -Math.sin(yaw);
      if (keys.has("KeyW")) { target[0] += fwdX * spd; target[2] += fwdZ * spd; }
      if (keys.has("KeyS")) { target[0] -= fwdX * spd; target[2] -= fwdZ * spd; }
      if (keys.has("KeyD")) { target[0] += rgtX * spd; target[2] += rgtZ * spd; }
      if (keys.has("KeyA")) { target[0] -= rgtX * spd; target[2] -= rgtZ * spd; }

      // Animate central sculpture nodes via SceneGraph (normalized unit quaternions)
      const sg = worldObj.sceneGraph;
      const { outerRingNode, innerRingNode, coreNode } = built.animatedNodes;
      const nOut = sg.nodes[outerRingNode];
      const nIn = sg.nodes[innerRingNode];
      const nCore = sg.nodes[coreNode];
      if (nOut && nIn && nCore) {
        const bob = Math.sin(tSec * 1.8) * 0.18;
        nOut.translation[1] = 3.85 + bob;
        setAxisAngleQuat(nOut.rotation, 0.32, 1.0, 0.12, tSec * 0.65);
        nOut.trsTouched = true;

        nIn.translation[1] = 3.85 + bob;
        setAxisAngleQuat(nIn.rotation, 1.0, 0.25, 0.45, -tSec * 1.15);
        nIn.trsTouched = true;

        nCore.translation[1] = 3.85 + bob * 1.35;
        nCore.trsTouched = true;
        worldObj._transformDirty = true;
        worldObj.syncToGPU(true);
      }

      // Orbit 4 dynamic point lights
      for (let i = 0; i < 4; i++) {
        const ang = tSec * (0.55 + i * 0.12) + i * Math.PI * 0.5;
        const r = 4.6 + (i % 2) * 2.2;
        const l = renderer.extraLights[i];
        l.pos[0] = Math.cos(ang) * r;
        l.pos[1] = 2.0 + Math.sin(tSec * 1.4 + i) * 0.85;
        l.pos[2] = Math.sin(ang) * r;
      }

      // Update ambient glowing motes (soft radial additive billboards)
      for (let i = 0; i < SPARK_COUNT; i++) {
        const seed = i * 1.61803;
        const life = (tSec * (0.16 + (i % 7) * 0.022) + seed) % 1.0;
        const ang = seed * 6.283 + tSec * 0.32;
        const rad = 1.6 + (i % 11) * 0.72;
        const o = i * 4;
        spPos[o]     = Math.cos(ang) * rad;
        spPos[o + 1] = 0.25 + life * 6.6;
        spPos[o + 2] = Math.sin(ang) * rad;
        spPos[o + 3] = 0.08 + (1 - life) * 0.06;
        spAxis[o] = 0; spAxis[o + 1] = 0; spAxis[o + 2] = 0; spAxis[o + 3] = 0;
        const isCyan = (i & 1) === 0;
        const alpha = Math.sin(life * Math.PI) * 0.78;
        spCol[o]     = isCyan ? 0.55 : 1.75;
        spCol[o + 1] = isCyan ? 1.35 : 0.96;
        spCol[o + 2] = isCyan ? 1.85 : 0.32;
        spCol[o + 3] = alpha;
        spMisc[o] = 0; spMisc[o + 1] = 0; spMisc[o + 2] = 0; spMisc[o + 3] = 0;
      }
      renderer.updateParticleBatch(sparkBatch, SPARK_COUNT, spPos, spAxis, spCol, spMisc);

      // Compute camera matrices (Reverse-Z, near=0.1, far=400.0)
      const cp = Math.cos(pitch);
      camPos[0] = target[0] + Math.sin(yaw) * cp * dist;
      camPos[1] = Math.max(0.4, target[1] + Math.sin(pitch) * dist);
      camPos[2] = target[2] + Math.cos(yaw) * cp * dist;
      const fovRad = (52 * Math.PI) / 180;
      const aspect = (canvas.width || 1) / Math.max(1, canvas.height || 1);
      lookAt(viewMat, camPos, target, [0, 1, 0]);
      perspectiveReverseZ(projMat, fovRad, aspect, 0.1, 400.0);
      multiplyMat4(viewProjMat, projMat, viewMat);

      renderer.render(viewMat, projMat, viewProjMat, camPos, fovRad, aspect, tSec);

      /* @APEIRON_DEBUG_START */
      profiler.endFrame();
      /* @APEIRON_DEBUG_END */

      hudAccMs += dt * 1000;
      if (hudAccMs >= 400) {
        hudAccMs = 0;
        const st = renderer.getStats();
        const f = st.features || {};
        const fStr = [f.hiz ? "Hi-Z" : "", f.clipDist ? "ClipDist" : "", f.f16 ? "F16" : ""].filter(Boolean).join("·") || "Core";
        hudMeta.textContent =
          `${fpsSmooth.toFixed(0)} FPS | ${st.res[0]}×${st.res[1]} | ${st.msaaSamples}×MSAA | CSM ${st.shadowSize}\n` +
          `Pipes ${st.specPipes} · Bundles ${st.bundles} · 烘焙 ${built.bakeMs.toFixed(0)}ms · 预热 ${warm.ms.toFixed(0)}ms\n` +
          `${st.gpuName} | ${fStr}`;
      }

      renderer.scheduleNextFrame(scheduleRaf);
    };

    window.__apeironStarter = { version: APEIRON_VERSION, renderer, worldObj };
    scheduleRaf();
  } catch (err) {
    fail(err);
  }
}
