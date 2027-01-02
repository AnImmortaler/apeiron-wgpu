// APEIRON-WGPU v0.0.1 Pure-WebGPU Renderer Orchestrator (apeiron_renderer.js)
// Modular Plan A architecture: delegates targets/bindgroups to render_targets.js
// and pipeline init/specialization/async warmup/RenderBundles to pipeline_factory.js.

import { QUALITY_PRESETS } from "../core/quality.js";
import { FramePacer } from "../rhi/frame_pacer.js";
import { GLTFAssetManager } from "./gltf_asset_manager.js";
import { extractFrustumPlanesReverseZ, extractFrustumPlanesZO, buildCSMCascadeMatrix, buildFixedWorldShadowMatrix, invertMat4 } from "../math/mat4.js";
import {
  initSharedStaticResources, rebuildShadowMap, destroyMsaaTargets,
  ensureMsaaTargets, ensurePrepassTargets, ensureVmDepth1x,
  ensurePlanarTargets, rebuildPassBindGroups, resizeRenderTargets,
} from "./render_targets.js";
import {
  initCorePipelines, drawGltfBatchesIndirect, getSpecializedPbrPipeline,
  getOrBuildMainBundle, getOrBuildPlanarBundle, getOrBuildShadowBundle,
  ensurePrepassPipelines, getOverlayPipeline, getMsaaAuxPipeline, warmupPipelinesAsync as warmupFactoryAsync,
} from "./pipeline_factory.js";

const FRAME_UNIFORM_BYTES = 992;

export class ApeironRenderer {
  constructor(gpu, canvas, options = {}) {
    this.gpu = gpu;
    this.device = gpu.device;
    this.context = gpu.context;
    this.canvas = canvas;

    const initialPresetId = options.preset || gpu.recommendedPreset || "medium";
    this.drawCtrlStride = Math.max(256, gpu.limits.minUniformBufferOffsetAlignment || 256);

    this.presetId = initialPresetId;
    this.preset = { ...(QUALITY_PRESETS[initialPresetId] || QUALITY_PRESETS.medium) };
    this._msaaOverride = options.msaaSamples !== undefined ? (options.msaaSamples >= 4 ? 4 : 1) : null;
    this.msaaSamples = this._msaaOverride !== null ? this._msaaOverride : (this.preset.msaaSamples || 1);
    this.nearShadowSplit = options.nearShadowSplit !== undefined ? options.nearShadowSplit : null;
    this.cullEnabled = true;
    this.shadowStaggerEnabled = true;
    this.staticCascadeBounds = options.staticCascadeBounds || null;
    this.gltfVisible = true;
    this._planarShaders = options.planarShaders || null;
    this.gtaoToggle = options.gtaoToggle !== false;
    this.volFogToggle = options.volFogToggle !== false;
    this.bloomToggle = options.bloomToggle !== false;
    this.fxaaToggle = options.fxaaToggle !== false;
    this.agxToggle = options.agxToggle !== false;
    this.agxMix = options.agxMix !== undefined ? options.agxMix : 0.25;
    this.sharpenGrainToggle = options.sharpenGrainToggle !== false;
    this.streakToggle = options.streakToggle !== false;
    this.motionBlurToggle = options.motionBlurToggle !== false;
    this.motionBlurShutter = 0.22;
    this.ssrToggle = options.ssrToggle !== false;
    this.rainToggle = options.rainToggle !== false;
    this.useDepthPrepass = options.useDepthPrepass === true;
    this.planarToggle = !!(options.planarToggle && this._planarShaders);
    this.planarY = options.planarY !== undefined ? options.planarY : 0.0;
    this.planarStrength = options.planarStrength !== undefined ? options.planarStrength : 0.62;
    this.planarMaxRough = options.planarMaxRough !== undefined ? options.planarMaxRough : 0.22;
    this.planarUpdateInterval = Math.max(1, (options.planarUpdateInterval | 0) || 1);
    this._planarFrameIdx = 0;
    this._planarForceUpdate = true;
    this._planarLastCam = new Float32Array(3);
    this._planarLastFwd = new Float32Array([0, 0, -1]);

    this.sunElevation = options.sunElevation !== undefined ? options.sunElevation : 0.227;
    this.sunAzimuth = options.sunAzimuth !== undefined ? options.sunAzimuth : 1.224;
    this.sunColorOverride = options.sunColorOverride || null;
    this.sunIntensityOverride = options.sunIntensityOverride !== undefined ? options.sunIntensityOverride : null;
    this.fogDensity = options.fogDensity !== undefined ? options.fogDensity : 0.0034;
    this.fogHeightFalloff = options.fogHeightFalloff !== undefined ? options.fogHeightFalloff : 0.11;
    this.exposure = options.exposure !== undefined ? options.exposure : 1.0;
    this.bloomStrength = options.bloomStrength !== undefined ? options.bloomStrength : 0.065;
    this.streakStrength = options.streakStrength !== undefined ? options.streakStrength : 0.03;
    this.rainAmount = options.rainAmount !== undefined ? options.rainAmount : 0.52;
    this.viewModelWetness = options.viewModelWetness !== undefined ? options.viewModelWetness : null;
    this._vmWetSmoothed = 0.65;
    this.weatheringStrength = options.weatheringStrength !== undefined ? options.weatheringStrength : 0.85;
    this.rippleStrength = options.rippleStrength !== undefined ? options.rippleStrength : 1.0;
    this.rippleScale = options.rippleScale !== undefined ? options.rippleScale : 1.0;
    this.ssrStrength = options.ssrStrength !== undefined ? options.ssrStrength : 0.85;
    this.iblDiffuseIntensity = options.iblDiffuseIntensity !== undefined ? options.iblDiffuseIntensity : 1.0;
    this.iblSpecIntensity = options.iblSpecIntensity !== undefined ? options.iblSpecIntensity : 1.0;
    this.fogStartDist = options.fogStartDist !== undefined ? options.fogStartDist : 11.0;
    this.fogSunScatter = options.fogSunScatter !== undefined ? options.fogSunScatter : 0.34;
    this.agxContrast = options.agxContrast !== undefined ? options.agxContrast : 1.08;
    this.agxSaturation = options.agxSaturation !== undefined ? options.agxSaturation : 1.04;
    this.vignetteStrength = options.vignetteStrength !== undefined ? options.vignetteStrength : 0.14;
    this.deckY = options.deckY !== undefined ? options.deckY : 0.0;
    this.seaY = options.seaY !== undefined ? options.seaY : -1.6;

    this.autoExposureToggle = options.autoExposureToggle !== false;
    this.autoExpKey = options.autoExpKey !== undefined ? options.autoExpKey : 0.12;
    this.autoExpMin = options.autoExpMin !== undefined ? options.autoExpMin : 0.6;
    this.autoExpMax = options.autoExpMax !== undefined ? options.autoExpMax : 2.0;
    this.autoExpSpeedUp = options.autoExpSpeedUp !== undefined ? options.autoExpSpeedUp : 2.4;
    this.autoExpSpeedDown = options.autoExpSpeedDown !== undefined ? options.autoExpSpeedDown : 1.1;
    this.sunFlareStrength = options.sunFlareStrength !== undefined ? options.sunFlareStrength : 0.16;
    this.lensDirtStrength = options.lensDirtStrength !== undefined ? options.lensDirtStrength : 0.10;
    this._vmColorDirty = true;
    this.envZonesToggle = options.envZonesToggle !== false;
    this.envBoxes = [];
    this._envZonesDirty = true;

    this.extraLights = [];
    this.particleBatches = [];
    this._blendSortList = [];
    this._activeGltfs = [];
    this._viewModelGltfs = [];
    this._nearSplits = new Float32Array(3);
    this._farSplits = new Float32Array(3);
    this._texelCullMult = new Float32Array([1.2, 3.2, 5.5]);
    this.viewModelFov = (54 * Math.PI) / 180;
    this.viewModelNear = 0.01;
    this.viewModelFar = 10.0;

    this.passTimesMs = { shadow: -1, preGtao: -1, pbrSsr: -1, fogPost: -1 };
    this._metricsBusy = false;
    this._lastReadbackMs = 0;
    this._readbackIntervalMs = 500;
    this.pacer = new FramePacer({ mode: options.pacerMode || "off", fixedMaxInFlight: options.fixedMaxInFlight || 4 });
    this.maxQueuedFrames = options.maxQueuedFrames !== undefined ? (options.maxQueuedFrames | 0) : 3;
    this.adaptTelemetry = { avgLuma: 0.24, autoExposure: 1.0, sunVisibility: 0.0 };

    // Pre-allocated zero-GC typed arrays
    this.frameRaw = new ArrayBuffer(FRAME_UNIFORM_BYTES);
    this.frameF32 = new Float32Array(this.frameRaw);
    this.frameU32 = new Uint32Array(this.frameRaw);
    this.frustumView = new Float32Array(this.frameRaw, 384, 24);
    this.cascadeMats = [
      new Float32Array(this.frameRaw, 480, 16),
      new Float32Array(this.frameRaw, 544, 16),
      new Float32Array(this.frameRaw, 608, 16),
    ];
    this._vmFrameRaw = new ArrayBuffer(FRAME_UNIFORM_BYTES);
    this._vmFrameF32 = new Float32Array(this._vmFrameRaw);
    this._vmFrameU32 = new Uint32Array(this._vmFrameRaw);
    this._vmProj = new Float32Array(16);
    this._vmViewProj = new Float32Array(16);
    this._vmInvViewProj = new Float32Array(16);
    this._invView = new Float32Array(16);
    this._invViewProj = new Float32Array(16);
    this._prevViewProj = new Float32Array(16);
    this._hasPrevViewProj = false;
    this._motionF32 = new Float32Array(20);
    this._sunDir = new Float32Array(3);
    this._planarF32 = new Float32Array(4);
    this._planarWasActive = false;
    this._csmFrameIdx = 0;
    this._csmForceAll = true;
    this._csmLastSun = [new Float32Array(3), new Float32Array(3), new Float32Array(3)];
    this._csmLastCenter = [new Float32Array(3), new Float32Array(3), new Float32Array(3)];
    this._csmRadius = new Float32Array([22.0, 68.0, 185.0]);
    this._csmMeta = new Float32Array(5);
    this._shadowCullCpu = [new Float32Array(28), new Float32Array(28), new Float32Array(28)];
    this._activeCascades = [];
    this._envZonesRaw = new ArrayBuffer(208);
    this._envZonesU32 = new Uint32Array(this._envZonesRaw);
    this._envZonesF32 = new Float32Array(this._envZonesRaw);
    this._adaptParamsF32 = new Float32Array(8);
    this._cineParamsF32 = new Float32Array(4);
    this._cineLastF32 = new Float32Array([-1, -1, -1, -1]);
    this._planarLastF32 = new Float32Array([-999, -1, -1, -1]);
    this._adaptResetPending = true;
    this._lastRenderMs = 0;

    this.hdrMsTexture = null;
    this.gSurfaceMsTexture = null;
    this.depthMsTexture = null;
    this.hdrMsView = null;
    this.gSurfaceMsView = null;
    this.depthMsView = null;
    this.depthResolveBG = null;
    this._msaaPipes = null;
    this._overlay1xPipes = null;
    this._pbrPipeCache = new Map();
    this._bundleCache = new Map();
    this._bundleEpoch = 1;
    this.hizEnabled = options.hizEnabled !== false;
    this.shaderF16Active = !!(gpu.hasShaderF16 && options.shaderF16 !== false);
    this.hizTexture = null;
    this.hizFullView = null;
    this.hizMipViews = null;
    this.hizMipDims = null;
    this.hizDepthBG = null;
    this.hizMipBGs = null;
    this.hizCullBG = null;
    this._hizValid = false;
    this._hizF32 = new Float32Array(20);
    this._hizLastCam = new Float32Array(3);
    this._hizLastFwd = new Float32Array([0, 0, -1]);
    this.vmColorTexture = null;
    this.vmColorView = null;
    this.planarColorTex = null;
    this.planarDepthTex = null;
    this.planarColorView = null;
    this.planarColorMip0View = null;
    this.planarMipViews = null;
    this.planarMipBGs = null;
    this.planarMipDims = null;
    this.planarDepthView = null;
    this._pmremDirty = true;
    this._pmremLastSun = new Float32Array([0, -1, 0]);
    this._pmremLastRain = -1;

    initSharedStaticResources(this, FRAME_UNIFORM_BYTES);
    initCorePipelines(this);

    this.gltfManager = new GLTFAssetManager({
      device: this.device,
      drawCtrlStride: this.drawCtrlStride,
      mipPipeline: this.mipPipeline,
      mipSampler: this.mipSampler,
      gltfMaterialLayout: this.gltfMaterialLayout,
      gltfCullLayout: this.gltfCullLayout,
      gltfShadowCullLayout: this.gltfShadowCullLayout,
      gltfObjOnlyLayout: this.gltfObjOnlyLayout,
      gltfPbrSceneLayout: this.gltfPbrSceneLayout,
      planarSceneLayout: this.planarSceneLayout,
      drawCtrlLayout: this.drawCtrlLayout,
      shadowCullUniformBufs: this.shadowCullUniformBufs,
      gltfPlanarUniformBuf: this.gltfPlanarUniformBuf,
      envZonesBuffer: this.envZonesBuffer,
      fallbackWhite: this.fallbackWhite,
      fallbackGray: this.fallbackGray,
      fallbackNormal: this.fallbackNormal,
      fallbackBlack: this.fallbackBlack,
      envPmremView: this.envPmremView,
      linearClampSampler: this.linearClampSampler,
      shadowSampler: this.shadowSampler,
    });

    this.applyPreset(initialPresetId);
    this.resize(canvas.width || 1280, canvas.height || 720);
  }

