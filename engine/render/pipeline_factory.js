// APEIRON-WGPU Pipeline Factory, @id Specialization Cache & RenderBundle Builder (pipeline_factory.js)
// Extracted from ApeironRenderer (Plan A modular split). Unidirectional import -> render_targets.js.

import { MIPMAP_BLIT_WGSL, DEPTH_RESOLVE_WGSL, HIZ_BUILD_WGSL, HIZ_MIP_WGSL, SKY_ATMOSPHERE_WGSL, RAIN_WGSL, RAIN_SPLASH_WGSL, PMREM_BAKE_WGSL, PMREM_PREFILTER_WGSL } from "../shaders/common_wgsl.js";
import {
  GLTF_CULL_WGSL, GLTF_SHADOW_CULL_WGSL, GLTF_SHADOW_WGSL, GLTF_PREPASS_WGSL, GLTF_PBR_WGSL
} from "../shaders/gltf_pbr.js";
import { FX_PARTICLES_WGSL } from "../shaders/fx_particles.js";
import {
  SSR_TRACE_WGSL, SSR_BLUR_WGSL, SSR_BLEND_WGSL, GTAO_WGSL, BILATERAL_AO_WGSL,
  VOLUMETRIC_FOG_WGSL, FOG_BLUR_WGSL, BLOOM_WGSL, ANAMORPHIC_WGSL, ADAPT_LUMA_WGSL, COMPOSITE_WGSL, FXAA_WGSL
} from "../shaders/postfx.js";
import { ensureMsaaTargets, ensurePlanarTargets } from "./render_targets.js";

// 能力驱动半精度着色器头注入器：支持 shader-f16 自动启用 FP16 硬件加速，不支持自动无损回退 FP32
function withShaderPrecision(code, useF16) {
  const en = useF16 ? "enable f16;\n" : "";
  const al = useF16
    ? "alias hf = f16;\nalias hv2 = vec2<f16>;\nalias hv3 = vec3<f16>;\nalias hv4 = vec4<f16>;\n"
    : "alias hf = f32;\nalias hv2 = vec2<f32>;\nalias hv3 = vec3<f32>;\nalias hv4 = vec4<f32>;\n";
  const m = /^((?:\s*enable\s+[A-Za-z0-9_]+\s*;)+)/.exec(code);
  return m ? (en + m[1] + "\n" + al + code.slice(m[0].length)) : (en + al + code);
}

