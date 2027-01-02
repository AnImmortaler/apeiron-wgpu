// Step 5B-2 多材质 glTF 2.0 PBR 着色器套件
// 新增：全局降雨湿润反光、水平水洼实时雨滴涟漪法线（驱动 SSR 倒影荡漾）、增强逆光暖金天空 IBL

import {
  WGSL_FRAME_STRUCTS, WGSL_ENV_STRUCTS, WGSL_GLTF_STRUCTS,
  WGSL_SAFETY_UTILS, WGSL_HASH_UTILS, WGSL_OCT_UTILS,
} from "./common_wgsl.js";

const GLTF_COMMON = /* wgsl */`
const PI: f32 = 3.14159265359;
${WGSL_FRAME_STRUCTS}
${WGSL_GLTF_STRUCTS}
${WGSL_SAFETY_UTILS}
${WGSL_HASH_UTILS}
${WGSL_OCT_UTILS}
${WGSL_ENV_STRUCTS}

struct PlanarParams {
  planeY: f32,
  strength: f32,
  maxRough: f32,
  enabled: f32,
};

fn evalGltfEnvZoneSDF(p: vec3<f32>, bmin: vec3<f32>, bmax: vec3<f32>, feather: f32) -> f32 {
  let c = (bmin + bmax) * 0.5;
  let h = max((bmax - bmin) * 0.5, vec3<f32>(0.01));
  let q = abs(p - c) - h;
  let distOut = length(max(q, vec3<f32>(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
  return smoothstep(max(feather, 0.05), -max(feather * 0.35, 0.05), distOut);
}

struct GOut {
  @location(0) hdr: vec4<f32>,
  @location(1) surface: vec4<f32>,
};



fn gltfRippleLayer(xz: vec2<f32>, scale: f32, time: f32, seedOff: vec2<f32>) -> vec2<f32> {
  let p = xz * scale + seedOff;
  let cell = floor(p);
  let local = fract(p);
  var grad = vec2<f32>(0.0);

  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let nc = cell + vec2<f32>(f32(dx), f32(dy));
      let rnd = apeironHash22(nc);
      let phase = fract(time * (0.72 + rnd.x * 0.48) + rnd.y);
      let center = vec2<f32>(f32(dx), f32(dy)) + (0.2 + 0.6 * rnd);
      let diff = local - center;
      let dist = length(diff);
      let maxR = 0.44 * phase;
      let ringDist = dist - maxR;
      let env = exp(-ringDist * ringDist * 150.0) * (1.0 - phase) * smoothstep(0.0, 0.08, phase);
      let waveSlope = cos(ringDist * 40.0) * env;
      grad = grad + (diff / max(dist, 0.001)) * waveSlope;
    }
  }
  return grad;
}

fn evalBeadPlane(uv: vec2<f32>, scale: f32, time: f32, driftY: f32, seed: vec2<f32>) -> vec3<f32> {
  let p = uv * scale + seed + vec2<f32>(0.0, time * driftY);
  let cell = floor(p);
  let f = fract(p);
  let rnd = apeironHash22(cell);
  let rnd2 = apeironHash22(cell + vec2<f32>(19.3, 47.1));
  let exist = step(0.36, rnd.x);
  let center = vec2<f32>(0.22, 0.22) + rnd2 * 0.56;
  var d = f - center;
  let yStretch = select(1.0, 0.76, driftY > 0.10);
  d.y = d.y * yStretch;
  let dist = length(d);
  let rad = mix(0.14, 0.30, rnd.y);
  let mask = smoothstep(rad, rad * 0.22, dist) * exist;
  let dome = (d / max(rad, 0.04)) * mask;
  return vec3<f32>(dome.x, dome.y, mask);
}

fn evalSurfaceWaterBeads(localP: vec3<f32>, localN: vec3<f32>, time: f32) -> vec4<f32> {
  let an = abs(localN);
  var g = vec3<f32>(0.0);
  var m = 0.0;
  if (an.y >= an.x && an.y >= an.z) {
    let b1 = evalBeadPlane(localP.xz, 108.0, time, 0.03, vec2<f32>(1.7, 3.1));
    let b2 = evalBeadPlane(localP.xz, 205.0, time, 0.0, vec2<f32>(11.3, 7.9));
    let gx = b1.x * 0.88 + b2.x * 0.55;
    let gz = b1.y * 0.88 + b2.y * 0.55;
    g = vec3<f32>(gx, 0.0, gz);
    m = clamp(b1.z * 0.95 + b2.z * 0.72, 0.0, 1.0);
  } else if (an.x >= an.z) {
    let b1 = evalBeadPlane(vec2<f32>(localP.z, localP.y), 98.0, time, 0.28, vec2<f32>(5.3, 2.7));
    let b2 = evalBeadPlane(vec2<f32>(localP.z, localP.y), 195.0, time, 0.09, vec2<f32>(17.1, 9.4));
    let gz = b1.x * 0.88 + b2.x * 0.55;
    let gy = b1.y * 0.88 + b2.y * 0.55;
    g = vec3<f32>(0.0, gy, gz);
    m = clamp(b1.z * 0.95 + b2.z * 0.72, 0.0, 1.0);
  } else {
    let b1 = evalBeadPlane(vec2<f32>(localP.x, localP.y), 98.0, time, 0.28, vec2<f32>(9.1, 4.3));
    let b2 = evalBeadPlane(vec2<f32>(localP.x, localP.y), 195.0, time, 0.09, vec2<f32>(21.7, 13.2));
    let gx = b1.x * 0.88 + b2.x * 0.55;
    let gy = b1.y * 0.88 + b2.y * 0.55;
    g = vec3<f32>(gx, gy, 0.0);
    m = clamp(b1.z * 0.95 + b2.z * 0.72, 0.0, 1.0);
  }
  return vec4<f32>(g, m);
}



fn evalVerticalRainStreaks(worldPos: vec3<f32>, geomN: vec3<f32>, time: f32) -> vec3<f32> {
  let hCoord = select(worldPos.x, worldPos.z, abs(geomN.x) > abs(geomN.z));
  let colUV = vec2<f32>(hCoord * 2.8, worldPos.y * 0.65);
  let colId = floor(colUV.x * 5.0);
  let colFrac = fract(colUV.x * 5.0) - 0.5;
  let rnd = apeironHash22(vec2<f32>(colId, floor(hCoord * 0.35)));
  let spd = 0.55 + rnd.x * 0.85;
  let yFlow = worldPos.y * (1.2 + rnd.y * 0.9) + time * spd;
  let yCell = floor(yFlow);
  let yFrac = fract(yFlow);
  let dropRnd = apeironHash21(vec2<f32>(colId * 3.7, yCell));
  let xWiggle = sin(worldPos.y * 5.5 + rnd.x * 12.0) * 0.14;
  let dx = colFrac - xWiggle;
  let beadDist = length(vec2<f32>(dx * 2.4, (yFrac - 0.18) * 5.2));
  let bead = smoothstep(0.42, 0.06, beadDist) * step(0.32, dropRnd);
  let trail = smoothstep(0.18, 0.02, abs(dx)) * smoothstep(0.95, 0.18, yFrac) * smoothstep(0.12, 0.22, yFrac) * step(0.32, dropRnd);
  let streakMask = clamp(bead * 0.95 + trail * 0.62, 0.0, 1.0);
  let nSlopeX = clamp(-dx * 3.0, -1.0, 1.0) * (bead * 0.32 + trail * 0.12);
  let nSlopeY = (0.18 - yFrac) * 2.6 * bead * 0.28;
  return vec3<f32>(streakMask, nSlopeX, nSlopeY);
}

fn gltfWeatherFbm(p: vec2<f32>) -> f32 {
  var v = 0.0;
  var a = 0.5;
  var q = p;
  let rot = mat2x2<f32>(0.80, 0.60, -0.60, 0.80);
  for (var i = 0; i < 3; i = i + 1) {
    v = v + a * apeironValueNoise2(q);
    q = rot * q * 2.03 + vec2<f32>(11.3, 7.9);
    a = a * 0.48;
  }
  return v / 0.875;
}

fn oceanNoiseGrad(p: vec2<f32>) -> vec2<f32> {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let du = 6.0 * f * (1.0 - f);
  let a = apeironHash21(i);
  let b = apeironHash21(i + vec2<f32>(1.0, 0.0));
  let c = apeironHash21(i + vec2<f32>(0.0, 1.0));
  let d = apeironHash21(i + vec2<f32>(1.0, 1.0));
  return vec2<f32>(
    du.x * ((b - a) + (a - b - c + d) * u.y),
    du.y * ((c - a) + (a - b - c + d) * u.x)
  );
}

fn macroHash31(p: vec3<f32>) -> f32 {
  var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
  q = q + dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}



fn macroNoise3(p: vec3<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = macroHash31(i + vec3<f32>(0.0, 0.0, 0.0));
  let n100 = macroHash31(i + vec3<f32>(1.0, 0.0, 0.0));
  let n010 = macroHash31(i + vec3<f32>(0.0, 1.0, 0.0));
  let n110 = macroHash31(i + vec3<f32>(1.0, 1.0, 0.0));
  let n001 = macroHash31(i + vec3<f32>(0.0, 0.0, 1.0));
  let n101 = macroHash31(i + vec3<f32>(1.0, 0.0, 1.0));
  let n011 = macroHash31(i + vec3<f32>(0.0, 1.0, 1.0));
  let n111 = macroHash31(i + vec3<f32>(1.0, 1.0, 1.0));
  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

fn decodeInstanceTint(packed: u32) -> vec3<f32> {
  if ((packed & 0x01000000u) == 0u) {
    return vec3<f32>(1.0);
  }
  return vec3<f32>(
    f32(packed & 255u),
    f32((packed >> 8u) & 255u),
    f32((packed >> 16u) & 255u)
  ) * (1.0 / 255.0);
}

fn evalMipAlphaCutoff(duv1: vec2<f32>, duv2: vec2<f32>, texSize: vec2<f32>, baseCut: f32) -> f32 {
  let dx = duv1 * texSize;
  let dy = duv2 * texSize;
  let rho2 = max(dot(dx, dx), dot(dy, dy));
  let mip = max(0.0, 0.5 * log2(max(rho2, 1e-6)));
  return baseCut / (1.0 + min(mip, 4.0) * 0.44);
}

fn evalOceanSurfaceNormal(xz: vec2<f32>, time: f32, camDist: f32) -> vec3<f32> {
  var grad = vec2<f32>(0.0);
  var dirs = array<vec2<f32>, 6>(
    vec2<f32>( 0.86,  0.51),
    vec2<f32>( 0.95, -0.31),
    vec2<f32>( 0.62, -0.78),
    vec2<f32>(-0.42,  0.91),
    vec2<f32>( 0.78,  0.62),
    vec2<f32>(-0.84, -0.54)
  );
  var freqs = array<f32, 6>(0.52, 0.96, 1.72, 3.05, 5.40, 9.10);
  var amps  = array<f32, 6>(0.105, 0.092, 0.082, 0.072, 0.058, 0.044);
  var spds  = array<f32, 6>(1.25, 1.68, 2.25, 2.95, 3.75, 4.65);

  let midFade = 1.0 / (1.0 + camDist * 0.006);
  let fineFade = 1.0 / (1.0 + camDist * 0.018);
  let ultraFade = 1.0 / (1.0 + camDist * 0.040);
  for (var i = 0; i < 6; i = i + 1) {
    let dir = dirs[i];
    let k = freqs[i];
    let ph = dot(xz, dir) * k + time * spds[i] + f32(i) * 1.7;
    let w = select(midFade, fineFade, i >= 3);
    let s = sin(ph);
    let c = cos(ph);
    let slope = (c + 0.36 * cos(2.0 * ph) - 0.16 * s * c) * amps[i] * w;
    grad = grad + dir * slope;
  }
  let cap1 = oceanNoiseGrad(xz * 1.15 + vec2<f32>(time * 0.48, -time * 0.32));
  let cap2 = oceanNoiseGrad(xz * 3.10 + vec2<f32>(-time * 0.78, time * 0.62));
  let cap3 = oceanNoiseGrad(xz * 7.60 + vec2<f32>(time * 1.25, time * 0.96));
  grad = grad + (cap1 * 0.155 * midFade + cap2 * 0.132 * fineFade + cap3 * 0.092 * ultraFade);
  return normalize(vec3<f32>(-grad.x, 1.0, -grad.y));
}

fn skyEvalGltf(dir: vec3<f32>, sunDir: vec3<f32>, sunColor: vec3<f32>, rainAmt: f32) -> vec3<f32> {
  let d = apeironSafeNorm(dir, vec3<f32>(0.0, 1.0, 0.0));
  let s = apeironSafeNorm(sunDir, vec3<f32>(0.0, 1.0, 0.0));
  let elev = clamp(s.y, -0.18, 1.0);
  let y = clamp(d.y, 0.0, 1.0);
  let sunsetT = smoothstep(0.40, 0.01, elev);
  let nightT = smoothstep(0.04, -0.028, elev);
  let clearT = clamp(1.0 - smoothstep(0.05, 0.55, rainAmt), 0.0, 1.0) * smoothstep(0.04, 0.26, elev);

  var uZen = mix(vec3<f32>(0.042, 0.115, 0.260), vec3<f32>(0.030, 0.062, 0.145), sunsetT);
  uZen = mix(uZen, vec3<f32>(0.024, 0.042, 0.072), rainAmt * 0.55);
  uZen = mix(uZen, vec3<f32>(0.005, 0.010, 0.024), nightT);

  let ts = clamp(dot(normalize(d.xz + vec2<f32>(1e-5, 0.0)), normalize(s.xz + vec2<f32>(1e-5, 0.0))) * 0.5 + 0.5, 0.0, 1.0);
  let dayHor = mix(vec3<f32>(0.16, 0.24, 0.34), vec3<f32>(0.36, 0.48, 0.60), ts);
  let goldenHor = mix(vec3<f32>(0.13, 0.18, 0.25), vec3<f32>(1.05, 0.62, 0.30), pow(ts, 1.8));
  var hc = mix(dayHor, goldenHor, sunsetT * (1.0 - clearT * 0.65));
  hc = mix(hc, hc * vec3<f32>(0.88, 0.91, 0.95), rainAmt * 0.25);
  hc = mix(hc, vec3<f32>(0.014, 0.026, 0.048), nightT);

  var sky = mix(uZen, hc, pow(1.0 - y, 3.1));
  let cosTheta = max(dot(d, s), 0.0);
  let mie = pow(cosTheta, 6.0) * mix(0.24, 0.72, sunsetT) * (1.0 - nightT * 0.95);
  sky = sky + sunColor * mie * mix(1.0, 0.42, y);

  if (d.y < 0.0) {
    sky = mix(hc * 0.35, vec3<f32>(0.008, 0.016, 0.028), clamp(-d.y * 4.5, 0.0, 1.0));
  }
  return min(sky, vec3<f32>(6.0));
}


`;