  _invalidateBundles() {
    this._bundleCache.clear();
    this._bundleEpoch = (this._bundleEpoch + 1) & 0x3fffffff;
  }

  async warmupPipelinesAsync() {
    return warmupFactoryAsync(this);
  }

  resize(width, height) {
    resizeRenderTargets(this, width, height);
  }

  setEnvZones(boxes = []) {
    this.envBoxes = Array.isArray(boxes) ? boxes.slice(0, 4) : [];
    this._envZonesDirty = true;
    this._uploadEnvZones();
    return this;
  }

  _uploadEnvZones() {
    const u32 = this._envZonesU32, f32 = this._envZonesF32;
    f32.fill(0);
    const cnt = Math.min(4, this.envBoxes.length);
    u32[0] = cnt;
    u32[1] = this.envZonesToggle ? 1 : 0;
    for (let i = 0; i < cnt; i++) {
      const b = this.envBoxes[i], o = 4 + i * 12;
      const mn = b.min || [0, 0, 0], mx = b.max || [0, 0, 0];
      f32[o] = mn[0]; f32[o + 1] = mn[1]; f32[o + 2] = mn[2]; f32[o + 3] = b.dim !== undefined ? b.dim : 0.22;
      f32[o + 4] = mx[0]; f32[o + 5] = mx[1]; f32[o + 6] = mx[2]; f32[o + 7] = b.feather !== undefined ? b.feather : 0.85;
      f32[o + 8] = b.dustDensity !== undefined ? b.dustDensity : 0.012;
      f32[o + 9] = b.dustWarmth !== undefined ? b.dustWarmth : 0.65;
      f32[o + 10] = b.shelter !== undefined ? b.shelter : 1.0;
      f32[o + 11] = b.enabled === false ? 0.0 : 1.0;
    }
    this.device.queue.writeBuffer(this.envZonesBuffer, 0, this._envZonesRaw);
    this._envZonesDirty = false;
  }

  addGLTF(asset, options = {}) {
    const aoView = this.aoHalfB ? this.aoHalfB.createView() : null;
    const obj = this.gltfManager.addAsset(asset, options, this.shadowArrayView, aoView, this.whiteFallbackView, this.planarColorView);
    this._csmForceAll = true;
    this._invalidateBundles();
    return obj;
  }
  removeGLTF(obj) { const ok = this.gltfManager.removeObject(obj); if (ok) { this._csmForceAll = true; this._invalidateBundles(); } return ok; }
  clearGLTF() { this.gltfManager.clearAll(); this._csmForceAll = true; this._invalidateBundles(); }
  getGLTFObjects() { return this.gltfManager.objects; }
  updateGLTFAnimations(dt) { this.gltfManager.updateAll(dt); }