export function initCorePipelines(r) {
    const { device, gpu } = r;
    const mipMod = device.createShaderModule({ code: MIPMAP_BLIT_WGSL });
    r.mipPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: mipMod, entryPoint: "vs_blit" },
      fragment: { module: mipMod, entryPoint: "fs_blit", targets: [{ format: "rgba8unorm" }] },
      primitive: { topology: "triangle-list" },
    });
    r.mipHdrPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: mipMod, entryPoint: "vs_blit" },
      fragment: { module: mipMod, entryPoint: "fs_blit", targets: [{ format: "rgba16float" }] },
      primitive: { topology: "triangle-list" },
    });
    r.depthResolveLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth", multisampled: true } }],
    });
    const depthResMod = device.createShaderModule({ code: DEPTH_RESOLVE_WGSL });
    r.depthResolvePipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.depthResolveLayout] }),
      vertex: { module: depthResMod, entryPoint: "vs_depth_resolve" },
      fragment: { module: depthResMod, entryPoint: "fs_depth_resolve", targets: [] },
      primitive: { topology: "triangle-list" },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" },
    });

    r.frameLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE | GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } }],
    });
    r.frameBindGroup = device.createBindGroup({ layout: r.frameLayout, entries: [{ binding: 0, resource: { buffer: r.frameUniformBuffer } }] });
    r.vmFrameBindGroup = device.createBindGroup({ layout: r.frameLayout, entries: [{ binding: 0, resource: { buffer: r.vmFrameUniformBuffer } }] });
    r.emptyLayout = device.createBindGroupLayout({ entries: [] });
    r.emptyBG = device.createBindGroup({ layout: r.emptyLayout, entries: [] });
    r.drawCtrlLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 16 } }],
    });
    r.fxParticleLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      ],
    });

    // glTF Compute Culling + Shadow + PrePass + PBR + Volumetric Beam/Additive + ViewModel
    r.gltfCullLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      ],
    });
    r.hizCullLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      ],
    });
    r.gltfCullPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.gltfCullLayout, r.hizCullLayout] }),
      compute: { module: device.createShaderModule({ code: GLTF_CULL_WGSL }), entryPoint: "cs_gltf_cull" },
    });
    r.hizDepthLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "depth" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "r32float" } },
      ],
    });
    r.hizDepthPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.hizDepthLayout] }),
      compute: { module: device.createShaderModule({ code: HIZ_BUILD_WGSL }), entryPoint: "cs_hiz_depth" },
    });
    r.hizMipLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "r32float" } },
      ],
    });
    r.hizMipPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.hizMipLayout] }),
      compute: { module: device.createShaderModule({ code: HIZ_MIP_WGSL }), entryPoint: "cs_hiz_mip" },
    });

    r.gltfShadowCullLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      ],
    });
    r.gltfShadowCullPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.gltfShadowCullLayout] }),
      compute: { module: device.createShaderModule({ code: GLTF_SHADOW_CULL_WGSL }), entryPoint: "cs_gltf_shadow_cull" },
    });

    r.gltfObjOnlyLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
      ],
    });
    r.gltfPbrSceneLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth", viewDimension: "2d-array" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "comparison" } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 6, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 7, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d-array" } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 11, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      ],
    });
    r.gltfMaterialLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      ],
    });

    const gltfVertLayout = [{
      arrayStride: 64,
      attributes: [
        { shaderLocation: 0, offset: 0,  format: "float32x3" },
        { shaderLocation: 1, offset: 12, format: "float32x3" },
        { shaderLocation: 2, offset: 24, format: "float32x4" },
        { shaderLocation: 3, offset: 40, format: "float32x2" },
        { shaderLocation: 4, offset: 48, format: "float32x4" },
      ],
    }];
    const mrtTargets = [{ format: "rgba16float" }, { format: "rgba8unorm" }];
    const gltfShadowPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.gltfObjOnlyLayout, r.gltfMaterialLayout, r.drawCtrlLayout] });
    const gltfPbrPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.gltfPbrSceneLayout, r.gltfMaterialLayout, r.drawCtrlLayout] });

    const gShMod = device.createShaderModule({ code: GLTF_SHADOW_WGSL });
    const shDepth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "less", depthBias: 2, depthBiasSlopeScale: 1.8 };
    r.gltfShadowOpaquePipe = device.createRenderPipeline({
      layout: gltfShadowPipeLayout, vertex: { module: gShMod, entryPoint: "vs_gltf_shadow", buffers: gltfVertLayout },
      primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" }, depthStencil: shDepth,
    });
    r.gltfShadowDoublePipe = device.createRenderPipeline({
      layout: gltfShadowPipeLayout, vertex: { module: gShMod, entryPoint: "vs_gltf_shadow", buffers: gltfVertLayout },
      primitive: { topology: "triangle-list", cullMode: "none", frontFace: "ccw" }, depthStencil: shDepth,
    });
    r.gltfShadowMaskPipe = device.createRenderPipeline({
      layout: gltfShadowPipeLayout, vertex: { module: gShMod, entryPoint: "vs_gltf_shadow", buffers: gltfVertLayout },
      fragment: { module: gShMod, entryPoint: "fs_gltf_shadow_mask", targets: [] },
      primitive: { topology: "triangle-list", cullMode: "none", frontFace: "ccw" }, depthStencil: shDepth,
    });

    const preDepth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
    r.gltfPrepassCullPipe = null;
    r.gltfPrepassDoublePipe = null;
    r.gltfPrepassMaskPipe = null;

    const useF16 = r.shaderF16Active;
    const gPbrMod = device.createShaderModule({ code: withShaderPrecision(GLTF_PBR_WGSL, useF16) });
    const eqDepth = { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater-equal" };
    const noWriteDepth = { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater" };
    const alphaBlend = {
      color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
      alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    };
    const addBlend = {
      color: { srcFactor: "one", dstFactor: "one", operation: "add" },
      alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" },
    };
    const mrtNoWrite = { format: "rgba8unorm", writeMask: 0 };
    const decalDepth = { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater-equal", depthBias: 4, depthBiasSlopeScale: 2.0 };

    const fxMod = device.createShaderModule({ code: FX_PARTICLES_WGSL });
    const fxPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.fxParticleLayout] });
    const fxVertBuffers = [
      { arrayStride: 8, stepMode: "vertex", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] },
      { arrayStride: 16, stepMode: "instance", attributes: [{ shaderLocation: 1, offset: 0, format: "float32x4" }] },
      { arrayStride: 16, stepMode: "instance", attributes: [{ shaderLocation: 2, offset: 0, format: "float32x4" }] },
      { arrayStride: 16, stepMode: "instance", attributes: [{ shaderLocation: 3, offset: 0, format: "float32x4" }] },
      { arrayStride: 16, stepMode: "instance", attributes: [{ shaderLocation: 4, offset: 0, format: "float32x4" }] },
    ];
    const fxLitBlend = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" } };
    r.fxParticleLitPipe = device.createRenderPipeline({
      layout: fxPipeLayout, vertex: { module: fxMod, entryPoint: "vs_fx_particle", buffers: fxVertBuffers },
      fragment: { module: fxMod, entryPoint: "fs_fx_particle", targets: [{ format: "rgba16float", blend: fxLitBlend }, mrtNoWrite] },
      primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: noWriteDepth,
    });
    r.fxParticleAddPipe = device.createRenderPipeline({
      layout: fxPipeLayout, vertex: { module: fxMod, entryPoint: "vs_fx_particle", buffers: fxVertBuffers },
      fragment: { module: fxMod, entryPoint: "fs_fx_particle", targets: [{ format: "rgba16float", blend: addBlend }, mrtNoWrite] },
      primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: noWriteDepth,
    });

    const skyMod = device.createShaderModule({ code: SKY_ATMOSPHERE_WGSL });
    r.skyPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout] }),
      vertex: { module: skyMod, entryPoint: "vs_sky" },
      fragment: { module: skyMod, entryPoint: "fs_sky", targets: mrtTargets },
      primitive: { topology: "triangle-list" },
      depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "equal" },
    });

    r.planarSceneLayout = null; r.planarScenePipe = null; r.planarSkyPipe = null; r.planarMipComputePipe = null; r.planarMipComputeLayout = null;
    if (r._planarShaders) {
      const ps = r._planarShaders;
      r.planarSceneLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
          { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
          { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
          { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
          { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        ],
      });
      const useClipDist = !!(r.gpu.hasClipDistances && (ps.buildPlanarSceneWgsl || ps.PLANAR_SCENE_CLIP_WGSL));
      r._planarUseClipDist = useClipDist;
      const planarCode = ps.buildPlanarSceneWgsl
        ? ps.buildPlanarSceneWgsl(useClipDist)
        : (useClipDist ? ps.PLANAR_SCENE_CLIP_WGSL : ps.PLANAR_SCENE_WGSL);
      const planarSceneMod = device.createShaderModule({ code: planarCode });
      const planarPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.planarSceneLayout, r.gltfMaterialLayout, r.drawCtrlLayout] });
      r.planarSceneCullPipe = device.createRenderPipeline({
        layout: planarPipeLayout,
        vertex: { module: planarSceneMod, entryPoint: "vs_planar_scene", buffers: gltfVertLayout },
        fragment: { module: planarSceneMod, entryPoint: "fs_planar_scene", targets: [{ format: "rgba16float" }] },
        primitive: { topology: "triangle-list", cullMode: "back", frontFace: "cw" }, depthStencil: preDepth,
      });
      r.planarScenePipe = device.createRenderPipeline({
        layout: planarPipeLayout,
        vertex: { module: planarSceneMod, entryPoint: "vs_planar_scene", buffers: gltfVertLayout },
        fragment: { module: planarSceneMod, entryPoint: "fs_planar_scene", targets: [{ format: "rgba16float" }] },
        primitive: { topology: "triangle-list", cullMode: "none", frontFace: "ccw" }, depthStencil: preDepth,
      });
      r.planarSceneMaskPipe = device.createRenderPipeline({
        layout: planarPipeLayout,
        vertex: { module: planarSceneMod, entryPoint: "vs_planar_scene", buffers: gltfVertLayout },
        fragment: { module: planarSceneMod, entryPoint: "fs_planar_mask", targets: [{ format: "rgba16float" }] },
        primitive: { topology: "triangle-list", cullMode: "none", frontFace: "ccw" }, depthStencil: preDepth,
      });
      const planarSkyMod = device.createShaderModule({ code: ps.PLANAR_SKY_WGSL });
      r.planarSkyPipe = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout] }),
        vertex: { module: planarSkyMod, entryPoint: "vs_planar_sky" },
        fragment: { module: planarSkyMod, entryPoint: "fs_planar_sky", targets: [{ format: "rgba16float" }] },
        primitive: { topology: "triangle-list" },
        depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "equal" },
      });

      if (ps.PLANAR_MIP_CS_WGSL) {
        r.planarMipComputeLayout = device.createBindGroupLayout({
          entries: [
            { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
            { binding: 1, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba16float" } },
          ],
        });
        const planarMipMod = device.createShaderModule({ code: withShaderPrecision(ps.PLANAR_MIP_CS_WGSL, useF16) });
        r.planarMipComputePipe = device.createComputePipeline({
          layout: device.createPipelineLayout({ bindGroupLayouts: [r.planarMipComputeLayout] }),
          compute: { module: planarMipMod, entryPoint: "cs_planar_mip" },
        });
      }
    }



    r.gtaoLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "depth" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba8unorm" } },
      ],
    });
    r.gtaoPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.gtaoLayout] }),
      compute: { module: device.createShaderModule({ code: GTAO_WGSL }), entryPoint: "cs_gtao" },
    });
    r.aoBlurLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba8unorm" } },
      ],
    });
    r.aoBlurPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.aoBlurLayout] }),
      compute: { module: device.createShaderModule({ code: withShaderPrecision(BILATERAL_AO_WGSL, useF16) }), entryPoint: "cs_blur" },
    });

    r.ssrTraceLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "depth" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba16float" } },
      ],
    });
    r.ssrTracePipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.ssrTraceLayout] }),
      compute: { module: device.createShaderModule({ code: SSR_TRACE_WGSL }), entryPoint: "cs_ssr" },
    });
    r.ssrBlurLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba16float" } },
      ],
    });
    r.ssrBlurPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.ssrBlurLayout] }),
      compute: { module: device.createShaderModule({ code: SSR_BLUR_WGSL }), entryPoint: "cs_ssr_blur" },
    });
    r.ssrBlendLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth" } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      ],
    });
    const ssrBlendMod = device.createShaderModule({ code: SSR_BLEND_WGSL });
    r.ssrBlendPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.emptyLayout, r.ssrBlendLayout] }),
      vertex: { module: ssrBlendMod, entryPoint: "vs_ssr_blend" },
      fragment: { module: ssrBlendMod, entryPoint: "fs_ssr_blend", targets: [{ format: "rgba16float", blend: alphaBlend }] },
      primitive: { topology: "triangle-list" },
    });

    r.envZonesRainLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "uniform" } }] });
    r.envZonesRainBG = device.createBindGroup({ layout: r.envZonesRainLayout, entries: [{ binding: 0, resource: { buffer: r.envZonesBuffer } }] });
    const rainMod = device.createShaderModule({ code: RAIN_WGSL });
    r.rainPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.envZonesRainLayout] }),
      vertex: { module: rainMod, entryPoint: "vs_rain" },
      fragment: { module: rainMod, entryPoint: "fs_rain", targets: [{ format: "rgba16float", blend: alphaBlend }, mrtNoWrite] },
      primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: noWriteDepth,
    });
    const splashMod = device.createShaderModule({ code: RAIN_SPLASH_WGSL });
    r.rainSplashPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.envZonesRainLayout] }),
      vertex: { module: splashMod, entryPoint: "vs_rain_splash" },
      fragment: { module: splashMod, entryPoint: "fs_rain_splash", targets: [{ format: "rgba16float", blend: alphaBlend }, mrtNoWrite] },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: noWriteDepth,
    });

    r.pmremBakeLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } }],
    });
    const pmBakeMod = device.createShaderModule({ code: PMREM_BAKE_WGSL });
    r.pmremBakePipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.pmremBakeLayout] }),
      vertex: { module: pmBakeMod, entryPoint: "vs_pmrem" },
      fragment: { module: pmBakeMod, entryPoint: "fs_pmrem_bake", targets: [{ format: "rgba16float" }] },
      primitive: { topology: "triangle-list" },
    });
    r.pmremBakeBGs = [0, 1].map((l) => device.createBindGroup({
      layout: r.pmremBakeLayout,
      entries: [{ binding: 0, resource: { buffer: r.pmremBakeBufs[l] } }],
    }));

    r.pmremFilterLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d-array" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      ],
    });
    const pmFltMod = device.createShaderModule({ code: PMREM_PREFILTER_WGSL });
    r.pmremFilterPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.pmremFilterLayout] }),
      vertex: { module: pmFltMod, entryPoint: "vs_pmrem" },
      fragment: { module: pmFltMod, entryPoint: "fs_pmrem_prefilter", targets: [{ format: "rgba16float" }] },
      primitive: { topology: "triangle-list" },
    });
    r.pmremFilterBGs = [0, 1].map((l) => [0, 1, 2, 3, 4].map((idx) => device.createBindGroup({
      layout: r.pmremFilterLayout,
      entries: [
        { binding: 0, resource: { buffer: r.pmremFilterBufs[l][idx] } },
        { binding: 1, resource: r.pmremBaseArrayView },
        { binding: 2, resource: r.linearClampSampler },
      ],
    })));

    r.volFogLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "depth" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "depth", viewDimension: "2d-array" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, sampler: { type: "comparison" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba16float" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      ],
    });
    r.volFogPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.volFogLayout] }),
      compute: { module: device.createShaderModule({ code: VOLUMETRIC_FOG_WGSL }), entryPoint: "cs_volfog" },
    });
    r.fogBlurLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba16float" } },
      ],
    });
    r.fogBlurPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.fogBlurLayout] }),
      compute: { module: device.createShaderModule({ code: withShaderPrecision(FOG_BLUR_WGSL, useF16) }), entryPoint: "cs_fog_blur" },
    });

    r.bloomLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba16float" } },
      ],
    });
    r.bloomPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.bloomLayout] }),
      compute: { module: device.createShaderModule({ code: withShaderPrecision(BLOOM_WGSL, useF16) }), entryPoint: "cs_bloom" },
    });
    r.streakLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba16float" } },
      ],
    });
    r.streakPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.streakLayout] }),
      compute: { module: device.createShaderModule({ code: withShaderPrecision(ANAMORPHIC_WGSL, useF16) }), entryPoint: "cs_streak" },
    });
    r.adaptLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "depth" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
      ],
    });
    r.adaptPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.adaptLayout] }),
      compute: { module: device.createShaderModule({ code: ADAPT_LUMA_WGSL }), entryPoint: "cs_adapt" },
    });

    r.compPassLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth" } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      ],
    });
    const compMod = device.createShaderModule({ code: withShaderPrecision(COMPOSITE_WGSL, useF16) });
    r.compPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.emptyLayout, r.compPassLayout] }),
      vertex: { module: compMod, entryPoint: "vs_comp" },
      fragment: { module: compMod, entryPoint: "fs_comp", targets: [{ format: "rgba8unorm" }] },
      primitive: { topology: "triangle-list" },
    });

    r.fxaaPassLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      ],
    });
    const fxaaMod = device.createShaderModule({ code: withShaderPrecision(FXAA_WGSL, useF16) });
    r.fxaaPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.emptyLayout, r.fxaaPassLayout] }),
      vertex: { module: fxaaMod, entryPoint: "vs_fxaa" },
      fragment: { module: fxaaMod, entryPoint: "fs_fxaa", targets: [{ format: gpu.format }] },
      primitive: { topology: "triangle-list" },
    });

    r._msaaCfg = {
      gltfVertLayout, mrtTargets, mrtNoWrite, gltfShadowPipeLayout, gltfPbrPipeLayout, gPbrMod, preDepth, eqDepth, noWriteDepth, decalDepth,
      alphaBlend, addBlend, fxLitBlend, fxPipeLayout, fxMod, fxVertBuffers, skyMod, ssrBlendMod, rainMod, splashMod,
    };
}