export const GLTF_CULL_WGSL = /* wgsl */`
${GLTF_COMMON}

struct IndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

struct PlanarCullParams {
  planeY: f32,
  strength: f32,
  maxRough: f32,
  enabled: f32,
};

struct HizCullUniforms {
  prevViewProj: mat4x4<f32>,
  params: vec4<f32>, // x: enabled, y: hizW, z: hizH, w: maxMip
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> objects: array<ObjectTransform>;
@group(1) @binding(1) var<storage, read> cullMeta: array<vec4<u32>>;
@group(1) @binding(2) var<storage, read_write> mainVisibleIndices: array<u32>;
@group(1) @binding(3) var<storage, read_write> mainIndirects: array<IndirectArgs>;
@group(1) @binding(4) var<storage, read_write> planarVisibleIndices: array<u32>;
@group(1) @binding(5) var<storage, read_write> planarIndirects: array<IndirectArgs>;
@group(1) @binding(6) var<uniform> planar: PlanarCullParams;
@group(2) @binding(0) var hizTex: texture_2d<f32>;
@group(2) @binding(1) var<uniform> hizU: HizCullUniforms;

fn isSphereOccludedHiZ(center: vec3<f32>, radius: f32) -> bool {
  if (hizU.params.x < 0.5) { return false; }
  let camPos = frame.cameraPosTime.xyz;
  let dist = length(center - camPos);
  let r = radius * 1.06 + 0.16;
  if (dist <= r + 1.2) { return false; }

  var minUV = vec2<f32>(2.0, 2.0);
  var maxUV = vec2<f32>(-1.0, -1.0);
  var maxZ = 0.0;
  for (var corner = 0u; corner < 8u; corner = corner + 1u) {
    let sx = select(-r, r, (corner & 1u) != 0u);
    let sy = select(-r, r, (corner & 2u) != 0u);
    let sz = select(-r, r, (corner & 4u) != 0u);
    let clip = hizU.prevViewProj * vec4<f32>(center + vec3<f32>(sx, sy, sz), 1.0);
    if (clip.w <= 0.12) { return false; }
    let ndc = clip.xyz / clip.w;
    let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    minUV = min(minUV, uv);
    maxUV = max(maxUV, uv);
    maxZ = max(maxZ, ndc.z);
  }
  if (maxUV.x <= 0.0 || minUV.x >= 1.0 || maxUV.y <= 0.0 || minUV.y >= 1.0 || maxZ >= 1.0) {
    return false;
  }
  minUV = clamp(minUV, vec2<f32>(0.0), vec2<f32>(0.9999));
  maxUV = clamp(maxUV, vec2<f32>(0.0), vec2<f32>(0.9999));
  let spanPx = max((maxUV.x - minUV.x) * hizU.params.y, (maxUV.y - minUV.y) * hizU.params.z);
  let mip = clamp(i32(ceil(log2(max(spanPx, 1.0)))), 0, i32(hizU.params.w));
  let mipDims = vec2<i32>(textureDimensions(hizTex, mip));
  let maxPx = max(mipDims - vec2<i32>(1), vec2<i32>(0));
  let fDims = vec2<f32>(mipDims);
  let p0 = clamp(vec2<i32>(floor(minUV * fDims)), vec2<i32>(0), maxPx);
  let p1 = clamp(vec2<i32>(floor(maxUV * fDims)), vec2<i32>(0), maxPx);
  let z0 = textureLoad(hizTex, p0, mip).r;
  let z1 = textureLoad(hizTex, vec2<i32>(p1.x, p0.y), mip).r;
  let z2 = textureLoad(hizTex, vec2<i32>(p0.x, p1.y), mip).r;
  let z3 = textureLoad(hizTex, p1, mip).r;
  let tileMinZ = min(min(z0, z1), min(z2, z3));
  return (maxZ + 0.0008) < tileMinZ;
}

fn isSphereInFrustum(center: vec3<f32>, radius: f32) -> bool {
  for (var i = 0u; i < 6u; i = i + 1u) {
    let p = frame.frustum[i];
    if (dot(p.xyz, center) + p.w < -radius) {
      return false;
    }
  }
  return true;
}

@compute @workgroup_size(64)
fn cs_gltf_cull(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&cullMeta)) {
    return;
  }

  let cullRec = cullMeta[idx];
  let objIdx = cullRec.x;
  let batchId = cullRec.y;
  let visOff = cullRec.z;
  let bs = objects[objIdx].boundingSphere;
  if (bs.w <= 0.0) {
    return;
  }
  let cullOn = frame.cullParams.y == 1u;

  if (!cullOn || isSphereInFrustum(bs.xyz, bs.w)) {
    let isStaticRig = objects[objIdx].skinInfo.y == 0u;
    if (!cullOn || !isStaticRig || !isSphereOccludedHiZ(bs.xyz, bs.w)) {
      let slot = atomicAdd(&mainIndirects[batchId].instanceCount, 1u);
      mainVisibleIndices[visOff + slot] = objIdx;
    }
  }

  if (planar.enabled > 0.5 && bs.w > 0.24 && (bs.y + bs.w > planar.planeY + 0.02)) {
    let mirCenter = vec3<f32>(bs.x, 2.0 * planar.planeY - bs.y, bs.z);
    if (!cullOn || isSphereInFrustum(mirCenter, bs.w)) {
      let pSlot = atomicAdd(&planarIndirects[batchId].instanceCount, 1u);
      planarVisibleIndices[visOff + pSlot] = objIdx;
    }
  }
}
`;

export const GLTF_SHADOW_CULL_WGSL = /* wgsl */`
${GLTF_COMMON}

struct IndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

struct ShadowCullUniforms {
  planes: array<vec4<f32>, 6>,
  params: vec4<f32>, // x: minRadius (m), yzw: reserved
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> objects: array<ObjectTransform>;
@group(1) @binding(1) var<storage, read> cullRecords: array<vec4<u32>>;
@group(1) @binding(2) var<storage, read_write> shadowVisibleIndices: array<u32>;
@group(1) @binding(3) var<storage, read_write> shadowIndirects: array<IndirectArgs>;
@group(1) @binding(4) var<uniform> shadowCull: ShadowCullUniforms;

@compute @workgroup_size(64)
fn cs_gltf_shadow_cull(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&cullRecords)) {
    return;
  }

  let rec = cullRecords[idx];
  if (rec.w == 0u) {
    return;
  }
  let objIdx = rec.x;
  let batchId = rec.y;
  let visOff = rec.z;
  let bs = objects[objIdx].boundingSphere;
  if (bs.w <= 0.0) {
    return;
  }

  if (frame.cullParams.y == 1u) {
    if (bs.w < shadowCull.params.x) {
      return;
    }
    for (var i = 0u; i < 6u; i = i + 1u) {
      let pl = shadowCull.planes[i];
      if (dot(pl.xyz, bs.xyz) + pl.w < -bs.w) {
        return;
      }
    }
  }

  let slot = atomicAdd(&shadowIndirects[batchId].instanceCount, 1u);
  shadowVisibleIndices[visOff + slot] = objIdx;
}
`;