  registerParticleBatch({ capacity, lit = false, atlasImage = null, cols = 4, rows = 4 }) {
    const device = this.device, cap = Math.max(1, capacity | 0), bytes = cap * 16;
    const posBuf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const axisBuf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const colBuf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const miscBuf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const paramBuf = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const texObj = atlasImage ? this.gltfManager.uploadImageWithMipmaps({ source: atlasImage, width: atlasImage.width || 256, height: atlasImage.height || 256 }) : null;
    const sampler = this.gltfManager.getSampler("clamp-to-edge", "clamp-to-edge", "linear", "linear");
    const bindGroup = device.createBindGroup({
      layout: this.fxParticleLayout,
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 1, resource: texObj ? texObj.view : this.fallbackWhite.view },
        { binding: 2, resource: sampler },
      ],
    });
    const batch = { capacity: cap, count: 0, lit: !!lit, cols, rows, posBuf, axisBuf, colBuf, miscBuf, paramBuf, paramF32: new Float32Array(16), paramDirty: true, texObj, bindGroup };
    this.particleBatches.push(batch);
    return batch;
  }

  updateParticleBatch(batch, count, posArr, axisArr, colArr, miscArr, opts = {}) {
    if (!batch) return;
    const n = Math.min(batch.capacity, Math.max(0, count | 0));
    batch.count = n;
    if (n === 0) return;
    const device = this.device, len = n * 4;
    device.queue.writeBuffer(batch.posBuf, 0, posArr, 0, len);
    device.queue.writeBuffer(batch.axisBuf, 0, axisArr, 0, len);
    device.queue.writeBuffer(batch.colBuf, 0, colArr, 0, len);
    device.queue.writeBuffer(batch.miscBuf, 0, miscArr, 0, len);
    const p = batch.paramF32;
    const wp = opts.worldPx || 0.0012;
    const lo = opts.ambLo || [0.16, 0.2, 0.26], hi = opts.ambHi || [0.32, 0.4, 0.5], sn = opts.sunTint || [1.0, 0.72, 0.42];
    if (
      batch.paramDirty || p[2] !== wp ||
      p[4] !== lo[0] || p[5] !== lo[1] || p[6] !== lo[2] ||
      p[8] !== hi[0] || p[9] !== hi[1] || p[10] !== hi[2] ||
      p[12] !== sn[0] || p[13] !== sn[1] || p[14] !== sn[2]
    ) {
      p[0] = batch.cols; p[1] = batch.rows; p[2] = wp; p[3] = batch.lit ? 1.0 : 0.0;
      p[4] = lo[0]; p[5] = lo[1]; p[6] = lo[2]; p[7] = 1.0;
      p[8] = hi[0]; p[9] = hi[1]; p[10] = hi[2]; p[11] = 1.0;
      p[12] = sn[0]; p[13] = sn[1]; p[14] = sn[2]; p[15] = 1.0;
      device.queue.writeBuffer(batch.paramBuf, 0, p);
      batch.paramDirty = false;
    }
  }

  clearParticleBatches() {
    for (const b of this.particleBatches) {
      b.posBuf.destroy(); b.axisBuf.destroy(); b.colBuf.destroy(); b.miscBuf.destroy(); b.paramBuf.destroy();
      if (b.texObj && b.texObj.tex) b.texObj.tex.destroy();
    }
    this.particleBatches.length = 0;
  }

  applyPreset(presetId) {
    this.presetId = presetId;
    this.preset = { ...(QUALITY_PRESETS[presetId] || QUALITY_PRESETS.medium) };
    this.msaaSamples = this._msaaOverride !== null ? this._msaaOverride : (this.preset.msaaSamples || 1);
    if (this.msaaSamples < 4) destroyMsaaTargets(this);
    else if (this.depthTexture) {
      ensureMsaaTargets(this);
      if (this.vmDepthTexture) { this.vmDepthTexture.destroy(); this.vmDepthTexture = null; this.vmDepthView = null; }
    }
    rebuildShadowMap(this, this.preset.shadowSize);
    this._invalidateBundles();

    if (this.depthTexture) rebuildPassBindGroups(this);
  }

  _isSphereVisible(cx, cy, cz, radius) {
    if (!this.cullEnabled) return true;
    const f = this.frustumView;
    for (let i = 0; i < 6; i++) {
      const o = i * 4;
      if (f[o] * cx + f[o + 1] * cy + f[o + 2] * cz + f[o + 3] < -radius) return false;
    }
    return true;
  }

  _isHorizontalPlaneVisible(planeY, cameraPos) {
    const marginY = planeY + 0.25;
    if (cameraPos[1] <= marginY) return true;
    const inv = this._invViewProj;
    const nz = 0.001;
    const y9 = inv[9] * nz + inv[13], w9 = inv[11] * nz + inv[15];
    for (let sx = -1; sx <= 1; sx += 2) {
      for (let sy = -1; sy <= 1; sy += 2) {
        const ww = inv[3] * sx + inv[7] * sy + w9;
        if (ww <= 1e-6) return true;
        const wy = (inv[1] * sx + inv[5] * sy + y9) / ww;
        if (wy <= marginY) return true;
      }
    }
    return false;
  }

  canSubmitFrame() { return this.pacer.canSubmit(); }

  scheduleNextFrame(cb) {
    const cap = this.maxQueuedFrames;
    if (!cap || cap <= 0 || this.pacer.inFlight < cap) {
      cb();
    } else {
      this.pacer.waitForSlot(cap, cb);
    }
  }

  getStats() {
    let gltfDrawItems = 0, gltfTriangles = 0, gltfJoints = 0, drawCalls = 0;
    const objs = this.gltfManager.objects;
    for (let i = 0; i < objs.length; i++) {
      const o = objs[i];
      if (!o.visible || !o.gpu) continue;
      gltfDrawItems += o.asset.drawItems.length;
      gltfTriangles += o.asset.totalTriangles;
      gltfJoints += o.sceneGraph.totalJoints;
      drawCalls += (o.gpu.batchCount || 0) + (o.gpu.blendItems ? o.gpu.blendItems.length : 0);
    }
    return {
      gltfObjects: objs.length, gltfDrawItems, gltfTriangles, gltfJoints, drawCalls,
      presetId: this.presetId,
      gpuName: this.gpu.gpuName || "WebGPU",
      res: [this.canvas ? this.canvas.width : 0, this.canvas ? this.canvas.height : 0],
      maxQueuedFrames: this.maxQueuedFrames,
      hasTimestampQuery: !!this.gpu.hasTimestampQuery,
      msaaSamples: this.msaaSamples, shadowSize: this.preset.shadowSize,
      specPipes: this._pbrPipeCache.size, bundles: this._bundleCache.size,
      features: { clipDist: !!this._planarUseClipDist, f16: !!this.shaderF16Active, f16Supported: !!this.gpu.hasShaderF16, hiz: !!this.hizEnabled },
      passTimesMs: this.passTimesMs, adaptTelemetry: this.adaptTelemetry, pacer: this.pacer.getStatus(),
    };
  }

  render(view, proj, viewProj, cameraPos, fovY, aspect, time) {
    const { device, preset, drawCtrlStride } = this;
    const nowMs = performance.now();
    const allGltf = this.gltfManager.objects;
    const activeGltfs = this._activeGltfs, viewModelGltfs = this._viewModelGltfs;
    activeGltfs.length = 0;
    viewModelGltfs.length = 0;
    if (this.gltfVisible) {
      for (let i = 0; i < allGltf.length; i++) {
        const gObj = allGltf[i];
        if (gObj.visible && gObj.gpu && gObj.pbrSceneBGWithAO) {
          if (gObj.isViewModel) viewModelGltfs.push(gObj);
          else activeGltfs.push(gObj);
        }
      }
    }

    const elev = this.sunElevation, azim = this.sunAzimuth;
    this._sunDir[0] = Math.cos(elev) * Math.sin(azim);
    this._sunDir[1] = Math.sin(elev);
    this._sunDir[2] = Math.cos(elev) * Math.cos(azim);

    const activeRain = this.rainToggle ? this.rainAmount : 0.0;
    let sunR, sunG, sunB, sunInt;
    if (this.sunColorOverride) {
      sunR = this.sunColorOverride[0]; sunG = this.sunColorOverride[1]; sunB = this.sunColorOverride[2];
    } else {
      const sunsetT = Math.max(0, Math.min(1, (0.40 - elev) / 0.38));
      const nightT = Math.max(0, Math.min(1, (0.04 - elev) / 0.14));
      sunR = (1.04 + sunsetT * 0.32) * (1 - nightT) + 0.38 * nightT;
      sunG = (0.96 - sunsetT * 0.34) * (1 - nightT) + 0.58 * nightT;
      sunB = (0.88 - sunsetT * 0.58) * (1 - nightT) + 0.98 * nightT;
    }
    if (this.sunIntensityOverride !== null) {
      sunInt = this.sunIntensityOverride;
    } else {
      const sunsetT = Math.max(0, Math.min(1, (0.40 - elev) / 0.38));
      const nightT = Math.max(0, Math.min(1, (0.04 - elev) / 0.14));
      sunInt = ((6.4 - sunsetT * 0.7) * (1.0 - activeRain * 0.20)) * (1 - nightT) + 0.65 * nightT;
    }

    const useGtao = preset.gtaoEnabled && this.gtaoToggle;
    const useVolFog = preset.volumetricFog && this.volFogToggle;
    const useBloom = preset.bloomEnabled && this.bloomToggle;
    const useStreak = preset.bloomEnabled && this.streakToggle;
    let planarBlockedByZone = false;
    let camSheltered = false;
    if (this.envZonesToggle && this.envBoxes.length > 0) {
      const cx = cameraPos[0], cy = cameraPos[1], cz = cameraPos[2];
      for (let i = 0; i < this.envBoxes.length; i++) {
        const b = this.envBoxes[i];
        if (!b || b.enabled === false) continue;
        const mn = b.min, mx = b.max;
        if (cx > mn[0] && cx < mx[0] && cy > mn[1] && cy < mx[1] && cz > mn[2] && cz < mx[2]) {
          if (b.allowPlanar === false) planarBlockedByZone = true;
          if ((b.shelter !== undefined ? b.shelter : 1.0) > 0.5) camSheltered = true;
        }
      }
    }
    const usePlanar = !!(this.planarToggle && !planarBlockedByZone && this.planarScenePipe && activeGltfs.length > 0 && this._isHorizontalPlaneVisible(this.planarY, cameraPos));
    const useSsr = preset.ssrEnabled && this.ssrToggle && !this.planarToggle;
    const useRain = this.rainToggle && activeRain > 0.02;
    const usePrepass = !!this.useDepthPrepass;
    const postGtaoMode = !usePrepass && useGtao;
    const useMsaa = this.msaaSamples >= 4 && !usePrepass;
    let doRenderPlanar = false;
    if (usePlanar) {
      const hadPlanar = !!this.planarColorView;
      ensurePlanarTargets(this);
      if (!hadPlanar && this.planarColorView && this.aoHalfB) {
        this.gltfManager.rebuildAllPassBindGroups(this.shadowArrayView, this.aoHalfB.createView(), this.whiteFallbackView, this.planarColorView);
      }
      const camJump = Math.hypot(
        cameraPos[0] - this._planarLastCam[0],
        cameraPos[1] - this._planarLastCam[1],
        cameraPos[2] - this._planarLastCam[2]
      ) > 0.65;
      const fx = -view[2], fy = -view[6], fz = -view[10];
      const rotJump = (fx * this._planarLastFwd[0] + fy * this._planarLastFwd[1] + fz * this._planarLastFwd[2]) < 0.996;
      doRenderPlanar = this._planarForceUpdate || camJump || rotJump || (this._planarFrameIdx % this.planarUpdateInterval === 0);
      if (doRenderPlanar) {
        this._planarForceUpdate = false;
        this._planarLastCam[0] = cameraPos[0]; this._planarLastCam[1] = cameraPos[1]; this._planarLastCam[2] = cameraPos[2];
        this._planarLastFwd[0] = fx; this._planarLastFwd[1] = fy; this._planarLastFwd[2] = fz;
      }
      this._planarFrameIdx = (this._planarFrameIdx + 1) & 0x3fffffff;
    } else if (this._planarWasActive) {
      this._planarForceUpdate = true;
    }
    const flags = (useGtao ? 1 : 0) | (useVolFog ? 2 : 0) | (useBloom ? 4 : 0) | ((this.fxaaToggle && !useMsaa) ? 8 : 0)
      | (this.agxToggle ? 16 : 0) | (this.sharpenGrainToggle ? 32 : 0) | (useStreak ? 64 : 0) | (postGtaoMode ? 128 : 0) | (useSsr ? 256 : 0) | (useRain ? 512 : 0);

    invertMat4(this._invViewProj, viewProj);
    invertMat4(this._invView, view);

    const cascCount = preset.shadowCascades;
    const hasStaticFar = Array.isArray(this.staticCascadeBounds) && this.staticCascadeBounds.length > 0;
    const s0 = this.nearShadowSplit !== null ? this.nearShadowSplit : (hasStaticFar ? 13.5 : 18.0);
    const s1 = cascCount === 2 ? 110.0 : 68.0, s2 = 185.0;
    const activeCascades = this._activeCascades;
    activeCascades.length = 0;
    const nearSplits = this._nearSplits, farSplits = this._farSplits, texelCullMult = this._texelCullMult;
    nearSplits[0] = 0.5; nearSplits[1] = s0 * 0.88; nearSplits[2] = s1 * 0.88;
    farSplits[0] = s0; farSplits[1] = s1; farSplits[2] = s2;
    const invV = this._invView;

    for (let c = 0; c < cascCount; c++) {
      const staticSpec = hasStaticFar && c >= 1 ? this.staticCascadeBounds[c - 1] : null;
      const ls = this._csmLastSun[c];
      const sunMoved = (this._sunDir[0] * ls[0] + this._sunDir[1] * ls[1] + this._sunDir[2] * ls[2]) < 0.99998;
      let due = !this.shadowStaggerEnabled || this._csmForceAll || sunMoved;
      if (!due) {
        if (staticSpec) {
          due = false;
        } else if (c === 0) {
          if (this._csmFrameIdx % 3 === 0) due = true;
          else {
            const midZ = -0.5 * (nearSplits[0] + farSplits[0]);
            const lc = this._csmLastCenter[0];
            if (Math.hypot(invV[8] * midZ + invV[12] - lc[0], invV[9] * midZ + invV[13] - lc[1], invV[10] * midZ + invV[14] - lc[2]) > 0.45) due = true;
          }
        } else {
          due = c === 1 ? (this._csmFrameIdx % 3 === 1) : (this._csmFrameIdx % 6 === 2);
          if (!due) {
            const midZ = -0.5 * (nearSplits[c] + farSplits[c]);
            const lc = this._csmLastCenter[c];
            if (Math.hypot(invV[8] * midZ + invV[12] - lc[0], invV[9] * midZ + invV[13] - lc[1], invV[10] * midZ + invV[14] - lc[2]) > this._csmRadius[c] * 0.14) due = true;
          }
        }
      }
      if (due) {
        if (staticSpec) {
          buildFixedWorldShadowMatrix(this.cascadeMats[c], staticSpec.center, staticSpec.radius, this._sunDir, preset.shadowSize, this._csmMeta);
        } else {
          buildCSMCascadeMatrix(this.cascadeMats[c], invV, fovY, aspect, nearSplits[c], farSplits[c], this._sunDir, preset.shadowSize, this._csmMeta);
        }
        this._csmRadius[c] = this._csmMeta[0];
        this._csmLastSun[c].set(this._sunDir);
        this._csmLastCenter[c][0] = this._csmMeta[2]; this._csmLastCenter[c][1] = this._csmMeta[3]; this._csmLastCenter[c][2] = this._csmMeta[4];
        const scCpu = this._shadowCullCpu[c];
        extractFrustumPlanesZO(scCpu, this.cascadeMats[c]);
        scCpu[24] = this._csmMeta[1] * texelCullMult[c]; scCpu[25] = scCpu[26] = scCpu[27] = 0.0;
        device.queue.writeBuffer(this.shadowCullUniformBufs[c], 0, scCpu);
        activeCascades.push(c);
      }
    }
    this._csmForceAll = false;
    this._csmFrameIdx = (this._csmFrameIdx + 1) & 0x3fffffff;

    const totalLights = Math.min(8, this.extraLights.length);
    const f32 = this.frameF32, u32 = this.frameU32;
    f32.set(viewProj, 0); f32.set(this._invViewProj, 16); f32.set(view, 32); f32.set(proj, 48);
    f32[64] = cameraPos[0]; f32[65] = cameraPos[1]; f32[66] = cameraPos[2]; f32[67] = time;
    f32[68] = this._sunDir[0]; f32[69] = this._sunDir[1]; f32[70] = this._sunDir[2]; f32[71] = sunInt;
    f32[72] = sunR; f32[73] = sunG; f32[74] = sunB; f32[75] = this.fogDensity;
    f32[76] = this.canvas.width; f32[77] = this.canvas.height; f32[78] = this.halfW; f32[79] = this.halfH;
    f32[80] = s0; f32[81] = s1; f32[82] = s2; f32[83] = cascCount;
    f32[84] = preset.shadowSize; f32[85] = preset.shadowPcfTaps; f32[86] = preset.gtaoSteps; f32[87] = preset.fogSteps;
    f32[88] = this.exposure; f32[89] = this.bloomStrength; f32[90] = this.fogHeightFalloff; f32[91] = this.streakStrength;
    u32[92] = 0; u32[93] = this.cullEnabled ? 1 : 0; u32[94] = totalLights; u32[95] = flags;
    extractFrustumPlanesReverseZ(this.frustumView, viewProj);

    const lightBase = 672 / 4;
    for (let i = 0; i < totalLights; i++) {
      const l = this.extraLights[i], o = lightBase + i * 8;
      f32[o] = l.pos[0]; f32[o + 1] = l.pos[1]; f32[o + 2] = l.pos[2]; f32[o + 3] = l.radius;
      f32[o + 4] = l.color[0]; f32[o + 5] = l.color[1]; f32[o + 6] = l.color[2]; f32[o + 7] = l.intensity;
    }
    const vmDt = this._lastRenderMs > 0 ? Math.min(0.08, Math.max(0.001, (nowMs - this._lastRenderMs) * 0.001)) : 0.016;
    const targetVmWet = this.viewModelWetness !== null ? this.viewModelWetness : (activeRain * (camSheltered ? 0.14 : 1.0));
    this._vmWetSmoothed += (targetVmWet - this._vmWetSmoothed) * Math.min(1.0, vmDt * (camSheltered ? 0.45 : 1.1));
    f32[232] = activeRain; f32[233] = this.weatheringStrength; f32[234] = this.deckY; f32[235] = this.rippleStrength;
    f32[236] = this.ssrStrength; f32[237] = preset.ssrSteps || 24; f32[238] = Math.max(0.0, Math.min(1.0, this._vmWetSmoothed)); f32[239] = preset.rainCount || 2400;
    f32[240] = this.iblDiffuseIntensity; f32[241] = this.iblSpecIntensity; f32[242] = this.fogStartDist; f32[243] = this.fogSunScatter;
    f32[244] = this.agxContrast; f32[245] = this.agxSaturation; f32[246] = this.vignetteStrength; f32[247] = this.rippleScale;

    if (!this._hasPrevViewProj) { this._prevViewProj.set(viewProj); this._hasPrevViewProj = true; }
    const hizCamDist = Math.hypot(cameraPos[0] - this._hizLastCam[0], cameraPos[1] - this._hizLastCam[1], cameraPos[2] - this._hizLastCam[2]);
    const hFx = -view[2], hFy = -view[6], hFz = -view[10];
    const hizRotDot = hFx * this._hizLastFwd[0] + hFy * this._hizLastFwd[1] + hFz * this._hizLastFwd[2];
    const useHizThisFrame = !!(this.hizEnabled && this._hizValid && this.hizCullBG && hizCamDist < 1.2 && hizRotDot > 0.992);
    this._hizF32.set(this._prevViewProj, 0);
    this._hizF32[16] = useHizThisFrame ? 1.0 : 0.0;
    this._hizF32[17] = this.halfW || 640;
    this._hizF32[18] = this.halfH || 360;
    this._hizF32[19] = this.hizMipViews ? (this.hizMipViews.length - 1) : 0;
    device.queue.writeBuffer(this.hizUniformBuffer, 0, this._hizF32);
    this._hizLastCam[0] = cameraPos[0]; this._hizLastCam[1] = cameraPos[1]; this._hizLastCam[2] = cameraPos[2];
    this._hizLastFwd[0] = hFx; this._hizLastFwd[1] = hFy; this._hizLastFwd[2] = hFz;

    const useMotionBlur = this.motionBlurToggle && this.presetId !== "mobile" && this.presetId !== "low";
    this._motionF32.set(this._prevViewProj, 0);
    this._motionF32[16] = this.motionBlurShutter; this._motionF32[17] = useMotionBlur ? 1.0 : 0.0;
    this._motionF32[18] = 0.068; this._motionF32[19] = 0.015;
    device.queue.writeBuffer(this.motionUniformBuffer, 0, this._motionF32);
    this._prevViewProj.set(viewProj);
    device.queue.writeBuffer(this.frameUniformBuffer, 0, this.frameRaw);

    const dtSec = this._lastRenderMs > 0 ? Math.min(0.08, Math.max(0.001, (nowMs - this._lastRenderMs) * 0.001)) : 0.016;
    this._lastRenderMs = nowMs;
    this._adaptParamsF32[0] = dtSec; this._adaptParamsF32[1] = this.autoExpSpeedUp; this._adaptParamsF32[2] = this.autoExpSpeedDown;
    this._adaptParamsF32[3] = this.autoExpKey; this._adaptParamsF32[4] = this.autoExpMin; this._adaptParamsF32[5] = this.autoExpMax;
    this._adaptParamsF32[6] = this.autoExposureToggle ? 1.0 : 0.0; this._adaptParamsF32[7] = this._adaptResetPending ? 1.0 : 0.0;
    this._adaptResetPending = false;
    device.queue.writeBuffer(this.adaptParamsBuffer, 0, this._adaptParamsF32);

    const c0 = this.autoExposureToggle ? 1.0 : 0.0;
    const c1 = this.sunFlareStrength, c2 = this.lensDirtStrength, c3 = this.agxMix;
    const cl = this._cineLastF32;
    if (cl[0] !== c0 || cl[1] !== c1 || cl[2] !== c2 || cl[3] !== c3) {
      this._cineParamsF32[0] = cl[0] = c0; this._cineParamsF32[1] = cl[1] = c1;
      this._cineParamsF32[2] = cl[2] = c2; this._cineParamsF32[3] = cl[3] = c3;
      device.queue.writeBuffer(this.cineParamsBuffer, 0, this._cineParamsF32);
    }

    const curZonesFlag = this.envZonesToggle ? 1 : 0;
    if (this._envZonesDirty || this._envZonesU32[1] !== curZonesFlag) this._uploadEnvZones();

    if (usePlanar || this._planarWasActive) {
      const p0 = this.planarY, p1 = usePlanar ? this.planarStrength : 0.0;
      const p2 = this.planarMaxRough, p3 = doRenderPlanar ? 1.0 : 0.0;
      const pl = this._planarLastF32;
      if (pl[0] !== p0 || pl[1] !== p1 || pl[2] !== p2 || pl[3] !== p3) {
        this._planarF32[0] = pl[0] = p0; this._planarF32[1] = pl[1] = p1;
        this._planarF32[2] = pl[2] = p2; this._planarF32[3] = pl[3] = p3;
        device.queue.writeBuffer(this.gltfPlanarUniformBuf, 0, this._planarF32);
      }
      this._planarWasActive = usePlanar;
    }

    const canReadTS = this.gpu.hasTimestampQuery && this.queryReadBuffer.mapState === "unmapped";
    const canReadAdapt = this.adaptReadBuffer && this.adaptReadBuffer.mapState === "unmapped";
    const rbElapsed = nowMs - this._lastReadbackMs;
    const rbReady = rbElapsed >= this._readbackIntervalMs && (activeCascades.length === 0 || rbElapsed >= 1200 || this.passTimesMs.shadow < 0);
    const doReadback = !this._metricsBusy && rbReady && (canReadTS || canReadAdapt);
    const recTS = doReadback && canReadTS;
    const recShadowTS = recTS && activeCascades.length > 0;

    const encoder = device.createCommandEncoder();

    const pmSunDot = this._sunDir[0] * this._pmremLastSun[0] + this._sunDir[1] * this._pmremLastSun[1] + this._sunDir[2] * this._pmremLastSun[2];
    if (this._pmremDirty || pmSunDot < 0.9999 || Math.abs(activeRain - this._pmremLastRain) > 0.03) {
      this._pmremDirty = false;
      this._pmremLastSun.set(this._sunDir);
      this._pmremLastRain = activeRain;
      for (let l = 0; l < 2; l++) {
        const bp = encoder.beginRenderPass({
          colorAttachments: [{ view: this.pmremBaseLayerViews[l], clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }],
        });
        bp.setPipeline(this.pmremBakePipe);
        bp.setBindGroup(0, this.frameBindGroup);
        bp.setBindGroup(1, this.pmremBakeBGs[l]);
        bp.draw(3);
        bp.end();
        encoder.copyTextureToTexture(
          { texture: this.pmremBaseTex, origin: [0, 0, l] },
          { texture: this.envPmremTex, mipLevel: 0, origin: [0, 0, l] },
          [256, 256, 1]
        );
        for (let m = 1; m < 6; m++) {
          const fp = encoder.beginRenderPass({
            colorAttachments: [{ view: this.pmremMipViews[l][m], clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }],
          });
          fp.setPipeline(this.pmremFilterPipe);
          fp.setBindGroup(0, this.pmremFilterBGs[l][m - 1]);
          fp.draw(3);
          fp.end();
        }
      }
    }

    // P0-Pre: Pure GPU-to-GPU Indirect Buffer Reset (0 writeBuffer calls, 0 CPU->GPU IPC bytes!)
    for (let o = 0; o < activeGltfs.length; o++) {
      const g = activeGltfs[o].gpu;
      if (g.solidItemCount > 0) {
        encoder.copyBufferToBuffer(g.indirectResetBuffer, 0, g.mainIndirectBuffer, 0, g.indBytes);
        if (doRenderPlanar) encoder.copyBufferToBuffer(g.indirectResetBuffer, 0, g.planarIndirectBuffer, 0, g.indBytes);
        for (let i = 0; i < activeCascades.length; i++) {
          encoder.copyBufferToBuffer(g.indirectResetBuffer, 0, g.shadowIndirectBuffers[activeCascades[i]], 0, g.indBytes);
        }
      }
    }

    // P0: GPU Compute Frustum + Conservative Hi-Z Occlusion Culling
    if (activeGltfs.length > 0) {
      const cullPass = encoder.beginComputePass();
      cullPass.setBindGroup(0, this.frameBindGroup);
      cullPass.setPipeline(this.gltfCullPipeline);
      if (this.hizCullBG) cullPass.setBindGroup(2, this.hizCullBG);
      for (let o = 0; o < activeGltfs.length; o++) {
        const g = activeGltfs[o].gpu;
        if (g.solidItemCount === 0) continue;
        cullPass.setBindGroup(1, g.cullBG);
        cullPass.dispatchWorkgroups(Math.ceil(g.solidItemCount / 64));
      }
      cullPass.setPipeline(this.gltfShadowCullPipeline);
      for (let o = 0; o < activeGltfs.length; o++) {
        const obj = activeGltfs[o];
        if (!obj.castShadow || obj.gpu.solidItemCount === 0) continue;
        const wg = Math.ceil(obj.gpu.solidItemCount / 64);
        for (let i = 0; i < activeCascades.length; i++) {
          cullPass.setBindGroup(1, obj.gpu.shadowCullBGs[activeCascades[i]]);
          cullPass.dispatchWorkgroups(wg);
        }
      }
      cullPass.end();
    }

    // P1: CSM Shadows (Pre-recorded GPURenderBundle)
    for (let idx = 0; idx < activeCascades.length; idx++) {
      const c = activeCascades[idx];
      const spDesc = { colorAttachments: [], depthStencilAttachment: { view: this.shadowLayerViews[c], depthClearValue: 1.0, depthLoadOp: "clear", depthStoreOp: "store" } };
      if (recTS && idx === 0) spDesc.timestampWrites = { querySet: this.querySet, beginningOfPassWriteIndex: 0 };
      if (recTS && idx === activeCascades.length - 1) spDesc.timestampWrites = { ...(spDesc.timestampWrites || {}), querySet: this.querySet, endOfPassWriteIndex: 1 };
      const sp = encoder.beginRenderPass(spDesc);
      if (activeGltfs.length > 0) sp.executeBundles([getOrBuildShadowBundle(this, activeGltfs, c)]);
      sp.end();
    }

    // P2-P3: Optional Depth Pre-Pass + Pre-PBR GTAO (skipped in default Single-Pass Forward mode)
    if (usePrepass) {
      ensurePrepassTargets(this);
      ensurePrepassPipelines(this);
      const preDesc = {
        colorAttachments: [{ view: this.gNormalView, clearValue: { r: 0, g: 1, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }],
        depthStencilAttachment: { view: this.depthView, depthClearValue: 0.0, depthLoadOp: "clear", depthStoreOp: "store" },
      };
      if (recTS) preDesc.timestampWrites = { querySet: this.querySet, beginningOfPassWriteIndex: 2, ...(useGtao ? {} : { endOfPassWriteIndex: 3 }) };
      const prePass = encoder.beginRenderPass(preDesc);
      for (let o = 0; o < activeGltfs.length; o++) {
        const g = activeGltfs[o].gpu;
        if (g.solidItemCount === 0) continue;
        prePass.setBindGroup(0, this.frameBindGroup);
        prePass.setBindGroup(1, g.mainObjBG);
        prePass.setVertexBuffer(0, g.uberVB);
        prePass.setIndexBuffer(g.uberIB, "uint32");
        if (g.opaqueCullBatches.length > 0) { prePass.setPipeline(this.gltfPrepassCullPipe); drawGltfBatchesIndirect(this, prePass, g.opaqueCullBatches, g.mainIndirectBuffer, g, 0); }
        if (g.opaqueDoubleBatches.length > 0) { prePass.setPipeline(this.gltfPrepassDoublePipe); drawGltfBatchesIndirect(this, prePass, g.opaqueDoubleBatches, g.mainIndirectBuffer, g, 0); }
        if (g.maskBatches.length > 0) { prePass.setPipeline(this.gltfPrepassMaskPipe); drawGltfBatchesIndirect(this, prePass, g.maskBatches, g.mainIndirectBuffer, g, 0); }
      }
      prePass.end();

      if (useGtao) {
        const gx = Math.ceil(this.halfW / 8), gy = Math.ceil(this.halfH / 8);
        const gtaoPass = encoder.beginComputePass(recTS ? { timestampWrites: { querySet: this.querySet, endOfPassWriteIndex: 3 } } : {});
        gtaoPass.setPipeline(this.gtaoPipeline); gtaoPass.setBindGroup(0, this.frameBindGroup); gtaoPass.setBindGroup(1, this.gtaoBG);
        gtaoPass.dispatchWorkgroups(gx, gy);
        gtaoPass.setPipeline(this.aoBlurPipeline); gtaoPass.setBindGroup(0, this.aoBlurBG);
        gtaoPass.dispatchWorkgroups(gx, gy);
        gtaoPass.end();
      }
    }

    const blendList = this._blendSortList;
    blendList.length = 0;
    for (let o = 0; o < activeGltfs.length; o++) {
      const bi = activeGltfs[o].gpu.blendItems;
      for (let k = 0; k < bi.length; k++) {
        const it = bi[k];
        if (it.radius <= 0.0 || !this._isSphereVisible(it.cx, it.cy, it.cz, it.radius)) continue;
        const dx = it.cx - cameraPos[0], dy = it.cy - cameraPos[1], dz = it.cz - cameraPos[2];
        it.sortKey = dx * dx + dy * dy + dz * dz;
        blendList.push(it);
      }
    }
    if (blendList.length > 1) blendList.sort((a, b) => (a.renderOrder - b.renderOrder) || (b.sortKey - a.sortKey));

    const hasGltfBlend = blendList.length > 0;
    let hasParticles = false;
    for (let i = 0; i < this.particleBatches.length; i++) if (this.particleBatches[i].count > 0) { hasParticles = true; break; }
    const hasVM = viewModelGltfs.length > 0;
    if (useMsaa) ensureMsaaTargets(this);
    const msaaCount = useMsaa ? 4 : 1;
    const lastMsaa = useSsr ? "ssr" : "pbr";
    const hdrAtt = (key, clear, forceResolve = false) => {
      if (!useMsaa) return clear ? { view: this.hdrView, clearValue: { r: 0.01, g: 0.02, b: 0.04, a: 1 }, loadOp: "clear", storeOp: "store" } : { view: this.hdrView, loadOp: "load", storeOp: "store" };
      const isLast = key === lastMsaa;
      return {
        view: this.hdrMsView,
        ...(clear ? { clearValue: { r: 0.01, g: 0.02, b: 0.04, a: 1 }, loadOp: "clear" } : { loadOp: "load" }),
        storeOp: isLast ? "discard" : "store",
        ...(isLast || forceResolve ? { resolveTarget: this.hdrView } : {}),
      };
    };
    const sceneDepthView = useMsaa ? this.depthMsView : this.depthView;
    const pickMrtOverlayPipe = (mode) => getOverlayPipeline(this, msaaCount, mode, true);
    const pickVmBlendPipe = (mode) => getOverlayPipeline(this, msaaCount, mode, false);

    // P3.5: Planar Reflections BEFORE Main Pass (CW Backface Culling + Fused into PBR, zero MSAA interruption!)
    if (doRenderPlanar) {
      const plDesc = {
        colorAttachments: [{ view: this.planarColorMip0View, clearValue: { r: 0.04, g: 0.06, b: 0.09, a: 1 }, loadOp: "clear", storeOp: "store" }],
        depthStencilAttachment: { view: this.planarDepthView, depthClearValue: 0.0, depthLoadOp: "clear", depthStoreOp: "store" },
      };
      if (recTS) plDesc.timestampWrites = { querySet: this.querySet, beginningOfPassWriteIndex: 4 };
      const plPass = encoder.beginRenderPass(plDesc);
      if (activeGltfs.length > 0) plPass.executeBundles([getOrBuildPlanarBundle(this, activeGltfs)]);
      plPass.setPipeline(this.planarSkyPipe); plPass.setBindGroup(0, this.frameBindGroup); plPass.draw(3);
      plPass.end();
      if (this.planarMipComputePipe && this.planarMipDims) {
        const mipCs = encoder.beginComputePass();
        mipCs.setPipeline(this.planarMipComputePipe);
        for (let m = 1; m < this.planarMipViews.length; m++) {
          const d = this.planarMipDims[m - 1];
          mipCs.setBindGroup(0, this.planarMipBGs[m - 1]);
          mipCs.dispatchWorkgroups(Math.ceil(d[0] / 8), Math.ceil(d[1] / 8));
        }
        mipCs.end();
      } else {
        for (let m = 1; m < this.planarMipViews.length; m++) {
          const mipPass = encoder.beginRenderPass({
            colorAttachments: [{ view: this.planarMipViews[m], clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }],
          });
          mipPass.setPipeline(this.mipHdrPipeline);
          mipPass.setBindGroup(0, this.planarMipBGs[m - 1]);
          mipPass.draw(3);
          mipPass.end();
        }
      }
    }

    // P4 SUPER-PASS: Single Unified RenderPass (Early-Z Opaque + Fused Planar + Mask + Sky + Decals/Blend/Beams + 3D Rain + FX)
    const pbrEndsTS = !useMsaa && !useSsr && !hasVM;
    const pbrDesc = {
      colorAttachments: [
        hdrAtt("pbr", true, useSsr),
        useMsaa
          ? { view: this.gSurfaceMsView, resolveTarget: this.gSurfaceView, clearValue: { r: 0.5, g: 1.0, b: 0.5, a: 1.0 }, loadOp: "clear", storeOp: "discard" }
          : { view: this.gSurfaceView, clearValue: { r: 0.5, g: 1.0, b: 0.5, a: 1.0 }, loadOp: "clear", storeOp: "store" },
      ],
      depthStencilAttachment: usePrepass
        ? { view: sceneDepthView, depthLoadOp: "load", depthStoreOp: "store" }
        : { view: sceneDepthView, depthClearValue: 0.0, depthLoadOp: "clear", depthStoreOp: "store" },
    };
    if (recTS && (!doRenderPlanar || pbrEndsTS)) {
      pbrDesc.timestampWrites = {
        querySet: this.querySet,
        ...(!doRenderPlanar ? { beginningOfPassWriteIndex: 4 } : {}),
        ...(pbrEndsTS ? { endOfPassWriteIndex: 5 } : {}),
      };
    }
    const preGtaoActive = usePrepass && useGtao;
    const pbrPass = encoder.beginRenderPass(pbrDesc);
    if (activeGltfs.length > 0) {
      pbrPass.executeBundles([getOrBuildMainBundle(this, activeGltfs, useMsaa, usePrepass, preGtaoActive, usePlanar, useRain)]);
    }
    pbrPass.setPipeline(useMsaa ? getMsaaAuxPipeline(this, "sky") : this.skyPipeline); pbrPass.setBindGroup(0, this.frameBindGroup); pbrPass.draw(3);

    // Inline P4.5: Transparent / Decals / Volumetric Beams / Additive (zero MSAA pass break!)
    if (hasGltfBlend) {
      pbrPass.setBindGroup(0, this.frameBindGroup);
      let curOwner = null, curMat = -1, curPipe = null;
      for (let i = 0; i < blendList.length; i++) {
        const it = blendList[i], obj = it.owner, g = obj.gpu;
        if (obj !== curOwner) {
          curOwner = obj; curMat = -1;
          pbrPass.setBindGroup(1, (usePrepass && useGtao) ? obj.blendSceneBGWithAO : obj.blendSceneBGNoAO);
          pbrPass.setVertexBuffer(0, g.uberVB); pbrPass.setIndexBuffer(g.uberIB, "uint32");
        }
        const gMat = g.materials[it.materialIndex];
        const targetPipe = pickMrtOverlayPipe(gMat.blendMode);
        if (targetPipe !== curPipe) { pbrPass.setPipeline(targetPipe); curPipe = targetPipe; }
        if (it.materialIndex !== curMat) { pbrPass.setBindGroup(2, gMat.bindGroup); curMat = it.materialIndex; }
        const pInfo = g.primInfos[it.primitiveId];
        pbrPass.setBindGroup(3, g.drawCtrlBG, [(g.blendSlotBase + it.blendSlot) * drawCtrlStride]);
        pbrPass.drawIndexed(pInfo.indexCount, 1, pInfo.firstIndex, pInfo.baseVertex, 0);
      }
    }

    // Inline P5.5: 3D Rain & Ground Splashes (zero MSAA pass break!)
    if (useRain) {
      pbrPass.setBindGroup(0, this.frameBindGroup);
      pbrPass.setBindGroup(1, this.envZonesRainBG);
      pbrPass.setPipeline(useMsaa ? getMsaaAuxPipeline(this, "rain") : this.rainPipeline);
      pbrPass.draw(6, preset.rainCount || 2400);
      pbrPass.setPipeline(useMsaa ? getMsaaAuxPipeline(this, "rainSplash") : this.rainSplashPipeline);
      pbrPass.draw(6, 480);
    }

    // Inline P5.7: GPU FX Particles (zero MSAA pass break!)
    if (hasParticles) {
      pbrPass.setBindGroup(0, this.frameBindGroup);
      pbrPass.setVertexBuffer(0, this.fxQuadVB);
      for (let i = 0; i < this.particleBatches.length; i++) {
        const b = this.particleBatches[i];
        if (b.count <= 0) continue;
        pbrPass.setPipeline(useMsaa ? getMsaaAuxPipeline(this, b.lit ? "fxLit" : "fxAdd") : (b.lit ? this.fxParticleLitPipe : this.fxParticleAddPipe));
        pbrPass.setBindGroup(1, b.bindGroup);
        pbrPass.setVertexBuffer(1, b.posBuf); pbrPass.setVertexBuffer(2, b.axisBuf);
        pbrPass.setVertexBuffer(3, b.colBuf); pbrPass.setVertexBuffer(4, b.miscBuf);
        pbrPass.draw(6, b.count, 0, 0);
      }
    }
    pbrPass.end();

    // P4.1: Hardware 4x -> 1x Reverse-Z Depth Resolve for Post-FX, GTAO, VolFog & Hi-Z Pyramid
    if (useMsaa) {
      const drDesc = {
        colorAttachments: [],
        depthStencilAttachment: { view: this.depthView, depthClearValue: 0.0, depthLoadOp: "clear", depthStoreOp: "store" },
      };
      if (recTS && !useSsr && !hasVM) drDesc.timestampWrites = { querySet: this.querySet, endOfPassWriteIndex: 5 };
      const drPass = encoder.beginRenderPass(drDesc);
      drPass.setPipeline(this.depthResolvePipe);
      drPass.setBindGroup(0, this.depthResolveBG);
      drPass.draw(3);
      drPass.end();
    }

    // P4.1b: Build Conservative 6-Mip Reverse-Z Hi-Z Depth Pyramid for next frame GPU Occlusion Culling
    if (this.hizEnabled && this.hizDepthBG && this.hizMipDims) {
      const hizCs = encoder.beginComputePass();
      const d0 = this.hizMipDims[0];
      hizCs.setPipeline(this.hizDepthPipeline);
      hizCs.setBindGroup(0, this.hizDepthBG);
      hizCs.dispatchWorkgroups(Math.ceil(d0[0] / 8), Math.ceil(d0[1] / 8));
      hizCs.setPipeline(this.hizMipPipeline);
      for (let m = 1; m < this.hizMipDims.length; m++) {
        const dm = this.hizMipDims[m];
        hizCs.setBindGroup(0, this.hizMipBGs[m - 1]);
        hizCs.dispatchWorkgroups(Math.ceil(dm[0] / 8), Math.ceil(dm[1] / 8));
      }
      hizCs.end();
      this._hizValid = true;
    }

    // P5.2: Optional SSR (only when planar reflection is off — merged single compute pass)
    if (useSsr) {
      const sx = Math.ceil(this.halfW / 8), sy = Math.ceil(this.halfH / 8);
      const ssrCs = encoder.beginComputePass();
      ssrCs.setPipeline(this.ssrTracePipeline); ssrCs.setBindGroup(0, this.frameBindGroup); ssrCs.setBindGroup(1, this.ssrTraceBG);
      ssrCs.dispatchWorkgroups(sx, sy);
      ssrCs.setPipeline(this.ssrBlurPipeline); ssrCs.setBindGroup(0, this.ssrBlurBG);
      ssrCs.dispatchWorkgroups(sx, sy);
      ssrCs.end();
      const sbDesc = { colorAttachments: [hdrAtt("ssr", false)] };
      if (recTS && !hasVM) sbDesc.timestampWrites = { querySet: this.querySet, endOfPassWriteIndex: 5 };
      const sbPass = encoder.beginRenderPass(sbDesc);
      sbPass.setPipeline(useMsaa ? getMsaaAuxPipeline(this, "ssrBlend") : this.ssrBlendPipeline); sbPass.setBindGroup(0, this.frameBindGroup);
      sbPass.setBindGroup(1, this.emptyBG); sbPass.setBindGroup(2, this.ssrBlendBG);
      sbPass.draw(3); sbPass.end();
    }

    // P5.8: ViewModel Pass (single load + final hardware 4x MSAA Resolve + discard)
    if (hasVM) {
      const vmF32 = this._vmFrameF32, vmU32 = this._vmFrameU32;
      vmF32.set(this.frameF32);
      const f = 1.0 / Math.tan(this.viewModelFov * 0.5), vp = this._vmProj;
      vp.fill(0);
      vp[0] = f / Math.max(0.1, aspect); vp[5] = f;
      vp[10] = this.viewModelNear / (this.viewModelFar - this.viewModelNear); vp[11] = -1.0;
      vp[14] = (this.viewModelFar * this.viewModelNear) / (this.viewModelFar - this.viewModelNear);
      const mvp = this._vmViewProj;
      for (let c = 0; c < 4; c++) {
        const v0 = view[c * 4], v1 = view[c * 4 + 1], v2 = view[c * 4 + 2], v3 = view[c * 4 + 3];
        mvp[c * 4]     = vp[0] * v0 + vp[4] * v1 + vp[8]  * v2 + vp[12] * v3;
        mvp[c * 4 + 1] = vp[1] * v0 + vp[5] * v1 + vp[9]  * v2 + vp[13] * v3;
        mvp[c * 4 + 2] = vp[2] * v0 + vp[6] * v1 + vp[10] * v2 + vp[14] * v3;
        mvp[c * 4 + 3] = vp[3] * v0 + vp[7] * v1 + vp[11] * v2 + vp[15] * v3;
      }
      invertMat4(this._vmInvViewProj, mvp);
      vmF32.set(mvp, 0); vmF32.set(this._vmInvViewProj, 16); vmF32.set(vp, 48); vmU32[93] = 0;
      device.queue.writeBuffer(this.vmFrameUniformBuffer, 0, this._vmFrameRaw);

      const vmDesc = {
        colorAttachments: [
          useMsaa
            ? { view: this.hdrMsView, resolveTarget: this.vmColorView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "discard" }
            : { view: this.vmColorView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" },
        ],
        depthStencilAttachment: {
          view: useMsaa ? this.depthMsView : ensureVmDepth1x(this),
          depthClearValue: 0.0, depthLoadOp: "clear", depthStoreOp: "discard",
        },
      };
      if (recTS) vmDesc.timestampWrites = { querySet: this.querySet, endOfPassWriteIndex: 5 };
      const vmPass = encoder.beginRenderPass(vmDesc);
      vmPass.setBindGroup(0, this.vmFrameBindGroup);
      for (let o = 0; o < viewModelGltfs.length; o++) {
        const obj = viewModelGltfs[o], g = obj.gpu, items = obj.asset.drawItems;
        vmPass.setBindGroup(1, obj.blendSceneBGNoAO);
        vmPass.setVertexBuffer(0, g.uberVB); vmPass.setIndexBuffer(g.uberIB, "uint32");
        let curPipe = null, curMat = -1;
        for (let b = 0; b < g.batches.length; b++) {
          const bt = g.batches[b];
          let visibleCount = bt.maxCount;
          if (bt.maxCount === 1 && g.staticIndicesCpu) {
            const oi = g.staticIndicesCpu[bt.visibleOffset];
            if (oi !== undefined && items[oi] && items[oi].worldRadius <= 0.0) visibleCount = 0;
          }
          if (visibleCount <= 0) continue;
          const vmMat = g.materials[bt.materialIndex];
          const vmSpecBits = vmMat.baseSpecBits & ~32; // ViewModel skips world-space macro/planar/ripples/preGtao
          const vmKind = (useMsaa ? 11 : 9) + (bt.passType === 0 ? 0 : 1);
          const pipe = getSpecializedPbrPipeline(this, vmKind, vmSpecBits);
          if (pipe !== curPipe) { vmPass.setPipeline(pipe); curPipe = pipe; }
          if (bt.materialIndex !== curMat) { vmPass.setBindGroup(2, g.materials[bt.materialIndex].bindGroup); curMat = bt.materialIndex; }
          vmPass.setBindGroup(3, g.drawCtrlBG, [bt.batchId * drawCtrlStride]);
          vmPass.drawIndexed(bt.indexCount, visibleCount, bt.firstIndex, bt.baseVertex, 0);
        }
        if (g.blendItems.length > 0) {
          let curVmPipe = null; curMat = -1;
          for (let k = 0; k < g.blendItems.length; k++) {
            const bi = g.blendItems[k], it = items[bi.objectIdx];
            if (!it || it.worldRadius <= 0.0) continue;
            const gMat = g.materials[bi.materialIndex];
            const targetPipe = pickVmBlendPipe(gMat.blendMode);
            if (targetPipe !== curVmPipe) { vmPass.setPipeline(targetPipe); curVmPipe = targetPipe; }
            if (bi.materialIndex !== curMat) { vmPass.setBindGroup(2, gMat.bindGroup); curMat = bi.materialIndex; }
            const pInfo = g.primInfos[bi.primitiveId];
            vmPass.setBindGroup(3, g.drawCtrlBG, [(g.blendSlotBase + bi.blendSlot) * drawCtrlStride]);
            vmPass.drawIndexed(pInfo.indexCount, 1, pInfo.firstIndex, pInfo.baseVertex, 0);
          }
        }
      }
      vmPass.end();
      this._vmColorDirty = true;
    } else if (this._vmColorDirty) {
      const clrVm = encoder.beginRenderPass({ colorAttachments: [{ view: this.vmColorView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" }] });
      clrVm.end();
      this._vmColorDirty = false;
    }

    // P4.9: Post-PBR GTAO + Bilateral Blur (consolidated single ComputePass)
    if (postGtaoMode) {
      const gx = Math.ceil(this.halfW / 8), gy = Math.ceil(this.halfH / 8);
      const gtaoPass = encoder.beginComputePass(recTS ? { timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 } } : {});
      gtaoPass.setPipeline(this.gtaoPipeline); gtaoPass.setBindGroup(0, this.frameBindGroup); gtaoPass.setBindGroup(1, this.gtaoDirectBG);
      gtaoPass.dispatchWorkgroups(gx, gy);
      gtaoPass.setPipeline(this.aoBlurPipeline); gtaoPass.setBindGroup(0, this.aoBlurBG);
      gtaoPass.dispatchWorkgroups(gx, gy);
      gtaoPass.end();
    }

    // P6-P7.5: Auto-Exposure + VolFog + FogBlur + Bloom (5) + Streak (2) consolidated into ONE ComputePass
    const postCs = encoder.beginComputePass(recTS ? { timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: 6 } } : {});
    postCs.setBindGroup(0, this.frameBindGroup);
    postCs.setPipeline(this.adaptPipeline); postCs.setBindGroup(1, this.adaptBG);
    postCs.dispatchWorkgroups(1, 1, 1);
    if (useVolFog) {
      const fx = Math.ceil(this.halfW / 8), fy = Math.ceil(this.halfH / 8);
      postCs.setPipeline(this.volFogPipeline); postCs.setBindGroup(1, this.volFogBG);
      postCs.dispatchWorkgroups(fx, fy);
      postCs.setPipeline(this.fogBlurPipeline); postCs.setBindGroup(0, this.fogBlurBG);
      postCs.dispatchWorkgroups(fx, fy);
    }
    if (useBloom) {
      const d0 = this.bloomDims[0], d1 = this.bloomDims[1], d2 = this.bloomDims[2];
      postCs.setPipeline(this.bloomPipeline);
      postCs.setBindGroup(0, this.bloomPrefilterBG); postCs.dispatchWorkgroups(Math.ceil(d0[0] / 8), Math.ceil(d0[1] / 8));
      postCs.setBindGroup(0, this.bloomDown1BG);     postCs.dispatchWorkgroups(Math.ceil(d1[0] / 8), Math.ceil(d1[1] / 8));
      postCs.setBindGroup(0, this.bloomDown2BG);     postCs.dispatchWorkgroups(Math.ceil(d2[0] / 8), Math.ceil(d2[1] / 8));
      postCs.setBindGroup(0, this.bloomUp1BG);       postCs.dispatchWorkgroups(Math.ceil(d1[0] / 8), Math.ceil(d1[1] / 8));
      postCs.setBindGroup(0, this.bloomUp0BG);       postCs.dispatchWorkgroups(Math.ceil(d0[0] / 8), Math.ceil(d0[1] / 8));
    }
    if (useStreak) {
      const sx = Math.ceil(this.streakDims[0] / 8), sy = Math.ceil(this.streakDims[1] / 8);
      postCs.setPipeline(this.streakPipeline);
      postCs.setBindGroup(0, this.streakExtractBG); postCs.dispatchWorkgroups(sx, sy);
      postCs.setBindGroup(0, this.streakWideBG);    postCs.dispatchWorkgroups(sx, sy);
    }
    postCs.end();

    const compPass = encoder.beginRenderPass({ colorAttachments: [{ view: this.ldrView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }] });
    compPass.setPipeline(this.compPipeline); compPass.setBindGroup(0, this.frameBindGroup);
    compPass.setBindGroup(1, this.emptyBG); compPass.setBindGroup(2, this.compBG);
    compPass.draw(3); compPass.end();

    const fxaaDesc = { colorAttachments: [{ view: this.context.getCurrentTexture().createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }] };
    if (recTS) fxaaDesc.timestampWrites = { querySet: this.querySet, endOfPassWriteIndex: 7 };
    const fxaaPass = encoder.beginRenderPass(fxaaDesc);
    fxaaPass.setPipeline(this.fxaaPipeline); fxaaPass.setBindGroup(0, this.frameBindGroup);
    fxaaPass.setBindGroup(1, this.emptyBG); fxaaPass.setBindGroup(2, this.fxaaBG);
    fxaaPass.draw(3); fxaaPass.end();

    if (doReadback) {
      if (canReadAdapt) encoder.copyBufferToBuffer(this.adaptStateBuffer, 0, this.adaptReadBuffer, 0, 16);
      if (recTS) {
        encoder.resolveQuerySet(this.querySet, 0, 8, this.queryResolveBuffer, 0);
        encoder.copyBufferToBuffer(this.queryResolveBuffer, 0, this.queryReadBuffer, 0, 64);
      }
    }

    device.queue.submit([encoder.finish()]);
    this.pacer.onSubmit(device);

    if (doReadback) {
      this._metricsBusy = true;
      this._lastReadbackMs = nowMs;
      const tasks = [];
      if (canReadAdapt) tasks.push(this.adaptReadBuffer.mapAsync(GPUMapMode.READ));
      if (recTS) tasks.push(this.queryReadBuffer.mapAsync(GPUMapMode.READ));
      Promise.all(tasks).then(() => {
        if (canReadAdapt && this.adaptReadBuffer.mapState === "mapped") {
          const ad = new Float32Array(this.adaptReadBuffer.getMappedRange());
          this.adaptTelemetry.avgLuma = ad[0]; this.adaptTelemetry.autoExposure = ad[1]; this.adaptTelemetry.sunVisibility = ad[2];
          this.adaptReadBuffer.unmap();
        }
        if (recTS && this.queryReadBuffer.mapState === "mapped") {
          const ts = new BigInt64Array(this.queryReadBuffer.getMappedRange());
          const toMs = (a, b) => { const ns = Number(b - a); return ns >= 0 && ns < 1e9 ? ns / 1e6 : -1; };
          const sMs = recShadowTS ? toMs(ts[0], ts[1]) : -1, pMs = (usePrepass || useGtao) ? toMs(ts[2], ts[3]) : 0.0, rMs = toMs(ts[4], ts[5]), fMs = toMs(ts[6], ts[7]);
          if (sMs >= 0) this.passTimesMs.shadow = sMs;
          if (pMs >= 0) this.passTimesMs.preGtao = pMs;
          if (rMs >= 0) this.passTimesMs.pbrSsr = rMs;
          if (fMs >= 0) this.passTimesMs.fogPost = fMs;
          if (sMs >= 0 && pMs >= 0 && rMs >= 0 && fMs >= 0) this.pacer.reportGpuTimeMs(sMs + pMs + rMs + fMs);
          this.queryReadBuffer.unmap();
        }
        this._metricsBusy = false;
      }).catch(() => { this._metricsBusy = false; });
    }
  }
}