export function drawGltfBatchesIndirect(r, pass, batches, indirectBuf, g, cascadeIdx = 0) {
    const stride = r.drawCtrlStride, baseSlot = cascadeIdx * g.batchCount;
    let lastMat = -1;
    for (let i = 0; i < batches.length; i++) {
      const b = batches[i];
      if (b.materialIndex !== lastMat) { pass.setBindGroup(2, g.materials[b.materialIndex].bindGroup); lastMat = b.materialIndex; }
      pass.setBindGroup(3, g.drawCtrlBG, [(baseSlot + b.batchId) * stride]);
      pass.drawIndexedIndirect(indirectBuf, b.batchId * 20);
    }
}

function computeSpecBitsForBatch(b, m, usePlanar, usePreGtao, useRain, planarY, planarMaxRough) {
    let specBits = m.baseSpecBits;
    if (m.specMode === 1) {
      const nearPlanarY = b.upwardMinY <= (planarY + 0.10) && b.upwardMaxY >= (planarY - 0.10);
      if (usePlanar && nearPlanarY && m.minPossibleRough <= (planarMaxRough + 0.02)) specBits |= 64;
      if (usePreGtao) specBits |= 128;
      if (useRain && (m.hasPuddleMap || nearPlanarY || m.roughnessFactor <= 0.25)) specBits |= 256;
    }
    return specBits;
}