export const GLTF_SHADOW_WGSL = /* wgsl */`
${GLTF_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> objects: array<ObjectTransform>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
@group(1) @binding(2) var<storage, read> jointMatrices: array<mat4x4<f32>>;
@group(1) @binding(3) var<storage, read> skinVerts: array<SkinVertex>;

@group(2) @binding(0) var<uniform> mat: MaterialUniforms;
@group(2) @binding(1) var baseColorTex: texture_2d<f32>;
@group(2) @binding(6) var texSampler: sampler;

@group(3) @binding(0) var<uniform> drawCtrl: DrawControl;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) tangent: vec4<f32>,
  @location(3) uv: vec2<f32>,
  @location(4) color: vec4<f32>,
};

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) vertAlpha: f32,
};

@vertex
fn vs_gltf_shadow(vert: VSIn, @builtin(vertex_index) vertIdx: u32, @builtin(instance_index) instIdx: u32) -> VSOut {
  let obj = objects[visibleIndices[drawCtrl.visibleOffset + instIdx]];
  var wp: vec3<f32>;
  if (obj.skinInfo.y > 0u) {
    let sv = skinVerts[vertIdx];
    let jBase = obj.skinInfo.x;
    let jMax = obj.skinInfo.y - 1u;
    let skinM = sv.weights.x * jointMatrices[jBase + min(sv.joints.x, jMax)]
              + sv.weights.y * jointMatrices[jBase + min(sv.joints.y, jMax)]
              + sv.weights.z * jointMatrices[jBase + min(sv.joints.z, jMax)]
              + sv.weights.w * jointMatrices[jBase + min(sv.joints.w, jMax)];
    wp = (skinM * vec4<f32>(vert.pos, 1.0)).xyz;
  } else {
    wp = (obj.model * vec4<f32>(vert.pos, 1.0)).xyz;
  }
  var out: VSOut;
  out.clipPos = frame.cascadeVP[drawCtrl.cascadeIdx] * vec4<f32>(wp, 1.0);
  out.uv = vert.uv * mat.uvTransform.zw + mat.uvTransform.xy;
  out.vertAlpha = vert.color.a;
  return out;
}

@fragment
fn fs_gltf_shadow_mask(frag: VSOut) {
  let duv1 = dpdx(frag.uv);
  let duv2 = dpdy(frag.uv);
  let alpha = textureSampleGrad(baseColorTex, texSampler, frag.uv, duv1, duv2).a * mat.baseColorFactor.a * frag.vertAlpha;
  let effCut = evalMipAlphaCutoff(duv1, duv2, vec2<f32>(textureDimensions(baseColorTex)), mat.alphaParams.x);
  if (alpha < effCut) {
    discard;
  }
}
`;

export const GLTF_PREPASS_WGSL = /* wgsl */`
${GLTF_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> objects: array<ObjectTransform>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
@group(1) @binding(2) var<storage, read> jointMatrices: array<mat4x4<f32>>;
@group(1) @binding(3) var<storage, read> skinVerts: array<SkinVertex>;

@group(2) @binding(0) var<uniform> mat: MaterialUniforms;
@group(2) @binding(1) var baseColorTex: texture_2d<f32>;
@group(2) @binding(6) var texSampler: sampler;

@group(3) @binding(0) var<uniform> drawCtrl: DrawControl;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) tangent: vec4<f32>,
  @location(3) uv: vec2<f32>,
  @location(4) color: vec4<f32>,
};

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) viewNormal: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) vertAlpha: f32,
};

@vertex
fn vs_gltf_prepass(vert: VSIn, @builtin(vertex_index) vertIdx: u32, @builtin(instance_index) instIdx: u32) -> VSOut {
  let obj = objects[visibleIndices[drawCtrl.visibleOffset + instIdx]];
  var wp: vec3<f32>;
  var wn: vec3<f32>;
  if (obj.skinInfo.y > 0u) {
    let sv = skinVerts[vertIdx];
    let jBase = obj.skinInfo.x;
    let jMax = obj.skinInfo.y - 1u;
    let skinM = sv.weights.x * jointMatrices[jBase + min(sv.joints.x, jMax)]
              + sv.weights.y * jointMatrices[jBase + min(sv.joints.y, jMax)]
              + sv.weights.z * jointMatrices[jBase + min(sv.joints.z, jMax)]
              + sv.weights.w * jointMatrices[jBase + min(sv.joints.w, jMax)];
    wp = (skinM * vec4<f32>(vert.pos, 1.0)).xyz;
    wn = apeironSafeNorm(computeCofactor3x3(skinM) * vert.normal, vec3<f32>(0.0, 1.0, 0.0));
  } else {
    wp = (obj.model * vec4<f32>(vert.pos, 1.0)).xyz;
    wn = apeironSafeNorm((obj.normalMat * vec4<f32>(vert.normal, 0.0)).xyz, vec3<f32>(0.0, 1.0, 0.0));
  }
  let vn = apeironSafeNorm((frame.viewMat * vec4<f32>(wn, 0.0)).xyz, vec3<f32>(0.0, 0.0, 1.0));

  var out: VSOut;
  out.clipPos = frame.viewProj * vec4<f32>(wp, 1.0);
  out.viewNormal = vn;
  out.uv = vert.uv * mat.uvTransform.zw + mat.uvTransform.xy;
  out.vertAlpha = vert.color.a;
  return out;
}

@fragment
fn fs_gltf_prepass_opaque(frag: VSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  var n = apeironSafeNorm(frag.viewNormal, vec3<f32>(0.0, 0.0, 1.0));
  if (!isFront) { n = -n; }
  return vec4<f32>(n, clamp(mat.pbrParams.y, 0.04, 1.0));
}

@fragment
fn fs_gltf_prepass_mask(frag: VSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let duv1 = dpdx(frag.uv);
  let duv2 = dpdy(frag.uv);
  let sampleA = textureSampleGrad(baseColorTex, texSampler, frag.uv, duv1, duv2).a;
  let alpha = sampleA * mat.baseColorFactor.a * frag.vertAlpha;
  let effCut = evalMipAlphaCutoff(duv1, duv2, vec2<f32>(textureDimensions(baseColorTex)), mat.alphaParams.x);
  if (alpha < effCut) {
    discard;
  }
  var n = apeironSafeNorm(frag.viewNormal, vec3<f32>(0.0, 0.0, 1.0));
  if (!isFront) { n = -n; }
  return vec4<f32>(n, clamp(mat.pbrParams.y, 0.04, 1.0));
}
`;

