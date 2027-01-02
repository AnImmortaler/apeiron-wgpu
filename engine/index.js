// APEIRON-WGPU v0.0.1 — Pure WebGPU + WGSL Zero-Dependency 3D Engine Public Entry
// Import everything you need from a single module path.

export const APEIRON_VERSION = "0.0.1";

export { createGPUContext } from "./rhi/device.js";
export { FramePacer } from "./rhi/frame_pacer.js";
export { QUALITY_PRESETS, isMobileDevice, recommendQualityPreset, computeRenderResolution } from "./core/quality.js";
export { SceneGraph, AnimationPlayer, composeTRS, decomposeTRS, mulMat4Flat, slerpQuat } from "./core/scene_graph.js";
export { perspectiveReverseZ, orthoZO, lookAt, multiplyMat4, invertMat4 } from "./math/mat4.js";
export { ApeironRenderer } from "./render/apeiron_renderer.js";
export { GLTFAssetManager } from "./render/gltf_asset_manager.js";
export { WebGPUTextureBaker } from "./render/webgpu_texture_baker.js";
export {
  createBox, createPlane, createSphere, createCapsule,
  createTorus, createLathe, createExtrude2D, sampleCatmullRomCurve, createCatmullRomTube,
} from "./assets/proc_geo_core.js";
export { createProceduralAsset } from "./assets/proc_asset_builder.js";
export { buildPlanarSceneWgsl, PLANAR_SKY_WGSL, PLANAR_MIP_CS_WGSL } from "./shaders/planar_refl.js";
export { FPSController } from "./gameplay/fps_controller.js";
export { TouchControls } from "./gameplay/touch_controls.js";