function buildSpecializedPbrDesc(r, passKind, specBits) {
    const c = r._msaaCfg;
    const mode = specBits & 3;
    const constants = mode === 1
      ? {
          0: 1,
          1: (specBits & 4) ? 1 : 0,
          2: (specBits & 8) ? 1 : 0,
          3: (specBits & 16) ? 1 : 0,
          4: (specBits & 32) ? 1 : 0,
          5: (specBits & 64) ? 1 : 0,
          6: (specBits & 128) ? 1 : 0,
          7: (specBits & 256) ? 1 : 0,
        }
      : { 0: mode };
    const isVm = passKind >= 9;
    const isMsaa = (passKind >= 6 && passKind <= 8) || passKind >= 11;
    const isMask = passKind === 2 || passKind === 5 || passKind === 8;
    const isEqDepth = passKind >= 3 && passKind <= 5;
    const cullBack = passKind === 0 || passKind === 3 || passKind === 6 || passKind === 9 || passKind === 11;
    const entryPoint = isVm ? "fs_gltf_viewmodel" : (isMask ? "fs_gltf_mask" : "fs_gltf_opaque");
    const targets = isVm ? [{ format: "rgba16float" }] : c.mrtTargets;
    const desc = {
      layout: c.gltfPbrPipeLayout,
      vertex: { module: c.gPbrMod, entryPoint: "vs_gltf_pbr", buffers: c.gltfVertLayout },
      fragment: { module: c.gPbrMod, entryPoint, targets, constants },
      primitive: { topology: "triangle-list", cullMode: cullBack ? "back" : "none", frontFace: "ccw" },
      depthStencil: isEqDepth ? c.eqDepth : c.preDepth,
    };
    if (isMsaa) desc.multisample = { count: 4 };
    return desc;
}