export const GLTF_PBR_WGSL = /* wgsl */`
${GLTF_COMMON}

// 通用 WebGPU 管线特化常量（@id(0..7) override：驱动编译期自动死代码消除，大幅降低 VGPR 寄存器压力与提升 SM 占用率）
@id(0) override SPEC_MODE: u32 = 0u;        // 0u: 运行期兜底, 1u: 纯 PBR, 2u: 纯 Unlit, 3u: 纯动态水体
@id(1) override SPEC_TRIPLANAR: bool = true;
@id(2) override SPEC_NORMAL_MAP: bool = true;
@id(3) override SPEC_DETAIL: bool = true;
@id(4) override SPEC_MACRO: bool = true;
@id(5) override SPEC_PLANAR: bool = true;
@id(6) override SPEC_PRE_GTAO: bool = false;
@id(7) override SPEC_RIPPLES: bool = true;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;

@group(1) @binding(0) var<storage, read> objects: array<ObjectTransform>;
@group(1) @binding(1) var shadowMap: texture_depth_2d_array;
@group(1) @binding(2) var shadowSampler: sampler_comparison;
@group(1) @binding(3) var gtaoTex: texture_2d<f32>;
@group(1) @binding(4) var linearClampSampler: sampler;
@group(1) @binding(5) var<storage, read> visibleIndices: array<u32>;
@group(1) @binding(6) var<storage, read> jointMatrices: array<mat4x4<f32>>;
@group(1) @binding(7) var<storage, read> skinVerts: array<SkinVertex>;
@group(1) @binding(8) var<uniform> envZones: EnvZonesUniforms;
@group(1) @binding(9) var envPmremTex: texture_2d_array<f32>;
@group(1) @binding(10) var planarReflTex: texture_2d<f32>;
@group(1) @binding(11) var<uniform> planar: PlanarParams;

@group(2) @binding(0) var<uniform> mat: MaterialUniforms;
@group(2) @binding(1) var baseColorTex: texture_2d<f32>;
@group(2) @binding(2) var normalTex: texture_2d<f32>;
@group(2) @binding(3) var mrTex: texture_2d<f32>;
@group(2) @binding(4) var occTex: texture_2d<f32>;
@group(2) @binding(5) var emissiveTex: texture_2d<f32>;
@group(2) @binding(6) var texSampler: sampler;
@group(2) @binding(7) var detailTex: texture_2d<f32>;
@group(2) @binding(8) var detailNormalTex: texture_2d<f32>;
@group(2) @binding(9) var detailSampler: sampler;

fn gltfSafeNormH(v: hv3, fallback: hv3) -> hv3 {
  let l2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(l2, hf(0.0002))), l2 > hf(0.0002));
}

fn sampleEnvPMREMH(dir: hv3, mip: f32, indoorMix: hf) -> hv3 {
  let uv = apeironOctEncode(normalize(vec3<f32>(dir)));
  let lod = clamp(mip, 0.0, 5.0);
  if (indoorMix >= hf(0.998)) {
    return hv3(textureSampleLevel(envPmremTex, linearClampSampler, uv, 1, lod).rgb);
  }
  let outCol = hv3(textureSampleLevel(envPmremTex, linearClampSampler, uv, 0, lod).rgb);
  if (indoorMix <= hf(0.002)) {
    return outCol;
  }
  let inCol = hv3(textureSampleLevel(envPmremTex, linearClampSampler, uv, 1, lod).rgb);
  return mix(outCol, inCol, clamp(indoorMix, hf(0.0), hf(1.0)));
}

@group(3) @binding(0) var<uniform> drawCtrl: DrawControl;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) tangent: vec4<f32>,
  @location(3) uv: vec2<f32>,
  @location(4) color: vec4<f32>,
};

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) worldTangent: vec4<f32>,
  @location(3) uv: vec2<f32>,
  @location(4) vertColor: vec4<f32>,
  @location(5) viewDepth: f32,
  @location(6) localPos: vec3<f32>,
  @location(7) localNormal: vec3<f32>,
};

@vertex
fn vs_gltf_pbr(vert: VSIn, @builtin(vertex_index) vertIdx: u32, @builtin(instance_index) instIdx: u32) -> VSOut {
  let obj = objects[visibleIndices[drawCtrl.visibleOffset + instIdx]];
  if (obj.boundingSphere.w <= 0.0) {
    var hiddenOut: VSOut;
    hiddenOut.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    return hiddenOut;
  }
  var wp: vec3<f32>;
  var wn: vec3<f32>;
  var wtRaw: vec3<f32>;
  if (obj.skinInfo.y > 0u) {
    let sv = skinVerts[vertIdx];
    let jBase = obj.skinInfo.x;
    let jMax = obj.skinInfo.y - 1u;
    let skinM = sv.weights.x * jointMatrices[jBase + min(sv.joints.x, jMax)]
              + sv.weights.y * jointMatrices[jBase + min(sv.joints.y, jMax)]
              + sv.weights.z * jointMatrices[jBase + min(sv.joints.z, jMax)]
              + sv.weights.w * jointMatrices[jBase + min(sv.joints.w, jMax)];
    wp = (skinM * vec4<f32>(vert.pos, 1.0)).xyz;
    wn = apeironSafeNorm(computeCofactor3x3(skinM) * vert.normal, vec3<f32>(0.0, 1.0, 0.0));
    wtRaw = (skinM * vec4<f32>(vert.tangent.xyz, 0.0)).xyz;
  } else {
    wp = (obj.model * vec4<f32>(vert.pos, 1.0)).xyz;
    wn = apeironSafeNorm((obj.normalMat * vec4<f32>(vert.normal, 0.0)).xyz, vec3<f32>(0.0, 1.0, 0.0));
    wtRaw = (obj.model * vec4<f32>(vert.tangent.xyz, 0.0)).xyz;
  }
  let tLen = length(wtRaw);
  let wt = select(vec3<f32>(0.0), wtRaw / max(tLen, 1e-6), tLen > 1e-5);
  let vp = frame.viewMat * vec4<f32>(wp, 1.0);

  var out: VSOut;
  out.clipPos = frame.viewProj * vec4<f32>(wp, 1.0);
  out.worldPos = wp;
  out.worldNormal = wn;
  out.worldTangent = vec4<f32>(wt, vert.tangent.w);
  out.uv = vert.uv * mat.uvTransform.zw + mat.uvTransform.xy;
  var vCol = vec4<f32>(vert.color.rgb * decodeInstanceTint(obj.skinInfo.z), vert.color.a);
  if (mat.extraParams.w > 0.5 && vert.tangent.x > 0.0) {
    let bph = fract(frame.cameraPosTime.w / max(vert.tangent.x, 0.001) + vert.tangent.y);
    let duty = vert.tangent.z;
    let bk = smoothstep(0.0, 0.06, bph) * (1.0 - smoothstep(duty, duty + 0.12, bph));
    vCol = vec4<f32>(vCol.rgb * (0.02 + 0.98 * bk), vCol.a);
  }
  out.vertColor = vCol;
  out.viewDepth = -vp.z;
  out.localPos = vert.pos;
  out.localNormal = vert.normal;
  return out;
}

fn perturbNormalCotangent(N: vec3<f32>, dp1: vec3<f32>, dp2: vec3<f32>, duv1: vec2<f32>, duv2: vec2<f32>, mapN: vec3<f32>) -> vec3<f32> {
  let dpScale = max(length(dp1), length(dp2));
  let duvScale = max(length(duv1), length(duv2));
  if (dpScale < 1e-9 || duvScale < 1e-9) {
    return N;
  }
  let p1 = dp1 / dpScale;
  let p2 = dp2 / dpScale;
  let u1 = duv1 / duvScale;
  let u2 = duv2 / duvScale;
  let dp2perp = cross(p2, N);
  let dp1perp = cross(N, p1);
  let T = dp2perp * u1.x + dp1perp * u2.x;
  let B = dp2perp * u1.y + dp1perp * u2.y;
  let maxLen = max(dot(T, T), dot(B, B));
  if (maxLen < 1e-8) {
    return N;
  }
  let invMax = inverseSqrt(maxLen);
  let tbn = mat3x3<f32>(T * invMax, B * invMax, N);
  return normalize(tbn * mapN);
}

fn distributionGGX(NdotH: f32, rough: f32) -> f32 {
  let a = rough * rough;
  let a2 = a * a;
  let denom = (NdotH * NdotH * (a2 - 1.0) + 1.0);
  return a2 / max(PI * denom * denom, 1e-5);
}

fn geometrySchlickGGX(NdotX: f32, rough: f32) -> f32 {
  let r = rough + 1.0;
  let k = (r * r) * 0.125;
  return NdotX / max(NdotX * (1.0 - k) + k, 1e-5);
}

fn evalDirectPBRH(N: hv3, V: hv3, L: hv3, albedo: hv3, rough: hf, metal: hf, F0: hv3) -> hv3 {
  let NdotL = clamp(dot(N, L), hf(0.0), hf(1.0));
  if (NdotL <= hf(0.0)) { return hv3(0.0); }
  let NdotV = clamp(dot(N, V), hf(0.002), hf(1.0));
  let H = gltfSafeNormH(V + L, N);
  let NdotH = clamp(dot(N, H), hf(0.0), hf(1.0));
  let HdotV = clamp(dot(H, V), hf(0.0), hf(1.0));

  // GGX a^4 与微表面分母保持 f32 防粗糙度 0.045 下溢与掠射角 f16 溢出
  let r32 = f32(rough);
  let D32 = distributionGGX(f32(NdotH), r32);
  let G32 = geometrySchlickGGX(f32(NdotV), r32) * geometrySchlickGGX(f32(NdotL), r32);
  let specScale = hf(min((D32 * G32) / max(4.0 * f32(NdotV) * f32(NdotL), 0.001), 64.0));
  let omH = clamp(hf(1.0) - HdotV, hf(0.0), hf(1.0));
  let omH2 = omH * omH;
  let F = F0 + (hv3(1.0) - F0) * (omH2 * omH2 * omH);

  let spec = F * specScale;
  let kD = (hv3(1.0) - F) * (hf(1.0) - metal);
  return clamp((kD * albedo * hf(0.31831) + spec) * NdotL, hv3(0.0), hv3(48.0));
}

const GLTF_POISSON_12 = array<vec2<f32>, 12>(
  vec2<f32>(-0.326, -0.406), vec2<f32>(-0.840, -0.074),
  vec2<f32>(-0.696,  0.457), vec2<f32>(-0.203,  0.621),
  vec2<f32>( 0.962, -0.195), vec2<f32>( 0.473, -0.480),
  vec2<f32>( 0.519,  0.767), vec2<f32>( 0.185, -0.893),
  vec2<f32>( 0.507,  0.064), vec2<f32>( 0.896,  0.412),
  vec2<f32>(-0.322, -0.933), vec2<f32>(-0.792, -0.598)
);

fn sampleCascadePCF(worldPos: vec3<f32>, geomN: vec3<f32>, cascadeIdx: i32, pixelPos: vec2<f32>) -> f32 {
  let sunDir = normalize(frame.sunDirInt.xyz);
  let NdotL = max(dot(geomN, sunDir), 0.0);
  let biasScale = max(frame.cascadeSplits.x * 0.0011, 0.0085);
  let normalOffset = (biasScale + f32(cascadeIdx) * biasScale * 1.85) * (1.0 - NdotL * 0.72);
  let biasedPos = worldPos + geomN * normalOffset;

  let lp = frame.cascadeVP[cascadeIdx] * vec4<f32>(biasedPos, 1.0);
  let ndc = lp.xyz / lp.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let depth = ndc.z - (0.00032 + f32(cascadeIdx) * 0.00038);

  if (uv.x < 0.002 || uv.x > 0.998 || uv.y < 0.002 || uv.y > 0.998 || depth <= 0.0 || depth >= 1.0) {
    return 1.0;
  }

  let texelSize = (1.15 + f32(cascadeIdx) * 0.55) / frame.shadowParams.x;
  let rotAngle = fract(52.9829189 * fract(dot(pixelPos, vec2<f32>(0.06711056, 0.00583715)))) * 6.283185;
  let ca = cos(rotAngle);
  let sa = sin(rotAngle);
  let taps = clamp(i32(frame.shadowParams.y), 4, 12);

  var poisson = GLTF_POISSON_12;
  var lit = 0.0;
  for (var i = 0; i < 12; i = i + 1) {
    if (i >= taps) { break; }
    let p = poisson[i];
    let rp = vec2<f32>(p.x * ca - p.y * sa, p.x * sa + p.y * ca) * texelSize;
    lit = lit + textureSampleCompareLevel(shadowMap, shadowSampler, uv + rp, cascadeIdx, depth);
  }
  return lit / f32(taps);
}

fn evalCSMShadow(worldPos: vec3<f32>, geomN: vec3<f32>, viewDepth: f32, pixelPos: vec2<f32>) -> f32 {
  let maxCasc = i32(frame.cascadeSplits.w);
  let s0 = frame.cascadeSplits.x;
  let s1 = frame.cascadeSplits.y;
  let s2 = frame.cascadeSplits.z;

  var cIdx = 0;
  if (viewDepth > s0 && maxCasc > 1) { cIdx = 1; }
  if (viewDepth > s1 && maxCasc > 2) { cIdx = 2; }
  if (viewDepth > s2) { return 1.0; }

  let sh = sampleCascadePCF(worldPos, geomN, cIdx, pixelPos);
  if (cIdx == 0 && maxCasc > 1 && viewDepth > s0 * 0.90) {
    let blend = smoothstep(s0 * 0.90, s0, viewDepth);
    return mix(sh, sampleCascadePCF(worldPos, geomN, 1, pixelPos), blend);
  }
  if (cIdx == 1 && maxCasc > 2 && viewDepth > s1 * 0.90) {
    let blend = smoothstep(s1 * 0.90, s1, viewDepth);
    return mix(sh, sampleCascadePCF(worldPos, geomN, 2, pixelPos), blend);
  }
  if (cIdx == maxCasc - 1) {
    let farLimit = select(s1, s2, maxCasc > 2);
    return mix(sh, 1.0, smoothstep(farLimit * 0.88, farLimit, viewDepth));
  }
  return sh;
}

struct ShadeResult {
  color: vec3<f32>,
  alpha: f32,
  worldN: vec3<f32>,
  rough: f32,
};

fn shadeOceanWater(frag: VSOut, baseLin: vec3<f32>) -> ShadeResult {
  let Vw = normalize(frame.cameraPosTime.xyz - frag.worldPos);
  let Lw = normalize(frame.sunDirInt.xyz);
  let camDistW = length(frame.cameraPosTime.xyz - frag.worldPos);
  let Nw = evalOceanSurfaceNormal(frag.worldPos.xz, frame.cameraPosTime.w, camDistW);
  let NdotVw = max(dot(Nw, Vw), 0.004);
  let Rw = reflect(-Vw, Nw);
  let reflDirW = normalize(vec3<f32>(Rw.x, max(Rw.y, 0.015), Rw.z));
  let fresW = clamp(0.02 + 0.98 * pow(1.0 - NdotVw, 4.8), 0.02, 0.98);
  let sunColW = frame.sunColorFog.rgb;
  let sunIntW = frame.sunDirInt.w;
  let sunVisW = smoothstep(-0.02, 0.08, Lw.y);
  let skyReflW = skyEvalGltf(reflDirW, Lw, sunColW, frame.weatherParams.x) * 0.86;
  let sunFactorW = clamp(Lw.y * 2.2 + 0.25, 0.08, 1.0) * (sunIntW * 0.22);
  let deepWater = (baseLin * 0.32 + vec3<f32>(0.006, 0.020, 0.036)) * (0.45 + 0.65 * sunFactorW);
  let crestH = clamp(1.0 - Nw.y, 0.0, 1.0);
  let sssBack = pow(max(dot(Vw, -Lw), 0.0), 3.4) * (0.28 + 2.2 * crestH) * sunVisW;
  let waterBody = deepWater * (0.65 + 0.35 * max(dot(Nw, Lw), 0.0)) + vec3<f32>(0.018, 0.11, 0.11) * sssBack * sunColW;
  let Hw = normalize(Vw + Lw);
  let NdotHw = max(dot(Nw, Hw), 0.0);
  let NdotLw = max(dot(Nw, Lw), 0.0);
  let sunGlint = (pow(NdotHw, 48.0) * 0.38 + pow(NdotHw, 165.0) * 1.45 + pow(NdotHw, 820.0) * 8.5) * sunColW * sunIntW * 0.45 * sunVisW * max(NdotLw, 0.05);
  var wCol = mix(waterBody, skyReflW, fresW) + min(sunGlint, vec3<f32>(16.0));
  let lCountW = min(frame.cullParams.z, 8u);
  for (var li = 0u; li < lCountW; li = li + 1u) {
    let pl = frame.lights[li];
    let toL = pl.posRadius.xyz - frag.worldPos;
    let d = length(toL);
    if (d < pl.posRadius.w * 1.6) {
      let invD = 1.0 / max(d, 0.25);
      let att = pow(clamp(1.0 - d / (pl.posRadius.w * 1.6), 0.0, 1.0), 1.5) / (1.0 + d * d * 0.05);
      let hL = normalize(Vw + toL * invD);
      let spL = pow(max(dot(Nw, hL), 0.0), 160.0) * 0.65;
      wCol = wCol + pl.colorInt.rgb * min(pl.colorInt.w, 64.0) * spL * att;
    }
  }
  let horFadeW = 1.0 - exp(-max(camDistW - 95.0, 0.0) * 0.0042);
  let horColW = skyEvalGltf(normalize(vec3<f32>(-Vw.x, 0.018, -Vw.z)), Lw, sunColW, frame.weatherParams.x);
  wCol = mix(wCol, horColW, clamp(horFadeW, 0.0, 0.92));
  let oceanSsrRough = mix(0.20, 0.95, smoothstep(55.0, 115.0, camDistW));
  return ShadeResult(apeironSanitizeColor(wCol, 48.0), 1.0, apeironSafeNorm(Nw, vec3<f32>(0.0, 1.0, 0.0)), oceanSsrRough);
}

fn shadeGltfFragment(frag: VSOut, isFront: bool, sampleGtao: bool, isViewModel: bool) -> ShadeResult {
  // 特化快速路径 1：纯程序化水体（零 PBR 贴图/法线/三平面/做旧/涟漪/平面反射寄存器开销）
  if (SPEC_MODE == 3u) {
    return shadeOceanWater(frag, mat.baseColorFactor.rgb * frag.vertColor.rgb);
  }

  let duv1 = dpdx(frag.uv);
  let duv2 = dpdy(frag.uv);
  var geomN = apeironSafeNorm(frag.worldNormal, vec3<f32>(0.0, 1.0, 0.0));
  if (!isFront) { geomN = -geomN; }
  let emPower = (mat.emissiveFactorStrength.r + mat.emissiveFactorStrength.g + mat.emissiveFactorStrength.b) * mat.emissiveFactorStrength.w;

  // 特化快速路径 2：纯自发光 / Unlit 材质（跳过全部光照、阴影、PMREM、法线与天气计算）
  if (SPEC_MODE == 2u) {
    let uBase = textureSampleGrad(baseColorTex, texSampler, frag.uv, duv1, duv2);
    var uEm = vec3<f32>(0.0);
    if (emPower > 0.0001) {
      uEm = textureSampleGrad(emissiveTex, texSampler, frag.uv, duv1, duv2).rgb;
    }
    let uCol = pow(max(uBase.rgb, vec3<f32>(0.0)), vec3<f32>(2.2)) * mat.baseColorFactor.rgb * frag.vertColor.rgb
             + pow(max(uEm, vec3<f32>(0.0)), vec3<f32>(2.2)) * mat.emissiveFactorStrength.rgb * mat.emissiveFactorStrength.w;
    let uAlpha = uBase.a * mat.baseColorFactor.a * frag.vertColor.a;
    return ShadeResult(apeironSanitizeColor(uCol, 48.0), uAlpha, geomN, 1.0);
  }

  // 按需计算世界空间导数（仅法线贴图或微细节需要切线空间构造）
  var dp1 = vec3<f32>(0.0);
  var dp2 = vec3<f32>(0.0);
  if (SPEC_NORMAL_MAP || SPEC_DETAIL) {
    dp1 = dpdx(frag.worldPos);
    dp2 = dpdy(frag.worldPos);
  }

  var baseSample = vec4<f32>(1.0);
  var mrSample = vec4<f32>(1.0);
  var occSample = 1.0;
  var emSample = vec3<f32>(0.0);
  var N = geomN;

  if (SPEC_TRIPLANAR && mat.extraParams.x > 0.001) {
    let dlp1 = dpdx(frag.localPos);
    let dlp2 = dpdy(frag.localPos);
    let triScale = mat.extraParams.x;
    let lN = normalize(frag.localNormal + vec3<f32>(1e-5, 0.0, 0.0));
    let twRaw = pow(max(abs(lN), vec3<f32>(1e-4)), vec3<f32>(6.0));
    let tw = twRaw / max(twRaw.x + twRaw.y + twRaw.z, 1e-5);

    let uvX = frag.localPos.zy * triScale;
    let uvY = frag.localPos.xz * triScale;
    let uvZ = frag.localPos.xy * triScale;
    let dux1 = dlp1.zy * triScale; let dux2 = dlp2.zy * triScale;
    let duy1 = dlp1.xz * triScale; let duy2 = dlp2.xz * triScale;
    let duz1 = dlp1.xy * triScale; let duz2 = dlp2.xy * triScale;

    baseSample = textureSampleGrad(baseColorTex, texSampler, uvX, dux1, dux2) * tw.x
               + textureSampleGrad(baseColorTex, texSampler, uvY, duy1, duy2) * tw.y
               + textureSampleGrad(baseColorTex, texSampler, uvZ, duz1, duz2) * tw.z;
    mrSample   = textureSampleGrad(mrTex, texSampler, uvX, dux1, dux2) * tw.x
               + textureSampleGrad(mrTex, texSampler, uvY, duy1, duy2) * tw.y
               + textureSampleGrad(mrTex, texSampler, uvZ, duz1, duz2) * tw.z;
    if (mat.pbrParams.w > 0.001) {
      occSample = textureSampleGrad(occTex, texSampler, uvX, dux1, dux2).r * tw.x
                + textureSampleGrad(occTex, texSampler, uvY, duy1, duy2).r * tw.y
                + textureSampleGrad(occTex, texSampler, uvZ, duz1, duz2).r * tw.z;
    }
    if (emPower > 0.0001) {
      emSample = textureSampleGrad(emissiveTex, texSampler, uvX, dux1, dux2).rgb * tw.x
               + textureSampleGrad(emissiveTex, texSampler, uvY, duy1, duy2).rgb * tw.y
               + textureSampleGrad(emissiveTex, texSampler, uvZ, duz1, duz2).rgb * tw.z;
    }
    if (SPEC_NORMAL_MAP && mat.alphaParams.w > 0.5) {
      let ns = mat.pbrParams.z;
      let nXRaw = textureSampleGrad(normalTex, texSampler, uvX, dux1, dux2).rgb * 2.0 - 1.0;
      let nYRaw = textureSampleGrad(normalTex, texSampler, uvY, duy1, duy2).rgb * 2.0 - 1.0;
      let nZRaw = textureSampleGrad(normalTex, texSampler, uvZ, duz1, duz2).rgb * 2.0 - 1.0;
      let nWX = perturbNormalCotangent(geomN, dp1, dp2, dux1, dux2, normalize(vec3<f32>(nXRaw.xy * ns, max(nXRaw.z, 0.05))));
      let nWY = perturbNormalCotangent(geomN, dp1, dp2, duy1, duy2, normalize(vec3<f32>(nYRaw.xy * ns, max(nYRaw.z, 0.05))));
      let nWZ = perturbNormalCotangent(geomN, dp1, dp2, duz1, duz2, normalize(vec3<f32>(nZRaw.xy * ns, max(nZRaw.z, 0.05))));
      N = normalize(nWX * tw.x + nWY * tw.y + nWZ * tw.z);
    }
  } else {
    baseSample = textureSampleGrad(baseColorTex, texSampler, frag.uv, duv1, duv2);
    mrSample   = textureSampleGrad(mrTex, texSampler, frag.uv, duv1, duv2);
    if (mat.pbrParams.w > 0.001) {
      occSample = textureSampleGrad(occTex, texSampler, frag.uv, duv1, duv2).r;
    }
    if (emPower > 0.0001) {
      emSample = textureSampleGrad(emissiveTex, texSampler, frag.uv, duv1, duv2).rgb;
    }
    if (SPEC_NORMAL_MAP && mat.alphaParams.w > 0.5) {
      let normSample = textureSampleGrad(normalTex, texSampler, frag.uv, duv1, duv2).rgb * 2.0 - 1.0;
      let scaledMapN = normalize(vec3<f32>(normSample.xy * mat.pbrParams.z, max(normSample.z, 0.05)));
      if (abs(frag.worldTangent.w) > 0.5 && length(frag.worldTangent.xyz) > 0.5) {
        let T = normalize(frag.worldTangent.xyz - geomN * dot(geomN, frag.worldTangent.xyz));
        let B = cross(geomN, T) * frag.worldTangent.w;
        N = normalize(mat3x3<f32>(T, B, geomN) * scaledMapN);
      } else {
        N = perturbNormalCotangent(geomN, dp1, dp2, duv1, duv2, scaledMapN);
      }
    }
  }

  var baseLin = pow(max(baseSample.rgb, vec3<f32>(0.0)), vec3<f32>(2.2)) * mat.baseColorFactor.rgb * frag.vertColor.rgb;
  let alpha = baseSample.a * mat.baseColorFactor.a * frag.vertColor.a;

  let emissive = pow(max(emSample, vec3<f32>(0.0)), vec3<f32>(2.2))
               * mat.emissiveFactorStrength.rgb
               * mat.emissiveFactorStrength.w;

  if (SPEC_MODE == 0u) {
    if (mat.alphaParams.z > 1.5) {
      return shadeOceanWater(frag, baseLin);
    }
    if (mat.alphaParams.z > 0.5) {
      return ShadeResult(apeironSanitizeColor(baseLin + emissive, 48.0), alpha, apeironSafeNorm(N, geomN), 1.0);
    }
  }

  var rough = clamp(mrSample.g * mat.pbrParams.y, 0.045, 0.98);
  var metal = clamp(mrSample.b * mat.pbrParams.x, 0.0, 1.0);
  let matAO = mix(1.0, occSample, clamp(mat.pbrParams.w, 0.0, 1.0));

  // 室内 EnvBox 遮蔽与环境光压暗（让室内空间呈现真实暗部与门洞光比，并屏蔽室内淋雨/倒影）
  var shelter = 0.0;
  var indoorAmbMul = 1.0;
  var indoorSpecMul = 1.0;
  var indoorMix = 0.0;
  let boxCnt = min(envZones.boxMeta.x, 4u);
  if ((envZones.boxMeta.y & 1u) != 0u && boxCnt > 0u) {
    for (var bi = 0u; bi < boxCnt; bi = bi + 1u) {
      let bx = envZones.boxes[bi];
      if (bx.dustParams.w > 0.5) {
        let inside = evalGltfEnvZoneSDF(frag.worldPos, bx.minDim.xyz, bx.maxFeath.xyz, bx.maxFeath.w);
        if (inside > 0.001) {
          indoorMix = max(indoorMix, inside);
          let dimT = clamp(bx.minDim.w, 0.08, 1.0);
          indoorAmbMul = min(indoorAmbMul, mix(1.0, dimT, inside));
          indoorSpecMul = min(indoorSpecMul, mix(1.0, dimT * 0.65, inside));
          shelter = max(shelter, inside * clamp(bx.dustParams.z, 0.0, 1.0));
        }
      }
    }
  }

  // 室内地坪保持干燥并保留适度微反光，避免室外水洼穿帮的同时还原灯具/终端地面高光
  if (shelter > 0.5 && geomN.y > 0.75 && abs(frag.worldPos.y) < 0.25) {
    rough = max(rough, 0.20);
  }

  let vmRainRaw = select(0.0, clamp(frame.ssrParams.z, 0.0, 1.0), isViewModel);
  let vmRain = select(0.0, clamp(pow(vmRainRaw, 0.62) * 1.38, 0.0, 1.0), isViewModel);
  let rainAmt = select(frame.weatherParams.x * (1.0 - shelter), vmRain, isViewModel);

  // ---------------- 通用逐像素高频 Detail Map + 雨后深黑油亮湿沥青/柔和水洼过渡 ----------------
  var puddleMask = 0.0;
  var puddleWaterDepth = 0.0;
  if (SPEC_DETAIL && mat.detailParams.x > 0.001) {
    let isHoriz = abs(geomN.y) > 0.70;
    let dUV = select(frag.uv * mat.detailParams.x, frag.worldPos.xz * mat.detailParams.x + vec2<f32>(0.37, 0.37), isHoriz);
    let dUdx = dpdx(dUV);
    let dUdy = dpdy(dUV);
    let dHigh = textureSampleGrad(detailTex, detailSampler, dUV, dUdx, dUdy);
    let dnHigh = textureSampleGrad(detailNormalTex, detailSampler, dUV, dUdx, dUdy);
    let grain = dHigh.r;

    var wetFilm = 0.0;
    if (mat.detailParams.w > 0.5) {
      // 宽过渡柔和有机水洼 + 整片湿沥青油润水膜，彻底杜绝锯齿状碎镜片硬切
      let pDepth = (mrSample.a - 0.5) * 0.5;
      let microDepth = pDepth - (grain - 0.5) * 0.015;
      let wetGate = smoothstep(0.04, 0.28, rainAmt);
      puddleMask = smoothstep(-0.022, 0.052, microDepth) * wetGate;
      puddleWaterDepth = smoothstep(-0.01, 0.14, microDepth) * wetGate;
      wetFilm = smoothstep(-0.14, 0.015, microDepth) * wetGate;
    }

    let detailMask = select(1.0, 1.0 - clamp(puddleMask * 0.78 + wetFilm * 0.24, 0.0, 0.84), mat.detailParams.w > 0.5);
    let albMod = 1.0 + (grain - 0.5) * (mat.detailParams.z * 1.20) * detailMask;
    let dryDust = smoothstep(0.62, 0.84, dHigh.a) * detailMask * (1.0 - rainAmt * 0.88);
    baseLin = baseLin * albMod + vec3<f32>(0.016, 0.015, 0.014) * dryDust;
    rough = clamp(rough + (grain - 0.5) * (0.20 * detailMask), 0.068, 0.96);
    let dSlope = (dnHigh.rg - vec2<f32>(0.5)) * (mat.detailParams.y * mix(0.88, 0.48, smoothstep(0.32, 0.12, rough)) * detailMask);
    if (isHoriz) {
      N = normalize(N + vec3<f32>(-dSlope.x, 0.0, dSlope.y));
    } else {
      N = perturbNormalCotangent(N, dp1, dp2, dUdx, dUdy, normalize(vec3<f32>(-dSlope.x, dSlope.y, 1.0)));
    }

    if (mat.detailParams.w > 0.5) {
      // 整片雨后沥青压深为深炭黑油亮湿地（全路面自然泛湿并吃满软 SSR），深水洼进一步拍平法线呈镜面倒影
      let rainDark = smoothstep(0.05, 0.45, rainAmt);
      baseLin = baseLin * mix(1.0, mix(0.62, 0.46, wetFilm), rainDark);
      rough = mix(rough, min(rough, 0.32), rainDark * 0.72);
      rough = mix(rough, min(rough, 0.18), wetFilm * 0.80);
      if (puddleMask > 0.005) {
        baseLin = mix(baseLin, baseLin * mix(0.62, 0.36, puddleWaterDepth), puddleMask * 0.85);
        N = normalize(mix(N, geomN, puddleMask * 0.96));
        rough = mix(rough, 0.052, puddleMask);
      }
    }
  }

  // ---------------- 通用室外雨天湿润联动（硬/软材质隔离 + 积水洼雨滴涟漪 + 视模清漆水珠） ----------------
  var vmWetK = 0.0;
  var vmBeadK = 0.0;
  var vmBeadN = N;
  let isVmSoftCloth = isViewModel && rough >= 0.78 && metal < 0.08;
  if (isViewModel && !isVmSoftCloth && vmRain > 0.02) {
    let upSide = clamp(smoothstep(-0.28, 0.45, geomN.y) * 0.96 + (1.0 - abs(geomN.y)) * 0.68, 0.0, 1.0);
    vmWetK = vmRain * upSide;
    if (vmWetK > 0.01) {
      let vmPos = (frame.viewMat * vec4<f32>(frag.worldPos, 1.0)).xyz;
      let vmN = normalize((frame.viewMat * vec4<f32>(geomN, 0.0)).xyz);
      let beads = evalSurfaceWaterBeads(vmPos, vmN, frame.cameraPosTime.w);
      vmBeadK = beads.w * vmWetK;
      let worldBeadG = vec3<f32>(
        frame.viewMat[0][0] * beads.x + frame.viewMat[0][1] * beads.y + frame.viewMat[0][2] * beads.z,
        frame.viewMat[1][0] * beads.x + frame.viewMat[1][1] * beads.y + frame.viewMat[1][2] * beads.z,
        frame.viewMat[2][0] * beads.x + frame.viewMat[2][1] * beads.y + frame.viewMat[2][2] * beads.z
      );
      vmBeadN = normalize(N + worldBeadG * (0.85 * vmBeadK));
      N = normalize(N + worldBeadG * (0.52 * vmBeadK));
      baseLin = baseLin * mix(1.0, 0.76, vmWetK * 0.45);
    }
  } else if (isVmSoftCloth && vmRain > 0.02) {
    baseLin = baseLin * mix(1.0, 0.84, vmRain * smoothstep(0.0, 0.7, geomN.y));
    rough = max(rough, 0.78);
  } else if (!isViewModel) {
    // ---------------- 通用世界空间宏观做旧、底部泥水溅污与立面雨/锈流痕 ----------------
    let isDecalMat = mat.extraParams.z > 0.5;
    let wStr = clamp(frame.weatherParams.y, 0.0, 1.5);
    let mAlbVar = mat.macroParams.x;
    let mRghVar = mat.macroParams.y;
    let mFreq = mat.macroParams.z;
    let mGrime = mat.macroParams.w;

    if (SPEC_MACRO && !isDecalMat && wStr > 0.01 && (mAlbVar > 0.005 || mRghVar > 0.005 || mGrime > 0.005)) {
      let f0 = max(mFreq, 0.15);
      let nLo = macroNoise3(frag.worldPos * (f0 * 0.55) + vec3<f32>(1.7, 3.1, 5.3));
      let nHi = macroNoise3(frag.worldPos * (f0 * 1.85) + vec3<f32>(9.2, 4.7, 2.1));
      let mVal = (nLo * 0.65 + nHi * 0.35 - 0.5) * wStr;
      baseLin = baseLin * clamp(1.0 + mVal * mAlbVar * 1.45, 0.60, 1.38);
      rough = clamp(rough + mVal * mRghVar * 1.45, 0.045, 0.98);

      // 通用 ORM 凹槽耦合脏污（让接缝、木纹沟槽、花纹钢板谷底与铆钉周围自然沉积油污尘垢）
      let cavGrime = smoothstep(0.46, 0.84, nLo * 0.60 + nHi * 0.40 + (1.0 - occSample) * 0.36) * wStr * clamp(mGrime * 1.15 + 0.15, 0.0, 1.0);
      baseLin = baseLin * (1.0 - cavGrime * 0.34);

      if (mGrime > 0.01) {
        let wallMask = 1.0 - smoothstep(0.35, 0.68, abs(geomN.y));
        let hAbove = frag.worldPos.y - frame.weatherParams.z;
        // 1) 距基准面 0..1.18m 毛细返潮、油污斑驳与雨溅湿暗（同时作用于低矮水平钢板/托盘与立面根部）
        let nearGround = smoothstep(1.18, 0.0, abs(hAbove - 0.10)) * smoothstep(-0.24, 0.04, hAbove);
        if (nearGround > 0.005) {
          let splashN = gltfWeatherFbm(frag.worldPos.xz * 1.35 + vec2<f32>(frag.worldPos.y * 2.2, 1.7));
          let gGrime = nearGround * smoothstep(0.24, 0.76, splashN) * mGrime * wStr;
          let sWet = nearGround * (0.32 + 0.68 * smoothstep(0.28, 0.78, splashN)) * rainAmt * clamp(mat.extraParams.y, 0.0, 1.0);
          baseLin = mix(baseLin, baseLin * vec3<f32>(0.40, 0.42, 0.45), clamp(gGrime * 0.72 + sWet * 0.42, 0.0, 0.82));
          rough = mix(rough, min(rough, 0.14), clamp(gGrime * 0.42 + sWet * 0.72, 0.0, 0.88));
        }
        // 2) 立面纵向雨水流挂与污痕
        if (wallMask > 0.15) {
          let sCoord = vec2<f32>((frag.worldPos.x + frag.worldPos.z) * 1.65, frag.worldPos.y * 0.15);
          let grimeStreak = gltfWeatherFbm(sCoord + vec2<f32>(3.1, 0.4));
          let sMask = smoothstep(0.48, 0.80, grimeStreak) * wallMask * mGrime * wStr * (0.45 + 0.55 * (1.0 - indoorMix));
          baseLin = mix(baseLin, baseLin * vec3<f32>(0.54, 0.50, 0.46), sMask * 0.62);
          rough = clamp(rough + sMask * 0.14, 0.05, 0.96);
        }
        // 3) 金属与烤漆表面自然氧化失光斑驳（按基底色中性压暗并抬升粗糙度，保持全题材通用）
        if (metal > 0.14 && mGrime > 0.35) {
          let oxN = gltfWeatherFbm(frag.worldPos.xz * 0.85 + vec2<f32>(frag.worldPos.y * 0.7, 9.3));
          let oxMask = smoothstep(0.64, 0.82, oxN) * wStr * clamp(mGrime, 0.0, 1.0) * (0.35 + 0.65 * nearGround + 0.35 * wallMask);
          baseLin = mix(baseLin, baseLin * vec3<f32>(0.42, 0.36, 0.31), oxMask * 0.64);
          rough = mix(rough, 0.86, oxMask * 0.75);
          metal = mix(metal, 0.08, oxMask * 0.80);
        }
      }
    }

    // ---------------- 按材质物理分级打湿（多孔变暗 + 烤漆/金属薄水膜 + 室外立面动态滑落雨痕） ----------------
    let matWetScale = clamp(mat.extraParams.y, 0.0, 1.0);
    let effRain = rainAmt * matWetScale;
    if (effRain > 0.02) {
      let upExposure = smoothstep(-0.25, 0.75, geomN.y);
      let sideWet = (1.0 - abs(geomN.y)) * 0.46;
      let wetPatch = 0.76 + 0.42 * apeironValueNoise2(frag.worldPos.xz * 0.34 + vec2<f32>(5.2, 9.1));
      let wetMask = clamp((upExposure * 0.88 + sideWet) * effRain * wetPatch, 0.0, 1.0);
      let isApronBaked = mat.detailParams.w > 0.5;
      if (!isApronBaked && !isDecalMat) {
        let wDark = clamp(mat.wetParams.x, 0.0, 0.75);
        let wRghMul = clamp(mat.wetParams.y, 0.15, 1.0);
        baseLin = baseLin * mix(1.0, 1.0 - wDark * 0.82, wetMask);
        rough = mix(rough, max(0.09, rough * wRghMul), wetMask * 0.78);
      }

      // 室外垂直立面动态雨痕与滑落水珠
      let isVertWall = 1.0 - smoothstep(0.35, 0.68, abs(geomN.y));
      if (!isDecalMat && isVertWall > 0.25 && mat.wetParams.y < 0.80) {
        let distToCam = length(frame.cameraPosTime.xyz - frag.worldPos);
        let beadFade = isVertWall * smoothstep(30.0, 5.0, distToCam) * effRain;
        if (beadFade > 0.02) {
          let vr = evalVerticalRainStreaks(frag.worldPos, geomN, frame.cameraPosTime.w);
          let stMask = vr.x * beadFade;
          rough = mix(rough, 0.10, stMask * 0.80);
          baseLin = baseLin * (1.0 - stMask * 0.14);
          let sideAxis = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(geomN.x) > abs(geomN.z));
          N = normalize(N + sideAxis * (vr.y * beadFade * 0.30) + vec3<f32>(0.0, vr.z * beadFade * 0.30, 0.0));
        }
      }

      // 室外雨地柔和动态雨滴涟漪（仅可积水/平铺光滑材质编译 3x3 Voronoi 涟漪循环）
      if (SPEC_RIPPLES) {
        let effPuddle = max(puddleMask, smoothstep(0.28, 0.10, rough));
        if (geomN.y > 0.85 && effPuddle > 0.02) {
        let distCam = length(frame.cameraPosTime.xyz - frag.worldPos);
        let puddleK = effPuddle * smoothstep(36.0, 4.0, distCam) * effRain;
        let rStr = clamp(frame.weatherParams.w, 0.0, 4.0);
        let rScale = max(frame.gradeParams.w, 0.15);
        if (puddleK > 0.01 && rStr > 0.005) {
          let t = frame.cameraPosTime.w;
          let g1 = gltfRippleLayer(frag.worldPos.xz, 4.6 * rScale, t * 1.26, vec2<f32>(0.0, 0.0));
          let g2 = gltfRippleLayer(frag.worldPos.xz, 8.4 * rScale, t * 1.54, vec2<f32>(13.7, 8.3));
          var rg = g1 * 0.58 + g2 * 0.42;
          let nearRing = smoothstep(12.0, 1.8, distCam);
          if (nearRing > 0.01) {
            let g3 = gltfRippleLayer(frag.worldPos.xz, 13.2 * rScale, t * 1.86, vec2<f32>(27.4, 5.1));
            rg = rg + g3 * (0.24 * nearRing);
          }
          N = normalize(N + vec3<f32>(rg.x, 0.0, rg.y) * (0.095 * rStr * puddleK));
          rough = mix(rough, 0.052, effPuddle * 0.72);
          }
        }
      }
    }
  }

  N = apeironSafeNorm(N, geomN);
  let V = apeironSafeNorm(frame.cameraPosTime.xyz - frag.worldPos, vec3<f32>(0.0, 1.0, 0.0));
  let L = apeironSafeNorm(frame.sunDirInt.xyz, vec3<f32>(0.0, 1.0, 0.0));
  let worldCoatWet = rainAmt * clamp(mat.extraParams.y, 0.0, 1.0) * max(smoothstep(0.38, 0.08, rough), clamp(mat.wetParams.w, 0.0, 1.0) * 0.65);
  let wetF0Mix = select(clamp(worldCoatWet, 0.0, 1.0), clamp(vmWetK * 0.70 + vmBeadK, 0.0, 1.0), isViewModel);
  let baseF0 = mix(mix(0.04, 0.062, wetF0Mix), 0.032, puddleMask);

  var shadow = 0.0;
  if (dot(N, L) > 0.0 && dot(geomN, L) > -0.15) {
    shadow = evalCSMShadow(frag.worldPos, geomN, frag.viewDepth, frag.clipPos.xy);
  }
  // Geometric Specular AA（水平镜面水洼保留完整锐利高光，避免雨滴涟漪导数反向抹平太阳水光带）
  let dNdx = dpdx(N);
  let dNdy = dpdy(N);
  let horizMirror = select(0.0, smoothstep(0.24, 0.08, rough), geomN.y > 0.80);
  let nVariance = clamp(max(dot(dNdx, dNdx), dot(dNdy, dNdy)) * 0.24 * (1.0 - horizMirror * 0.88), 0.0, 0.09);
  var effRough = sqrt(clamp(rough * rough + nVariance, 0.0025, 0.96));
  if (isViewModel) {
    if (isVmSoftCloth) {
      effRough = max(rough, 0.76);
    } else if (vmWetK > 0.01) {
      effRough = mix(rough, min(rough, 0.14), vmWetK * 0.72);
      effRough = mix(effRough, 0.042, vmBeadK * 0.92);
    } else {
      effRough = max(rough, 0.16);
    }
  }

  // ---------------- WebGPU shader-f16 半精度硬件加速光照域（支持设备启用 FP16x2，不支持自动回退 FP32） ----------------
  let NH = hv3(N);
  let VH = hv3(V);
  let LH = hv3(L);
  let baseLinH = hv3(min(baseLin, vec3<f32>(32.0)));
  let metalH = hf(metal);
  let effRoughH = hf(effRough);
  let F0H = mix(hv3(hf(baseF0)), baseLinH, metalH);
  let sunColH = hv3(frame.sunColorFog.rgb);
  let sunIntH = hf(frame.sunDirInt.w);
  let shadowH = hf(shadow);
  let puddleH = hf(puddleMask);

  let directRoughH = effRoughH;
  let vmSunScaleH = select(hf(1.0), hf(0.75), isViewModel);
  var LoH = evalDirectPBRH(NH, VH, LH, baseLinH, directRoughH, metalH, F0H) * sunColH * (sunIntH * vmSunScaleH * shadowH);
  if (isViewModel && !isVmSoftCloth && vmBeadK > 0.02) {
    let Hc = normalize(V + L);
    let NdotHc = max(dot(vmBeadN, Hc), 0.0);
    let NdotLc = max(dot(vmBeadN, L), 0.0);
    let NdotVc = max(dot(vmBeadN, V), 0.001);
    let Dc = distributionGGX(NdotHc, 0.052);
    let Gc = geometrySchlickGGX(NdotVc, 0.052) * geometrySchlickGGX(NdotLc, 0.052);
    let omHc = clamp(1.0 - max(dot(Hc, V), 0.0), 0.0, 1.0);
    let omHc2 = omHc * omHc;
    let Fc = 0.042 + 0.958 * (omHc2 * omHc2 * omHc);
    let beadSun = min((Dc * Gc * Fc) / max(4.0 * NdotVc * NdotLc, 0.006) * NdotLc, 32.0);
    LoH = LoH + sunColH * hf(frame.sunDirInt.w * 0.24 * beadSun * vmBeadK * (0.25 + 0.75 * shadow));
  }
  if (isViewModel) {
    LoH = LoH / (hv3(1.0) + LoH * hf(0.08));
  } else {
    LoH = LoH / (hv3(1.0) + LoH * hf(0.025));
  }

  let lCount = min(frame.cullParams.z, 8u);
  for (var i = 0u; i < lCount; i = i + 1u) {
    let pl = frame.lights[i];
    let toL = pl.posRadius.xyz - frag.worldPos;
    let dist = length(toL);
    let rad = pl.posRadius.w;
    if (dist < rad) {
      let invD = 1.0 / max(dist, 0.25);
      let atten = pow(clamp(1.0 - dist / rad, 0.0, 1.0), 2.0) / (1.0 + dist * dist * 0.09);
      let normInt = min(pl.colorInt.w, 128.0);
      LoH = LoH + evalDirectPBRH(NH, VH, hv3(toL * invD), baseLinH, effRoughH, metalH, F0H) * hv3(pl.colorInt.rgb) * hf(normInt * atten);
    }
  }

  var gtaoEffH = hf(1.0);
  if (sampleGtao && SPEC_PRE_GTAO) {
    let screenUV = frag.clipPos.xy / frame.screenParams.xy;
    let gtaoH = hf(textureSampleLevel(gtaoTex, linearClampSampler, screenUV, 0.0).r);
    let directLumaH = dot(LoH, hv3(0.2126, 0.7152, 0.0722));
    let litFadeH = smoothstep(hf(0.24), hf(1.10), directLumaH);
    gtaoEffH = mix(hf(1.0), gtaoH, hf(0.82) * (hf(1.0) - hf(0.70) * litFadeH));
  }
  let combinedAOH = clamp(hf(matAO) * gtaoEffH, hf(0.24), hf(1.0));
  let coolAOH = mix(hv3(combinedAOH), hv3(1.0), hv3(0.0, 0.03, 0.07));

  let NdotVH = clamp(dot(NH, VH), hf(0.002), hf(1.0));
  let RH = reflect(-VH, NH);
  let omVH = clamp(hf(1.0) - NdotVH, hf(0.0), hf(1.0));
  let omVH2 = omVH * omVH;
  let fresnelRoughH = F0H + (max(hv3(hf(1.0) - effRoughH), F0H) - F0H) * (omVH2 * omVH2 * omVH);
  let kDH = (hv3(1.0) - fresnelRoughH) * (hf(1.0) - metalH);

  // ---------------- 实时双层八面体 PMREM IBL（半精度混合与着色） ----------------
  let envBlendH = hf(max(indoorMix, shelter * 0.65));
  let dayFillH = smoothstep(hf(-0.10), hf(0.12), LH.y);
  let skyIrrFloorH = hv3(0.045, 0.056, 0.072) * dayFillH * (hf(1.0) - envBlendH * hf(0.55));
  let irradianceH = max(sampleEnvPMREMH(NH, 5.0, envBlendH) * hf(1.20), skyIrrFloorH);
  let envSpecDirH = gltfSafeNormH(mix(RH, NH, effRoughH * effRoughH * hf(0.35)), NH);
  // PMREM 预过滤各 Mip 按线性 roughness = m / 5.0 烘焙，必须按线性 effRough 采样（原 sqrt 会把金属与湿面反射糊化 2-3.5x）
  let specMip = clamp(effRough * 4.85, 0.0, 5.0);
  let envSpecColH = sampleEnvPMREMH(envSpecDirH, specMip, envBlendH);
  let envBrdfH = mix(hf(0.98), hf(0.26), effRoughH);
  let specAOH = hf(clamp(pow(f32(NdotVH) + f32(combinedAOH), exp2(-16.0 * effRough - 1.0)) - 1.0 + f32(combinedAOH), 0.0, 1.0));

  let iblDiffScaleH = hf(clamp(frame.lookParams.x, 0.05, 3.0));
  let iblSpecScaleH = hf(clamp(frame.lookParams.y, 0.05, 3.0));
  let shelterEnvH = hf(mix(1.0, 0.74, shelter) * indoorSpecMul);
  var ambientH: hv3;
  if (isViewModel) {
    let vmIrrH = max(irradianceH, hv3(0.060, 0.072, 0.088));
    let vmDiffGainH = hf(clamp(frame.lookParams.x, 0.55, 2.0));
    let vmSpecGainH = hf(clamp(frame.lookParams.y, 0.65, 2.0));
    let vmSkyTopH = sampleEnvPMREMH(hv3(0.0, 0.82, 0.25), 2.6, envBlendH);
    let vmSkyLumaH = dot(vmSkyTopH, hv3(0.2126, 0.7152, 0.0722));
    let vmNeutralRimH = mix(hv3(vmSkyLumaH), vmSkyTopH, hf(0.25)) * hf(0.62) + hv3(0.032, 0.035, 0.038);
    let vmKeyDirH = gltfSafeNormH(VH + hv3(0.22, 0.48, 0.14), NH);
    if (isVmSoftCloth) {
      let sheenH = hf(pow(max(1.0 - f32(NdotVH), 0.0), 2.8) * (0.12 + 0.08 * max(f32(NH.y), 0.0)) * f32(combinedAOH));
      let wrapH = hf(max(dot(NH, vmKeyDirH) * hf(0.5) + hf(0.5), hf(0.0)));
      let clothFillH = baseLinH * (vmNeutralRimH * hf(0.45) + sunColH * hf(0.04)) * wrapH * combinedAOH;
      ambientH = baseLinH * vmIrrH * coolAOH * (hf(0.92) * vmDiffGainH) + mix(baseLinH * hf(1.35), vmNeutralRimH * hf(0.65), hf(0.5)) * sheenH + clothFillH;
    } else {
      let vmSpecEnvH = min(envSpecColH, hv3(3.2));
      let vmSpLumaH = dot(vmSpecEnvH, hv3(0.2126, 0.7152, 0.0722));
      let vmSteelEnvH = mix(hv3(vmSpLumaH), vmSpecEnvH, hf(0.78));
      var coatEnvH = hv3(0.0);
      if (vmBeadK > 0.02 || vmWetK > 0.02) {
        let vmBeadNH = hv3(vmBeadN);
        let RbH = reflect(-VH, vmBeadNH);
        let coatMip = select(1.4, 0.20, vmBeadK > 0.05);
        let coatSampleH = min(sampleEnvPMREMH(RbH, coatMip, envBlendH), hv3(3.6));
        let coatFresH = hf(0.042 + 0.958 * pow(max(1.0 - max(dot(vmBeadN, V), 0.001), 0.0), 4.4));
        coatEnvH = coatSampleH * coatFresH * hf(vmWetK * 0.32 + vmBeadK * 0.88);
      }
      let rimFH = hf(pow(max(1.0 - f32(NdotVH), 0.0), 3.0));
      let vmRimH = vmNeutralRimH * rimFH * (hf(0.14) + hf(0.42) * (hf(1.0) - effRoughH));
      let vmFrontFillH = evalDirectPBRH(NH, VH, vmKeyDirH, baseLinH, effRoughH, metalH, F0H) * (vmNeutralRimH * hf(0.55) + sunColH * hf(0.07));
      ambientH = kDH * baseLinH * vmIrrH * coolAOH * (hf(0.86) * vmDiffGainH) + fresnelRoughH * vmSteelEnvH * envBrdfH * specAOH * (hf(1.12) * vmSpecGainH) + vmRimH + vmFrontFillH + coatEnvH;
    }
  } else {
    let worldSpecScaleH = mix(hf(0.76), hf(0.98), metalH) * iblSpecScaleH;
    ambientH = kDH * baseLinH * irradianceH * coolAOH * (hf(0.96 * indoorAmbMul) * iblDiffScaleH) + fresnelRoughH * envSpecColH * envBrdfH * specAOH * (shelterEnvH * worldSpecScaleH);
  }
  var totalColH = hv3(apeironSanitizeColor(vec3<f32>(ambientH + LoH) + emissive, 48.0));

  // 单遍融合平面反射（半精度 5-tap 各向异性滤波与 Fresnel 合成）
  if (SPEC_PLANAR && !isViewModel && planar.strength > 0.001 && rough <= planar.maxRough && N.y >= 0.75 && abs(frag.worldPos.y - planar.planeY) <= 0.055) {
    let screenUV = frag.clipPos.xy / max(frame.screenParams.xy, vec2<f32>(1.0));
    let pK = smoothstep(0.165, 0.072, rough);
    let dScale = mix(0.088, 0.048, pK) * clamp(1.0 - f32(NdotVH) * 0.42, 0.34, 1.0);
    let bUV = clamp(screenUV + N.xz * dScale, vec2<f32>(0.003), vec2<f32>(0.997));
    let pLod = clamp(0.78 + (rough - 0.070) * 11.2, 0.78, 3.85);
    let stY = (mix(2.6, 1.15, pK) + rough * 26.0) / max(frame.screenParams.w, 1.0);
    let uvP1 = clamp(bUV + vec2<f32>(0.0, stY), vec2<f32>(0.003), vec2<f32>(0.997));
    let uvM1 = clamp(bUV - vec2<f32>(0.0, stY), vec2<f32>(0.003), vec2<f32>(0.997));
    let uvP2 = clamp(bUV + vec2<f32>(0.0, stY * 2.15), vec2<f32>(0.003), vec2<f32>(0.997));
    let uvM2 = clamp(bUV - vec2<f32>(0.0, stY * 2.15), vec2<f32>(0.003), vec2<f32>(0.997));
    let c0 = hv3(apeironSanitizeColor(textureSampleLevel(planarReflTex, linearClampSampler, bUV, pLod).rgb, 24.0));
    let c1 = hv3(apeironSanitizeColor(textureSampleLevel(planarReflTex, linearClampSampler, uvP1, min(pLod + 0.35, 4.0)).rgb, 24.0));
    let c2 = hv3(apeironSanitizeColor(textureSampleLevel(planarReflTex, linearClampSampler, uvM1, min(pLod + 0.35, 4.0)).rgb, 24.0));
    let c3 = hv3(apeironSanitizeColor(textureSampleLevel(planarReflTex, linearClampSampler, uvP2, min(pLod + 0.75, 4.0)).rgb, 24.0));
    let c4 = hv3(apeironSanitizeColor(textureSampleLevel(planarReflTex, linearClampSampler, uvM2, min(pLod + 0.75, 4.0)).rgb, 24.0));
    let reflRawH = c0 * hf(0.34) + (c1 + c2) * hf(0.21) + (c3 + c4) * hf(0.12);
    let reflScaledH = reflRawH * hf(mix(0.84, 1.02, pK));
    let reflColH = clamp(reflScaledH / (hv3(1.0) + reflScaledH * hf(0.24)), hv3(0.0), hv3(16.0));
    let pFres = clamp(0.045 + 0.88 * pow(max(1.0 - f32(NdotVH), 0.0), 3.7), 0.045, 0.92);
    let sLen = length(N.xz);
    let gBreak = clamp(1.0 - sLen * mix(1.05, 0.26, pK), 0.36, 1.0);
    let rK = smoothstep(planar.maxRough, 0.068, rough) * gBreak * (1.0 - indoorMix * 0.92);
    let aRaw = pFres * rK * planar.strength;
    let aBad = (bitcast<u32>(aRaw) & 0x7f800000u) == 0x7f800000u;
    let pAlphaH = hf(clamp(select(aRaw, 0.0, aBad), 0.0, 0.86));
    totalColH = mix(totalColH, reflColH, pAlphaH);
  }

  let outRough = clamp(select(rough, 1.0, length(emissive) > 0.6), 0.04, 1.0);

  return ShadeResult(apeironSanitizeColor(vec3<f32>(totalColH), 48.0), alpha, apeironSafeNorm(N, geomN), outRough);
}

// 纯不透明片元入口：绝对零 discard，完整开启现代 GPU 硬件 Early-Z / Hi-Z 深度提前剔除
@fragment
fn fs_gltf_opaque(frag: VSOut, @builtin(front_facing) isFront: bool) -> GOut {
  let res = shadeGltfFragment(frag, isFront, true, false);
  var out: GOut;
  out.hdr = vec4<f32>(res.color, 1.0);
  out.surface = vec4<f32>(res.worldN * 0.5 + vec3<f32>(0.5), res.rough);
  return out;
}

// 镂空铁丝网/树叶专用 Alpha-Mask 入口（与不透明管线隔离，防止牵连全场景 Early-Z）
@fragment
fn fs_gltf_mask(frag: VSOut, @builtin(front_facing) isFront: bool) -> GOut {
  let duv1 = dpdx(frag.uv);
  let duv2 = dpdy(frag.uv);
  let effCut = evalMipAlphaCutoff(duv1, duv2, vec2<f32>(textureDimensions(baseColorTex)), mat.alphaParams.x);
  let res = shadeGltfFragment(frag, isFront, true, false);
  if (mat.alphaParams.y > 0.5 && res.alpha < effCut) {
    discard;
  }
  var out: GOut;
  out.hdr = vec4<f32>(res.color, 1.0);
  out.surface = vec4<f32>(res.worldN * 0.5 + vec3<f32>(0.5), res.rough);
  return out;
}

@fragment
fn fs_gltf_blend(frag: VSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let res = shadeGltfFragment(frag, isFront, false, false);
  if (mat.alphaParams.z > 0.5) {
    return vec4<f32>(res.color, clamp(res.alpha, 0.0, 1.0));
  }
  let V = apeironSafeNorm(frame.cameraPosTime.xyz - frag.worldPos, vec3<f32>(0.0, 1.0, 0.0));
  let NdotV = clamp(dot(res.worldN, V), 0.001, 1.0);
  let glassFresnel = pow(clamp(1.0 - NdotV, 0.0, 1.0), 4.0);
  let finalAlpha = clamp(res.alpha + glassFresnel * (1.0 - res.alpha) * 0.45, 0.02, 0.98);
  return vec4<f32>(res.color, finalAlpha);
}

@fragment
fn fs_gltf_decal(frag: VSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let res = shadeGltfFragment(frag, isFront, false, false);
  if (res.alpha < 0.015) { discard; }
  return vec4<f32>(res.color, clamp(res.alpha, 0.0, 1.0));
}

@fragment
fn fs_gltf_beam(frag: VSOut) -> @location(0) vec4<f32> {
  let N = apeironSafeNorm(frag.worldNormal, vec3<f32>(0.0, 1.0, 0.0));
  let V = apeironSafeNorm(frame.cameraPosTime.xyz - frag.worldPos, vec3<f32>(0.0, 1.0, 0.0));
  var f = abs(dot(N, V));
  f = f * f * (3.0 - 2.0 * f);
  let t = clamp(1.0 - frag.uv.y, 0.0, 1.0);
  let k = pow(1.0 - t, 1.7) * (0.35 + 0.65 * smoothstep(0.0, 0.06, t));
  let gain = mat.baseColorFactor.a;
  return vec4<f32>(mat.baseColorFactor.rgb * (gain * f * k), 1.0);
}

@fragment
fn fs_gltf_additive(frag: VSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let res = shadeGltfFragment(frag, isFront, false, true);
  return vec4<f32>(res.color * clamp(res.alpha, 0.0, 1.0), 0.0);
}

@fragment
fn fs_gltf_viewmodel(frag: VSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let res = shadeGltfFragment(frag, isFront, false, true);
  return vec4<f32>(res.color, 1.0);
}
`;
