// APEIRON-WGPU Render Targets, Shared Buffers & Pass BindGroup Manager (render_targets.js)
// Pure unidirectional helper module extracted from ApeironRenderer (Plan A modular split).

function createSolidTexture(device, rgba) {
    const tex = device.createTexture({
      size: [1, 1], format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: tex }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1]);
    return { tex, view: tex.createView() };
}

export function initSharedStaticResources(r, frameUniformBytes) {
  const FRAME_UNIFORM_BYTES = frameUniformBytes;
    const { device } = r;

    r.frameUniformBuffer = device.createBuffer({ size: FRAME_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.vmFrameUniformBuffer = device.createBuffer({ size: FRAME_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.motionUniformBuffer = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.envZonesBuffer = device.createBuffer({ size: 208, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(r.envZonesBuffer, 0, r._envZonesRaw);
    r.adaptParamsBuffer = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.adaptStateBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    device.queue.writeBuffer(r.adaptStateBuffer, 0, new Float32Array([0.115, 1.0, 0.0, 0.0]));
    r.adaptReadBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    r.cineParamsBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.shadowCullUniformBufs = [0, 1, 2].map(() => device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    r.gltfPlanarUniformBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(r.gltfPlanarUniformBuf, 0, new Float32Array([0, 0, 0, 0]));
    r.hizUniformBuffer = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(r.hizUniformBuffer, 0, r._hizF32);

    r.fallbackWhite = createSolidTexture(device, [255, 255, 255, 255]);
    r.fallbackGray = createSolidTexture(device, [128, 128, 128, 255]);
    r.fallbackNormal = createSolidTexture(device, [128, 128, 255, 255]);
    r.fallbackBlack = createSolidTexture(device, [0, 0, 0, 255]);

    r.pmremBaseTex = device.createTexture({
      size: [256, 256, 2], mipLevelCount: 1, format: "rgba16float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    r.pmremBaseLayerViews = [0, 1].map((l) => r.pmremBaseTex.createView({ dimension: "2d", baseArrayLayer: l, arrayLayerCount: 1 }));
    r.pmremBaseArrayView = r.pmremBaseTex.createView({ dimension: "2d-array" });
    r.envPmremTex = device.createTexture({
      size: [256, 256, 2], mipLevelCount: 6, format: "rgba16float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    r.envPmremView = r.envPmremTex.createView({ dimension: "2d-array" });
    r.pmremMipViews = [0, 1].map((l) => [0, 1, 2, 3, 4, 5].map((m) =>
      r.envPmremTex.createView({ dimension: "2d", baseArrayLayer: l, arrayLayerCount: 1, baseMipLevel: m, mipLevelCount: 1 })
    ));
    r.pmremBakeBufs = [0, 1].map((l) => {
      const buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buf, 0, new Float32Array([l, 0, 0, 0]));
      return buf;
    });
    r.pmremFilterBufs = [];
    for (let l = 0; l < 2; l++) {
      const arr = [];
      for (let m = 1; m < 6; m++) {
        const buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(buf, 0, new Float32Array([l, m / 5.0, 0, 0]));
        arr.push(buf);
      }
      r.pmremFilterBufs.push(arr);
    }
    r.whiteFallbackView = r.fallbackWhite.view;

    r.linearClampSampler = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    r.mipSampler = device.createSampler({ minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    r.shadowSampler = device.createSampler({ compare: "less", minFilter: "linear", magFilter: "linear" });

    r.bloomPrefilterBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.bloomDownBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.bloomUpBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bp = new ArrayBuffer(16), bpF = new Float32Array(bp), bpU = new Uint32Array(bp);
    bpF[0] = 1.60; bpF[1] = 0.55; bpU[2] = 0; device.queue.writeBuffer(r.bloomPrefilterBuf, 0, bp);
    bpU[2] = 1; device.queue.writeBuffer(r.bloomDownBuf, 0, bp);
    bpU[2] = 2; device.queue.writeBuffer(r.bloomUpBuf, 0, bp);

    r.streakExtractBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.streakWideBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const sp = new ArrayBuffer(16), spF = new Float32Array(sp), spU = new Uint32Array(sp);
    spF[0] = 1.3; spF[1] = 2.2; spU[2] = 1; device.queue.writeBuffer(r.streakExtractBuf, 0, sp);
    spF[0] = 2.4; spF[1] = 0.0; spU[2] = 0; device.queue.writeBuffer(r.streakWideBuf, 0, sp);

    const fxQuad = new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5]);
    r.fxQuadVB = device.createBuffer({ size: fxQuad.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(r.fxQuadVB, 0, fxQuad);

    if (r.gpu.hasTimestampQuery) {
      r.querySet = device.createQuerySet({ type: "timestamp", count: 8 });
      r.queryResolveBuffer = device.createBuffer({ size: 64, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      r.queryReadBuffer = device.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
}

export function rebuildShadowMap(r, shadowSize) {
    r._csmForceAll = true;
    if (r._shadowSize === shadowSize && r.shadowTexture) return;
    if (r.shadowTexture) r.shadowTexture.destroy();
    r._shadowSize = shadowSize;
    r.shadowTexture = r.device.createTexture({
      size: [shadowSize, shadowSize, 3], format: "depth32float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    r.shadowArrayView = r.shadowTexture.createView({ dimension: "2d-array" });
    r.shadowLayerViews = [0, 1, 2].map((i) => r.shadowTexture.createView({ dimension: "2d", baseArrayLayer: i, arrayLayerCount: 1 }));
}

export function destroyMsaaTargets(r) {
    [r.hdrMsTexture, r.gSurfaceMsTexture, r.depthMsTexture].forEach((t) => { if (t) t.destroy(); });
    r.hdrMsTexture = r.gSurfaceMsTexture = r.depthMsTexture = null;
    r.hdrMsView = r.gSurfaceMsView = r.depthMsView = null;
    r.depthResolveBG = null;
}

export function ensureMsaaTargets(r) {
    const w = r.canvas.width || 1280, h = r.canvas.height || 720;
    if (r.hdrMsTexture && r.hdrMsTexture.width === w && r.hdrMsTexture.height === h) return;
    destroyMsaaTargets(r);
    const { device } = r;
    const ra = GPUTextureUsage.RENDER_ATTACHMENT;
    const raBind = ra | GPUTextureUsage.TEXTURE_BINDING;
    r.hdrMsTexture = device.createTexture({ size: [w, h], sampleCount: 4, format: "rgba16float", usage: ra });
    r.gSurfaceMsTexture = device.createTexture({ size: [w, h], sampleCount: 4, format: "rgba8unorm", usage: ra });
    r.depthMsTexture = device.createTexture({ size: [w, h], sampleCount: 4, format: "depth32float", usage: raBind });
    r.hdrMsView = r.hdrMsTexture.createView();
    r.gSurfaceMsView = r.gSurfaceMsTexture.createView();
    r.depthMsView = r.depthMsTexture.createView();
    r.depthResolveBG = device.createBindGroup({
      layout: r.depthResolveLayout,
      entries: [{ binding: 0, resource: r.depthMsView }],
    });
}

export function ensurePrepassTargets(r) {
    const w = r.canvas.width || 640, h = r.canvas.height || 360;
    if (r.gNormalTexture && r.gNormalTexture.width === w && r.gNormalTexture.height === h && r.gtaoBG) return;
    if (r.gNormalTexture) r.gNormalTexture.destroy();
    r.gNormalTexture = r.device.createTexture({
      size: [w, h], format: "rgba16float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    r.gNormalView = r.gNormalTexture.createView();
    if (r.depthView && r._aoAView) {
      r.gtaoBG = r.device.createBindGroup({
        layout: r.gtaoLayout,
        entries: [
          { binding: 0, resource: r.depthView },
          { binding: 1, resource: r.gNormalView },
          { binding: 2, resource: r._aoAView },
        ],
      });
    }
}

export function ensureVmDepth1x(r) {
    const w = r.canvas.width || 1280, h = r.canvas.height || 720;
    if (r.vmDepthTexture && r.vmDepthTexture.width === w && r.vmDepthTexture.height === h) return r.vmDepthView;
    if (r.vmDepthTexture) r.vmDepthTexture.destroy();
    r.vmDepthTexture = r.device.createTexture({
      size: [w, h], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    r.vmDepthView = r.vmDepthTexture.createView();
    return r.vmDepthView;
}

export function ensurePlanarTargets(r) {
    if (r.planarColorTex) return;
    const { device } = r;
    const hw = r.halfW || Math.max(32, Math.floor((r.canvas.width || 640) / 2));
    const hh = r.halfH || Math.max(32, Math.floor((r.canvas.height || 360) / 2));
    if (!r.planarColorTex) {
      const mips = Math.min(5, Math.floor(Math.log2(Math.max(hw, hh))) + 1);
      const useCsMip = !!r.planarMipComputePipe;
      r.planarColorTex = device.createTexture({
        size: [hw, hh], mipLevelCount: mips, format: "rgba16float",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | (useCsMip ? GPUTextureUsage.STORAGE_BINDING : 0),
      });
      r.planarDepthTex = device.createTexture({ size: [hw, hh], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      r.planarColorView = r.planarColorTex.createView();
      r.planarMipViews = [];
      for (let m = 0; m < mips; m++) {
        r.planarMipViews.push(r.planarColorTex.createView({ dimension: "2d", baseMipLevel: m, mipLevelCount: 1 }));
      }
      r.planarColorMip0View = r.planarMipViews[0];
      r.planarMipBGs = [];
      r.planarMipDims = [];
      if (useCsMip) {
        for (let m = 1; m < mips; m++) {
          r.planarMipDims.push([Math.max(1, hw >> m), Math.max(1, hh >> m)]);
          r.planarMipBGs.push(device.createBindGroup({
            layout: r.planarMipComputeLayout,
            entries: [{ binding: 0, resource: r.planarMipViews[m - 1] }, { binding: 1, resource: r.planarMipViews[m] }],
          }));
        }
      } else {
        const mipLayout = r.mipHdrPipeline.getBindGroupLayout(0);
        for (let m = 1; m < mips; m++) {
          r.planarMipBGs.push(device.createBindGroup({
            layout: mipLayout,
            entries: [{ binding: 0, resource: r.planarMipViews[m - 1] }, { binding: 1, resource: r.mipSampler }],
          }));
        }
      }
      r.planarDepthView = r.planarDepthTex.createView();
    }
}

export function rebuildPassBindGroups(r) {
    const { device } = r;
    const aoAView = r.aoHalfA.createView(), aoBView = r.aoHalfB.createView();
    const ssrAView = r.ssrHalfA.createView(), ssrBView = r.ssrHalfB.createView();
    const fogAView = r.fogHalfA.createView(), fogBView = r.fogHalfB.createView();
    const streakAView = r.streakA.createView(), streakBView = r.streakB.createView();
    const bViews = r.bloomTex.map((t) => t.createView());
    const bUp1View = r.bloomUp1.createView(), bUp0View = r.bloomUp0.createView();

    r._aoAView = aoAView;
    if (r.useDepthPrepass) ensurePrepassTargets(r);
    r.gtaoDirectBG = device.createBindGroup({ layout: r.gtaoLayout, entries: [{ binding: 0, resource: r.depthView }, { binding: 1, resource: r.gSurfaceView }, { binding: 2, resource: aoAView }] });
    r.aoBlurBG = device.createBindGroup({ layout: r.aoBlurLayout, entries: [{ binding: 0, resource: aoAView }, { binding: 1, resource: aoBView }] });

    if (r.planarToggle && r.planarScenePipe) ensurePlanarTargets(r);

    r.ssrTraceBG = device.createBindGroup({
      layout: r.ssrTraceLayout,
      entries: [
        { binding: 0, resource: r.hdrView }, { binding: 1, resource: r.depthView },
        { binding: 2, resource: r.gSurfaceView }, { binding: 3, resource: r.linearClampSampler }, { binding: 4, resource: ssrAView },
      ],
    });
    r.ssrBlurBG = device.createBindGroup({ layout: r.ssrBlurLayout, entries: [{ binding: 0, resource: ssrAView }, { binding: 1, resource: ssrBView }] });
    r.ssrBlendBG = device.createBindGroup({
      layout: r.ssrBlendLayout,
      entries: [{ binding: 0, resource: ssrBView }, { binding: 1, resource: r.gSurfaceView }, { binding: 2, resource: r.depthView }, { binding: 3, resource: r.linearClampSampler }],
    });
    r.volFogBG = device.createBindGroup({
      layout: r.volFogLayout,
      entries: [
        { binding: 0, resource: r.depthView }, { binding: 1, resource: r.shadowArrayView },
        { binding: 2, resource: r.shadowSampler }, { binding: 3, resource: fogAView }, { binding: 4, resource: { buffer: r.envZonesBuffer } },
      ],
    });
    r.fogBlurBG = device.createBindGroup({ layout: r.fogBlurLayout, entries: [{ binding: 0, resource: fogAView }, { binding: 1, resource: fogBView }] });

    const makeBloomBG = (paramBuf, srcV, addV, dstV) => device.createBindGroup({
      layout: r.bloomLayout,
      entries: [{ binding: 0, resource: { buffer: paramBuf } }, { binding: 1, resource: srcV }, { binding: 2, resource: addV }, { binding: 3, resource: r.linearClampSampler }, { binding: 4, resource: dstV }],
    });
    r.bloomPrefilterBG = makeBloomBG(r.bloomPrefilterBuf, r.hdrView, r.vmColorView, bViews[0]);
    r.bloomDown1BG = makeBloomBG(r.bloomDownBuf, bViews[0], bViews[0], bViews[1]);
    r.bloomDown2BG = makeBloomBG(r.bloomDownBuf, bViews[1], bViews[1], bViews[2]);
    r.bloomUp1BG = makeBloomBG(r.bloomUpBuf, bViews[2], bViews[1], bUp1View);
    r.bloomUp0BG = makeBloomBG(r.bloomUpBuf, bUp1View, bViews[0], bUp0View);

    r.streakExtractBG = device.createBindGroup({
      layout: r.streakLayout,
      entries: [{ binding: 0, resource: { buffer: r.streakExtractBuf } }, { binding: 1, resource: r.hdrView }, { binding: 2, resource: r.linearClampSampler }, { binding: 3, resource: streakAView }],
    });
    r.streakWideBG = device.createBindGroup({
      layout: r.streakLayout,
      entries: [{ binding: 0, resource: { buffer: r.streakWideBuf } }, { binding: 1, resource: streakAView }, { binding: 2, resource: r.linearClampSampler }, { binding: 3, resource: streakBView }],
    });
    r.adaptBG = device.createBindGroup({
      layout: r.adaptLayout,
      entries: [
        { binding: 0, resource: r.hdrView }, { binding: 1, resource: r.depthView },
        { binding: 2, resource: r.linearClampSampler }, { binding: 3, resource: { buffer: r.adaptParamsBuffer } }, { binding: 4, resource: { buffer: r.adaptStateBuffer } },
      ],
    });
    r.compBG = device.createBindGroup({
      layout: r.compPassLayout,
      entries: [
        { binding: 0, resource: r.hdrView }, { binding: 1, resource: fogBView }, { binding: 2, resource: bUp0View },
        { binding: 3, resource: streakBView }, { binding: 4, resource: r.depthView }, { binding: 5, resource: r.linearClampSampler },
        { binding: 6, resource: { buffer: r.motionUniformBuffer } }, { binding: 7, resource: { buffer: r.adaptStateBuffer } }, { binding: 8, resource: { buffer: r.cineParamsBuffer } }, { binding: 9, resource: r.vmColorView }, { binding: 10, resource: aoBView },
      ],
    });
    r.fxaaBG = device.createBindGroup({ layout: r.fxaaPassLayout, entries: [{ binding: 0, resource: r.ldrView }, { binding: 1, resource: r.linearClampSampler }] });

    if (r.hizMipViews && r.hizMipViews.length > 0) {
      r.hizDepthBG = device.createBindGroup({
        layout: r.hizDepthLayout,
        entries: [{ binding: 0, resource: r.depthView }, { binding: 1, resource: r.hizMipViews[0] }],
      });
      r.hizMipBGs = [];
      for (let m = 1; m < r.hizMipViews.length; m++) {
        r.hizMipBGs.push(device.createBindGroup({
          layout: r.hizMipLayout,
          entries: [{ binding: 0, resource: r.hizMipViews[m - 1] }, { binding: 1, resource: r.hizMipViews[m] }],
        }));
      }
      r.hizCullBG = device.createBindGroup({
        layout: r.hizCullLayout,
        entries: [{ binding: 0, resource: r.hizFullView }, { binding: 1, resource: { buffer: r.hizUniformBuffer } }],
      });
    }
    r.gltfManager.rebuildAllPassBindGroups(r.shadowArrayView, aoBView, r.whiteFallbackView, r.planarColorView);
    r._invalidateBundles();
}

export function resizeRenderTargets(r, width, height) {
    const w = Math.max(64, Math.floor(width)), h = Math.max(64, Math.floor(height));
    if (r.depthTexture && r.canvas.width === w && r.canvas.height === h) return;
    r.canvas.width = w; r.canvas.height = h;
    const hw = Math.max(32, Math.floor(w / 2)), hh = Math.max(32, Math.floor(h / 2));
    const qw = Math.max(16, Math.floor(w / 4)), qh = Math.max(16, Math.floor(h / 4));
    const ew = Math.max(8, Math.floor(qw / 2)), eh = Math.max(8, Math.floor(qh / 2));
    r.halfW = hw; r.halfH = hh;
    r.streakDims = [qw, Math.max(12, Math.floor(h / 6))];
    r.bloomDims = [[qw, qh], [ew, eh], [Math.max(4, Math.floor(ew / 2)), Math.max(4, Math.floor(eh / 2))]];

    const destroyIf = (t) => { if (t) t.destroy(); };
    [
      r.depthTexture, r.vmDepthTexture, r.vmColorTexture, r.gNormalTexture, r.gSurfaceTexture,
      r.hdrTexture, r.ldrTexture, r.aoHalfA, r.aoHalfB, r.ssrHalfA, r.ssrHalfB,
      r.fogHalfA, r.fogHalfB, r.streakA, r.streakB, r.bloomUp0, r.bloomUp1,
      r.planarColorTex, r.planarDepthTex, r.hizTexture,
    ].forEach(destroyIf);
    r.hizTexture = r.hizFullView = r.hizMipViews = r.hizMipDims = r.hizDepthBG = r.hizMipBGs = r.hizCullBG = null;
    r._hizValid = false;
    r.vmDepthTexture = r.vmDepthView = null;
    r.gNormalTexture = r.gNormalView = r.gtaoBG = null;
    destroyMsaaTargets(r);
    r.planarColorTex = r.planarDepthTex = r.planarColorView = r.planarColorMip0View = r.planarMipViews = r.planarMipBGs = r.planarMipDims = r.planarDepthView = null;
    r._planarForceUpdate = true;
    if (r.bloomTex) r.bloomTex.forEach(destroyIf);

    const { device } = r;
    const rtU = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const stU = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    r.depthTexture = device.createTexture({ size: [w, h], format: "depth32float", usage: rtU | GPUTextureUsage.COPY_SRC });
    r.vmColorTexture = device.createTexture({ size: [w, h], format: "rgba16float", usage: rtU });
    r.vmColorView = r.vmColorTexture.createView();
    r._vmColorDirty = true;
    r.gSurfaceTexture = device.createTexture({ size: [w, h], format: "rgba8unorm", usage: rtU });
    r.hdrTexture = device.createTexture({ size: [w, h], format: "rgba16float", usage: rtU });
    r.ldrTexture = device.createTexture({ size: [w, h], format: "rgba8unorm", usage: rtU });
    r.aoHalfA = device.createTexture({ size: [hw, hh], format: "rgba8unorm", usage: stU });
    r.aoHalfB = device.createTexture({ size: [hw, hh], format: "rgba8unorm", usage: stU });
    r.ssrHalfA = device.createTexture({ size: [hw, hh], format: "rgba16float", usage: stU });
    r.ssrHalfB = device.createTexture({ size: [hw, hh], format: "rgba16float", usage: stU });
    r.fogHalfA = device.createTexture({ size: [hw, hh], format: "rgba16float", usage: stU });
    r.fogHalfB = device.createTexture({ size: [hw, hh], format: "rgba16float", usage: stU });
    r.streakA = device.createTexture({ size: r.streakDims, format: "rgba16float", usage: stU });
    r.streakB = device.createTexture({ size: r.streakDims, format: "rgba16float", usage: stU });
    r.bloomTex = r.bloomDims.map((sz) => device.createTexture({ size: sz, format: "rgba16float", usage: stU }));
    r.bloomUp1 = device.createTexture({ size: r.bloomDims[1], format: "rgba16float", usage: stU });
    r.bloomUp0 = device.createTexture({ size: r.bloomDims[0], format: "rgba16float", usage: stU });
    const hizMips = Math.min(6, Math.floor(Math.log2(Math.max(hw, hh))) + 1);
    r.hizTexture = device.createTexture({ size: [hw, hh], mipLevelCount: hizMips, format: "r32float", usage: stU });
    r.hizFullView = r.hizTexture.createView();
    r.hizMipViews = [];
    r.hizMipDims = [];
    for (let m = 0; m < hizMips; m++) {
      r.hizMipViews.push(r.hizTexture.createView({ dimension: "2d", baseMipLevel: m, mipLevelCount: 1 }));
      r.hizMipDims.push([Math.max(1, hw >> m), Math.max(1, hh >> m)]);
    }

    r.depthView = r.depthTexture.createView();
    r.gSurfaceView = r.gSurfaceTexture.createView();
    r.hdrView = r.hdrTexture.createView();
    r.ldrView = r.ldrTexture.createView();
    if (r.msaaSamples >= 4) { ensureMsaaTargets(r); }
    rebuildPassBindGroups(r);
}