export function getSpecializedPbrPipeline(r, passKind, specBits) {
    const key = (passKind << 10) | specBits;
    let pipe = r._pbrPipeCache.get(key);
    if (pipe) return pipe;
    pipe = r.device.createRenderPipeline(buildSpecializedPbrDesc(r, passKind, specBits));
    r._pbrPipeCache.set(key, pipe);
    return pipe;
}

function drawGltfBatchesSpecialized(r, pass, batches, indirectBuf, g, passKind, usePlanar, usePreGtao, useRain, planarY, planarMaxRough) {
    const stride = r.drawCtrlStride;
    let lastPipe = null;
    let lastMat = -1;
    for (let i = 0; i < batches.length; i++) {
      const b = batches[i];
      const m = g.materials[b.materialIndex];
      const specBits = computeSpecBitsForBatch(b, m, usePlanar, usePreGtao, useRain, planarY, planarMaxRough);
      const pipe = getSpecializedPbrPipeline(r, passKind, specBits);
      if (pipe !== lastPipe) { pass.setPipeline(pipe); lastPipe = pipe; }
      if (b.materialIndex !== lastMat) { pass.setBindGroup(2, m.bindGroup); lastMat = b.materialIndex; }
      pass.setBindGroup(3, g.drawCtrlBG, [b.batchId * stride]);
      pass.drawIndexedIndirect(indirectBuf, b.batchId * 20);
    }
}

function activeGltfSig(activeGltfs, shadowOnly = false) {
    let h = 2166136261;
    for (let i = 0; i < activeGltfs.length; i++) {
      const o = activeGltfs[i];
      if (shadowOnly && !o.castShadow) continue;
      if (o.gpu.solidItemCount === 0) continue;
      h = Math.imul(h ^ (o.id | 0), 16777619) >>> 0;
    }
    return h;
}

export function getOrBuildMainBundle(r, activeGltfs, useMsaa, usePrepass, preGtaoActive, usePlanar, useRain) {
    const sig = activeGltfSig(activeGltfs, false);
    const key = `m|${r._bundleEpoch}|${sig}|${useMsaa ? 4 : 1}|${usePrepass ? 1 : 0}|${preGtaoActive ? 1 : 0}|${usePlanar ? 1 : 0}|${useRain ? 1 : 0}`;
    let bundle = r._bundleCache.get(key);
    if (bundle) return bundle;
    const pbrBaseKind = useMsaa ? 6 : (usePrepass ? 3 : 0);
    const enc = r.device.createRenderBundleEncoder({
      colorFormats: ["rgba16float", "rgba8unorm"],
      depthStencilFormat: "depth32float",
      sampleCount: useMsaa ? 4 : 1,
    });
    for (let o = 0; o < activeGltfs.length; o++) {
      const obj = activeGltfs[o], g = obj.gpu;
      if (g.solidItemCount === 0) continue;
      enc.setBindGroup(0, r.frameBindGroup);
      enc.setBindGroup(1, preGtaoActive ? obj.pbrSceneBGWithAO : obj.pbrSceneBGNoAO);
      enc.setVertexBuffer(0, g.uberVB);
      enc.setIndexBuffer(g.uberIB, "uint32");
      if (g.opaqueCullBatches.length > 0) drawGltfBatchesSpecialized(r, enc, g.opaqueCullBatches, g.mainIndirectBuffer, g, pbrBaseKind, usePlanar, preGtaoActive, useRain, r.planarY, r.planarMaxRough);
      if (g.opaqueDoubleBatches.length > 0) drawGltfBatchesSpecialized(r, enc, g.opaqueDoubleBatches, g.mainIndirectBuffer, g, pbrBaseKind + 1, usePlanar, preGtaoActive, useRain, r.planarY, r.planarMaxRough);
      if (g.maskBatches.length > 0) drawGltfBatchesSpecialized(r, enc, g.maskBatches, g.mainIndirectBuffer, g, pbrBaseKind + 2, usePlanar, preGtaoActive, useRain, r.planarY, r.planarMaxRough);
    }
    bundle = enc.finish();
    r._bundleCache.set(key, bundle);
    return bundle;
}

export function getOrBuildPlanarBundle(r, activeGltfs) {
    const sig = activeGltfSig(activeGltfs, false);
    const key = `p|${r._bundleEpoch}|${sig}`;
    let bundle = r._bundleCache.get(key);
    if (bundle) return bundle;
    const enc = r.device.createRenderBundleEncoder({
      colorFormats: ["rgba16float"],
      depthStencilFormat: "depth32float",
      sampleCount: 1,
    });
    for (let o = 0; o < activeGltfs.length; o++) {
      const g = activeGltfs[o].gpu;
      if (g.solidItemCount === 0 || !g.planarSceneBG) continue;
      enc.setBindGroup(0, r.frameBindGroup);
      enc.setBindGroup(1, g.planarSceneBG);
      enc.setVertexBuffer(0, g.uberVB);
      enc.setIndexBuffer(g.uberIB, "uint32");
      if (g.opaqueCullBatches.length > 0) { enc.setPipeline(r.planarSceneCullPipe); drawGltfBatchesIndirect(r, enc, g.opaqueCullBatches, g.planarIndirectBuffer, g, 0); }
      if (g.opaqueDoubleBatches.length > 0) { enc.setPipeline(r.planarScenePipe); drawGltfBatchesIndirect(r, enc, g.opaqueDoubleBatches, g.planarIndirectBuffer, g, 0); }
      if (g.maskBatches.length > 0) { enc.setPipeline(r.planarSceneMaskPipe); drawGltfBatchesIndirect(r, enc, g.maskBatches, g.planarIndirectBuffer, g, 0); }
    }
    bundle = enc.finish();
    r._bundleCache.set(key, bundle);
    return bundle;
}

export function getOrBuildShadowBundle(r, activeGltfs, c) {
    const sig = activeGltfSig(activeGltfs, true);
    const key = `s|${r._bundleEpoch}|${sig}|${c}`;
    let bundle = r._bundleCache.get(key);
    if (bundle) return bundle;
    const enc = r.device.createRenderBundleEncoder({
      colorFormats: [],
      depthStencilFormat: "depth32float",
      sampleCount: 1,
    });
    for (let o = 0; o < activeGltfs.length; o++) {
      const obj = activeGltfs[o], g = obj.gpu;
      if (!obj.castShadow || g.solidItemCount === 0) continue;
      enc.setBindGroup(0, r.frameBindGroup);
      enc.setBindGroup(1, g.shadowObjBGs[c]);
      enc.setVertexBuffer(0, g.uberVB);
      enc.setIndexBuffer(g.uberIB, "uint32");
      if (g.opaqueCullBatches.length > 0) { enc.setPipeline(r.gltfShadowOpaquePipe); drawGltfBatchesIndirect(r, enc, g.opaqueCullBatches, g.shadowIndirectBuffers[c], g, c); }
      if (g.opaqueDoubleBatches.length > 0) { enc.setPipeline(r.gltfShadowDoublePipe); drawGltfBatchesIndirect(r, enc, g.opaqueDoubleBatches, g.shadowIndirectBuffers[c], g, c); }
      if (g.maskBatches.length > 0) { enc.setPipeline(r.gltfShadowMaskPipe); drawGltfBatchesIndirect(r, enc, g.maskBatches, g.shadowIndirectBuffers[c], g, c); }
    }
    bundle = enc.finish();
    r._bundleCache.set(key, bundle);
    return bundle;
}

export function ensurePrepassPipelines(r) {
    if (r.gltfPrepassCullPipe) return;
    const { device } = r;
    const c = r._msaaCfg;
    const gPreMod = device.createShaderModule({ code: GLTF_PREPASS_WGSL });
    r.gltfPrepassCullPipe = device.createRenderPipeline({
      layout: c.gltfShadowPipeLayout, vertex: { module: gPreMod, entryPoint: "vs_gltf_prepass", buffers: c.gltfVertLayout },
      fragment: { module: gPreMod, entryPoint: "fs_gltf_prepass_opaque", targets: [{ format: "rgba16float" }] },
      primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" }, depthStencil: c.preDepth,
    });
    r.gltfPrepassDoublePipe = device.createRenderPipeline({
      layout: c.gltfShadowPipeLayout, vertex: { module: gPreMod, entryPoint: "vs_gltf_prepass", buffers: c.gltfVertLayout },
      fragment: { module: gPreMod, entryPoint: "fs_gltf_prepass_opaque", targets: [{ format: "rgba16float" }] },
      primitive: { topology: "triangle-list", cullMode: "none", frontFace: "ccw" }, depthStencil: c.preDepth,
    });
    r.gltfPrepassMaskPipe = device.createRenderPipeline({
      layout: c.gltfShadowPipeLayout, vertex: { module: gPreMod, entryPoint: "vs_gltf_prepass", buffers: c.gltfVertLayout },
      fragment: { module: gPreMod, entryPoint: "fs_gltf_prepass_mask", targets: [{ format: "rgba16float" }] },
      primitive: { topology: "triangle-list", cullMode: "none", frontFace: "ccw" }, depthStencil: c.preDepth,
    });
}

const _LEAN_OVERLAY_CONST = { 0: 0, 1: 0, 2: 1, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };

function overlayKeyForMode(mode, isMrt) {
    const base = mode === "decal" ? "decal" : (mode === "beam" ? "beam" : (mode === "additive" ? "additive" : "blend"));
    return isMrt ? `${base}Mrt` : base;
}

function buildOverlayDesc(r, sampleCount, key) {
    const c = r._msaaCfg;
    const isMrt = key.endsWith("Mrt");
    const base = isMrt ? key.slice(0, -3) : key;
    const fs = base === "decal" ? "fs_gltf_decal" : (base === "beam" ? "fs_gltf_beam" : (base === "additive" ? "fs_gltf_additive" : "fs_gltf_blend"));
    const blend = (base === "beam" || base === "additive") ? c.addBlend : c.alphaBlend;
    const targets = isMrt ? [{ format: "rgba16float", blend }, c.mrtNoWrite] : [{ format: "rgba16float", blend }];
    const depthStencil = base === "decal" ? c.decalDepth : c.noWriteDepth;
    const useConst = base !== "beam";
    const desc = {
      layout: c.gltfPbrPipeLayout,
      vertex: { module: c.gPbrMod, entryPoint: "vs_gltf_pbr", buffers: c.gltfVertLayout },
      fragment: useConst
        ? { module: c.gPbrMod, entryPoint: fs, targets, constants: _LEAN_OVERLAY_CONST }
        : { module: c.gPbrMod, entryPoint: fs, targets },
      primitive: { topology: "triangle-list", cullMode: "none", frontFace: "ccw" },
      depthStencil,
    };
    if (sampleCount > 1) desc.multisample = { count: sampleCount };
    return desc;
}

function buildMsaaAuxDesc(r, key) {
    const c = r._msaaCfg;
    const ms4 = { count: 4 };
    if (key === "fxLit") {
      return {
        layout: c.fxPipeLayout, vertex: { module: c.fxMod, entryPoint: "vs_fx_particle", buffers: c.fxVertBuffers },
        fragment: { module: c.fxMod, entryPoint: "fs_fx_particle", targets: [{ format: "rgba16float", blend: c.fxLitBlend }, c.mrtNoWrite] },
        primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: c.noWriteDepth, multisample: ms4,
      };
    }
    if (key === "fxAdd") {
      return {
        layout: c.fxPipeLayout, vertex: { module: c.fxMod, entryPoint: "vs_fx_particle", buffers: c.fxVertBuffers },
        fragment: { module: c.fxMod, entryPoint: "fs_fx_particle", targets: [{ format: "rgba16float", blend: c.addBlend }, c.mrtNoWrite] },
        primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: c.noWriteDepth, multisample: ms4,
      };
    }
    if (key === "sky") {
      return {
        layout: r.device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout] }),
        vertex: { module: c.skyMod, entryPoint: "vs_sky" },
        fragment: { module: c.skyMod, entryPoint: "fs_sky", targets: c.mrtTargets },
        primitive: { topology: "triangle-list" },
        depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "equal" }, multisample: ms4,
      };
    }
    if (key === "ssrBlend") {
      return {
        layout: r.device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.emptyLayout, r.ssrBlendLayout] }),
        vertex: { module: c.ssrBlendMod, entryPoint: "vs_ssr_blend" },
        fragment: { module: c.ssrBlendMod, entryPoint: "fs_ssr_blend", targets: [{ format: "rgba16float", blend: c.alphaBlend }] },
        primitive: { topology: "triangle-list" }, multisample: ms4,
      };
    }
    if (key === "rain") {
      return {
        layout: r.device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.envZonesRainLayout] }),
        vertex: { module: c.rainMod, entryPoint: "vs_rain" },
        fragment: { module: c.rainMod, entryPoint: "fs_rain", targets: [{ format: "rgba16float", blend: c.alphaBlend }, c.mrtNoWrite] },
        primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: c.noWriteDepth, multisample: ms4,
      };
    }
    if (key === "rainSplash") {
      return {
        layout: r.device.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, r.envZonesRainLayout] }),
        vertex: { module: c.splashMod, entryPoint: "vs_rain_splash" },
        fragment: { module: c.splashMod, entryPoint: "fs_rain_splash", targets: [{ format: "rgba16float", blend: c.alphaBlend }, c.mrtNoWrite] },
        primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: c.noWriteDepth, multisample: ms4,
      };
    }
    return buildOverlayDesc(r, 4, key);
}

export function getOverlayPipeline(r, sampleCount, mode, isMrt) {
    const key = overlayKeyForMode(mode, isMrt);
    const bag = sampleCount > 1 ? (r._msaaPipes || (r._msaaPipes = {})) : (r._overlay1xPipes || (r._overlay1xPipes = {}));
    if (bag[key]) return bag[key];
    bag[key] = r.device.createRenderPipeline(buildOverlayDesc(r, sampleCount, key));
    return bag[key];
}

export function getMsaaAuxPipeline(r, key) {
    const bag = r._msaaPipes || (r._msaaPipes = {});
    if (bag[key]) return bag[key];
    bag[key] = r.device.createRenderPipeline(buildMsaaAuxDesc(r, key));
    return bag[key];
}

export async function warmupPipelinesAsync(r) {
    const t0 = performance.now();
    const { device, preset } = r;
    const usePrepass = !!r.useDepthPrepass;
    const useMsaa = r.msaaSamples >= 4 && !usePrepass;
    const preGtaoActive = usePrepass && preset.gtaoEnabled && r.gtaoToggle;
    const useRain = r.rainToggle && r.rainAmount > 0.02;
    const useSsr = !!(preset.ssrEnabled && r.ssrToggle && !r.planarToggle);
    const pbrBaseKind = useMsaa ? 6 : (usePrepass ? 3 : 0);

    if (useMsaa) ensureMsaaTargets(r);
    if (usePrepass) ensurePrepassPipelines(r);
    if (r.planarToggle && r.planarScenePipe) {
      ensurePlanarTargets(r);
      if (r.aoHalfB) {
        r.gltfManager.rebuildAllPassBindGroups(r.shadowArrayView, r.aoHalfB.createView(), r.whiteFallbackView, r.planarColorView);
      }
    }

    const pendingKeys = new Map();
    const queueKey = (passKind, specBits) => {
      const key = (passKind << 10) | specBits;
      if (!r._pbrPipeCache.has(key) && !pendingKeys.has(key)) {
        pendingKeys.set(key, buildSpecializedPbrDesc(r, passKind, specBits));
      }
    };

    // 仅收集当前场景真实使用到的叠加管线与 MSAA 辅助管线，避免空编译 10+ 条无关管线
    const auxBag = useMsaa ? (r._msaaPipes || (r._msaaPipes = {})) : (r._overlay1xPipes || (r._overlay1xPipes = {}));
    const auxWanted = new Set();
    if (useMsaa) {
      auxWanted.add("sky");
      if (useRain) { auxWanted.add("rain"); auxWanted.add("rainSplash"); }
      if (useSsr) auxWanted.add("ssrBlend");
      for (let i = 0; i < r.particleBatches.length; i++) {
        auxWanted.add(r.particleBatches[i].lit ? "fxLit" : "fxAdd");
      }
    }

    const objs = r.gltfManager.objects;
    const planarStates = r.planarToggle ? [true, false] : [false];
    for (let o = 0; o < objs.length; o++) {
      const obj = objs[o];
      if (!obj || !obj.gpu) continue;
      const g = obj.gpu;
      if (obj.isViewModel) {
        for (let b = 0; b < g.batches.length; b++) {
          const bt = g.batches[b];
          const m = g.materials[bt.materialIndex];
          const vmKind = (useMsaa ? 11 : 9) + (bt.passType === 0 ? 0 : 1);
          queueKey(vmKind, m.baseSpecBits & ~32);
        }
        for (let k = 0; k < g.blendItems.length; k++) {
          const gm = g.materials[g.blendItems[k].materialIndex];
          auxWanted.add(overlayKeyForMode(gm.blendMode, false));
        }
      } else {
        const groups = [g.opaqueCullBatches, g.opaqueDoubleBatches, g.maskBatches];
        for (let pt = 0; pt < 3; pt++) {
          const list = groups[pt];
          for (let i = 0; i < list.length; i++) {
            const bt = list[i];
            const m = g.materials[bt.materialIndex];
            for (let pi = 0; pi < planarStates.length; pi++) {
              const sb = computeSpecBitsForBatch(bt, m, planarStates[pi], preGtaoActive, useRain, r.planarY, r.planarMaxRough);
              queueKey(pbrBaseKind + pt, sb);
            }
          }
        }
        for (let k = 0; k < g.blendItems.length; k++) {
          const gm = g.materials[g.blendItems[k].materialIndex];
          auxWanted.add(overlayKeyForMode(gm.blendMode, true));
        }
      }
    }

    const entries = Array.from(pendingKeys.entries());
    const auxSpecs = [];
    for (const k of auxWanted) {
      if (!auxBag[k]) auxSpecs.push([k, useMsaa ? buildMsaaAuxDesc(r, k) : buildOverlayDesc(r, 1, k)]);
    }

    const useAsync = typeof device.createRenderPipelineAsync === "function";
    if (useAsync) {
      const allJobs = [
        ...entries.map(([, desc]) => device.createRenderPipelineAsync(desc)),
        ...auxSpecs.map(([, desc]) => device.createRenderPipelineAsync(desc)),
      ];
      const compiled = allJobs.length > 0 ? await Promise.all(allJobs) : [];
      for (let i = 0; i < entries.length; i++) r._pbrPipeCache.set(entries[i][0], compiled[i]);
      for (let i = 0; i < auxSpecs.length; i++) auxBag[auxSpecs[i][0]] = compiled[entries.length + i];
    } else {
      for (let i = 0; i < entries.length; i++) r._pbrPipeCache.set(entries[i][0], device.createRenderPipeline(entries[i][1]));
      for (let i = 0; i < auxSpecs.length; i++) auxBag[auxSpecs[i][0]] = device.createRenderPipeline(auxSpecs[i][1]);
    }

    // 预录静态 GPURenderBundle（主场景室外/室内 + 平面反射 + 级联阴影），消除首帧录制开销
    const activeGltfs = [];
    for (let o = 0; o < objs.length; o++) {
      const gObj = objs[o];
      if (gObj.visible && gObj.gpu && gObj.pbrSceneBGWithAO && !gObj.isViewModel) activeGltfs.push(gObj);
    }
    if (activeGltfs.length > 0) {
      for (let pi = 0; pi < planarStates.length; pi++) {
        getOrBuildMainBundle(r, activeGltfs, useMsaa, usePrepass, preGtaoActive, planarStates[pi], useRain);
      }
      if (r.planarToggle && r.planarScenePipe) getOrBuildPlanarBundle(r, activeGltfs);
      for (let c = 0; c < preset.shadowCascades; c++) getOrBuildShadowBundle(r, activeGltfs, c);
    }
    return { compiledCount: entries.length + auxSpecs.length, totalPipes: r._pbrPipeCache.size, bundles: r._bundleCache.size, ms: performance.now() - t0 };
}
