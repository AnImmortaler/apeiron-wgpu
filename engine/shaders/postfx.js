// Step 4B-1 电影级后处理链：半分辨率 SSR 水洼倒影 + GTAO + 体积光 + Bloom + 横向眩光 + AgX + FXAA/CAS/颗粒

import { WGSL_FRAME_STRUCTS, WGSL_SAFETY_UTILS, WGSL_HASH_UTILS } from "./common_wgsl.js";

const POST_COMMON = /* wgsl */`
${WGSL_FRAME_STRUCTS}
${WGSL_SAFETY_UTILS}

fn reconstructWorldPos(uv: vec2<f32>, depth: f32, invVP: mat4x4<f32>) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  let wp = invVP * ndc;
  return wp.xyz / wp.w;
}

fn reconstructViewPos(uv: vec2<f32>, depth: f32, projMat: mat4x4<f32>) -> vec3<f32> {
  let vz = -projMat[3][2] / max(depth + projMat[2][2], 1e-6);
  let vx = (uv.x * 2.0 - 1.0) * (-vz) / projMat[0][0];
  let vy = (1.0 - uv.y * 2.0) * (-vz) / projMat[1][1];
  return vec3<f32>(vx, vy, vz);
}



fn interleavedGradientNoise(p: vec2<f32>) -> f32 {
  let magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(p, magic.xy)));
}
`;

// 半分辨率 SSR 屏幕空间反射（世界空间步进 + 二分精炼，100% 适配 Reverse-Z！）
export const SSR_TRACE_WGSL = /* wgsl */`
${POST_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var hdrTex: texture_2d<f32>;
@group(1) @binding(1) var depthTex: texture_depth_2d;
@group(1) @binding(2) var surfaceTex: texture_2d<f32>;
@group(1) @binding(3) var linSamp: sampler;
@group(1) @binding(4) var ssrOut: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cs_ssr(@builtin(global_invocation_id) gid: vec3<u32>) {
  let halfRes = vec2<u32>(u32(frame.screenParams.z), u32(frame.screenParams.w));
  if (gid.x >= halfRes.x || gid.y >= halfRes.y) { return; }

  let fullRes = vec2<i32>(i32(frame.screenParams.x), i32(frame.screenParams.y));
  let fullPx = clamp(vec2<i32>(i32(gid.x * 2u), i32(gid.y * 2u)), vec2<i32>(0), fullRes - 1);
  let depth = textureLoad(depthTex, fullPx, 0);

  let outPx = vec2<i32>(i32(gid.x), i32(gid.y));
  if (depth <= 0.000001) {
    textureStore(ssrOut, outPx, vec4<f32>(0.0));
    return;
  }

  let surf = textureLoad(surfaceTex, fullPx, 0);
  let rough = surf.w;
  // 仅对湿润水洼、近海与光滑镀锌钢执行光线步进（核显带宽极其省！）
  if (rough > 0.42) {
    textureStore(ssrOut, outPx, vec4<f32>(0.0));
    return;
  }

  let uv = (vec2<f32>(f32(fullPx.x), f32(fullPx.y)) + 0.5) / frame.screenParams.xy;
  let worldPos = reconstructWorldPos(uv, depth, frame.invViewProj);
  let camPos = frame.cameraPosTime.xyz;
  let V = normalize(camPos - worldPos);
  let N = normalize(surf.xyz * 2.0 - vec3<f32>(1.0));
  let R = reflect(-V, N);

  // 射线指向相机背后时平滑跳过
  let camFwd = normalize(-vec3<f32>(frame.viewMat[0][2], frame.viewMat[1][2], frame.viewMat[2][2]));
  let facingFade = smoothstep(-0.25, 0.15, dot(R, camFwd));
  if (facingFade <= 0.01) {
    textureStore(ssrOut, outPx, vec4<f32>(0.0));
    return;
  }

  let jitter = interleavedGradientNoise(vec2<f32>(f32(gid.x), f32(gid.y)));
  let maxSteps = clamp(i32(frame.ssrParams.y), 16, 40);

  // 视距自适应步长与厚度容差（近景与远景大场景同步零拉丝）
  let camDist = length(camPos - worldPos);
  let distScale = clamp(camDist * 0.042, 0.20, 1.30);

  let origin = worldPos + N * (0.04 * distScale);
  var prevP = origin;
  var t = (0.12 + jitter * 0.14) * distScale;
  var stepSize = 0.24 * distScale;

  var hit = false;
  var hitUV = vec2<f32>(0.0);
  var hitP = origin;

  for (var i = 0; i < 40; i = i + 1) {
    if (i >= maxSteps) { break; }
    let p = origin + R * t;
    let clip = frame.viewProj * vec4<f32>(p, 1.0);
    if (clip.w <= 0.05) { break; }
    let ndc = clip.xyz / clip.w;
    let sUV = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    if (sUV.x < 0.002 || sUV.x > 0.998 || sUV.y < 0.002 || sUV.y > 0.998 || ndc.z <= 0.0) {
      break;
    }

    let sPx = clamp(vec2<i32>(sUV * frame.screenParams.xy), vec2<i32>(0), fullRes - 1);
    let sceneDepth = textureLoad(depthTex, sPx, 0);
    if (sceneDepth > 0.000001 && ndc.z < sceneDepth) {
      // 线性世界距离对比，彻底规避 Reverse-Z 非线性厚度误差
      let scenePos = reconstructWorldPos(sUV, sceneDepth, frame.invViewProj);
      let rayDist = length(p - camPos);
      let sceneDist = length(scenePos - camPos);
      let thickness = max(0.08 * distScale, stepSize * 1.32);
      if (rayDist > sceneDist && (rayDist - sceneDist) < thickness) {
        // 4 步二分精炼，精确锁死倒影边缘！
        var lo = prevP;
        var hi = p;
        var bestUV = sUV;
        for (var b = 0; b < 4; b = b + 1) {
          let mid = (lo + hi) * 0.5;
          let mc = frame.viewProj * vec4<f32>(mid, 1.0);
          let mn = mc.xyz / mc.w;
          let mUV = vec2<f32>(mn.x * 0.5 + 0.5, 0.5 - mn.y * 0.5);
          let mPx = clamp(vec2<i32>(mUV * frame.screenParams.xy), vec2<i32>(0), fullRes - 1);
          let mDepth = textureLoad(depthTex, mPx, 0);
          if (mDepth > 0.000001 && mn.z < mDepth) {
            hi = mid;
            bestUV = mUV;
          } else {
            lo = mid;
          }
        }
        // 精炼后深度复核：彻底剔除悬空无人机背后的垂直条形码假命中
        let fPx = clamp(vec2<i32>(bestUV * frame.screenParams.xy), vec2<i32>(0), fullRes - 1);
        let fDepth = textureLoad(depthTex, fPx, 0);
        if (fDepth > 0.000001) {
          let fPos = reconstructWorldPos(bestUV, fDepth, frame.invViewProj);
          if (abs(length(hi - camPos) - length(fPos - camPos)) <= thickness * 0.85) {
            hit = true;
            hitUV = bestUV;
            hitP = hi;
            break;
          }
        }
      }
    }

    prevP = p;
    t = t + stepSize;
    stepSize = stepSize * 1.10;
  }

  if (!hit) {
    textureStore(ssrOut, outPx, vec4<f32>(0.0));
    return;
  }

  let reflCol = min(textureSampleLevel(hdrTex, linSamp, hitUV, 0.0).rgb, vec3<f32>(6.0));
  let edge = min(min(hitUV.x, 1.0 - hitUV.x), min(hitUV.y, 1.0 - hitUV.y));
  let edgeFade = smoothstep(0.0, 0.11, edge);
  let distFade = smoothstep(68.0, 12.0, length(hitP - origin));
  let roughFade = smoothstep(0.42, 0.06, rough);
  let conf = clamp(edgeFade * distFade * roughFade * facingFade, 0.0, 1.0);

  textureStore(ssrOut, outPx, vec4<f32>(reflCol, conf));
}
`;

// 半分辨率 SSR 置信度感知平滑滤波（消除步进空洞，丝滑还原水面倒影）
export const SSR_BLUR_WGSL = /* wgsl */`
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var dstTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cs_ssr_blur(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(srcTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }

  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let maxPx = vec2<i32>(i32(dims.x) - 1, i32(dims.y) - 1);

  var colSum = vec3<f32>(0.0);
  var alphaSum = 0.0;
  var wCol = 0.0;
  var wTot = 0.0;

  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let sp = clamp(c + vec2<i32>(dx, dy), vec2<i32>(0), maxPx);
      let s = textureLoad(srcTex, sp, 0);
      let k = select(1.0, 2.0, dx == 0) * select(1.0, 2.0, dy == 0);
      colSum = colSum + s.rgb * (k * s.a);
      wCol = wCol + k * s.a;
      alphaSum = alphaSum + s.a * k;
      wTot = wTot + k;
    }
  }

  let finalCol = select(vec3<f32>(0.0), colSum / max(wCol, 1e-4), wCol > 0.001);
  let finalA = alphaSum / max(wTot, 1.0);
  textureStore(dstTex, c, vec4<f32>(finalCol, finalA));
}
`;

// 原地硬件 Alpha 混合将半分辨率 SSR 倒影融合进 HDR 缓冲（零额外全分辨率显存拷贝）
export const SSR_BLEND_WGSL = /* wgsl */`
${POST_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(2) @binding(0) var ssrTex: texture_2d<f32>;
@group(2) @binding(1) var surfaceTex: texture_2d<f32>;
@group(2) @binding(2) var depthTex: texture_depth_2d;
@group(2) @binding(3) var linSamp: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_ssr_blend(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}

@fragment
fn fs_ssr_blend(frag: VSOut) -> @location(0) vec4<f32> {
  let px = vec2<i32>(clamp(frag.pos.xy, vec2<f32>(0.0), frame.screenParams.xy - 1.0));
  let depth = textureLoad(depthTex, px, 0);
  if (depth <= 0.000001) {
    return vec4<f32>(0.0);
  }

  let surf = textureLoad(surfaceTex, px, 0);
  let rough = surf.w;
  if (rough > 0.42) {
    return vec4<f32>(0.0);
  }

  let ssr = textureSampleLevel(ssrTex, linSamp, frag.uv, 0.0);
  if (ssr.a < 0.01) {
    return vec4<f32>(0.0);
  }

  let worldPos = reconstructWorldPos(frag.uv, depth, frame.invViewProj);
  let V = normalize(frame.cameraPosTime.xyz - worldPos);
  let N = normalize(surf.xyz * 2.0 - vec3<f32>(1.0));
  let NdotV = max(dot(N, V), 0.001);
  // 真实水洼 Schlick 菲涅尔（抬高基础反射率让俯视水洼也能清楚看到建筑与灯塔倒影）
  let fresnel = clamp(0.18 + 0.80 * pow(1.0 - NdotV, 3.5), 0.18, 0.96);
  let roughWeight = smoothstep(0.42, 0.08, rough);
  let blendAlpha = clamp(ssr.a * fresnel * roughWeight * frame.ssrParams.x, 0.0, 0.88);
  return vec4<f32>(ssr.rgb, blendAlpha);
}
`;

export const GTAO_WGSL = /* wgsl */`
${POST_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var depthTex: texture_depth_2d;
@group(1) @binding(1) var normalTex: texture_2d<f32>;
@group(1) @binding(2) var aoOut: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn cs_gtao(@builtin(global_invocation_id) gid: vec3<u32>) {
  let halfRes = vec2<u32>(u32(frame.screenParams.z), u32(frame.screenParams.w));
  if (gid.x >= halfRes.x || gid.y >= halfRes.y) { return; }

  let fullRes = vec2<i32>(i32(frame.screenParams.x), i32(frame.screenParams.y));
  let fullPx = clamp(vec2<i32>(i32(gid.x * 2u), i32(gid.y * 2u)), vec2<i32>(0), fullRes - 1);
  let depth = textureLoad(depthTex, fullPx, 0);

  if (depth <= 0.000001) {
    textureStore(aoOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(1.0, 1.0, 0.0, 1.0));
    return;
  }

  let invScreen = 1.0 / frame.screenParams.xy;
  let uv = (vec2<f32>(f32(fullPx.x), f32(fullPx.y)) + 0.5) * invScreen;
  let viewPos = reconstructViewPos(uv, depth, frame.projMat);
  let rawSurf = textureLoad(normalTex, fullPx, 0);
  let rawN = rawSurf.xyz;
  let isPostGtao = (frame.cullParams.w & 128u) != 0u;
  var viewN: vec3<f32>;
  if (isPostGtao) {
    let worldN = rawN * 2.0 - vec3<f32>(1.0);
    viewN = normalize((frame.viewMat * vec4<f32>(worldN, 0.0)).xyz);
  } else {
    viewN = normalize(rawN);
  }

  let linDepth = -viewPos.z;
  let worldRadius = 2.2;
  let screenRadiusPx = clamp((worldRadius * frame.projMat[1][1] * frame.screenParams.y * 0.5) / max(linDepth, 0.5), 4.0, 48.0);

  let steps = clamp(i32(frame.shadowParams.z), 2, 6);
  let noise = interleavedGradientNoise(vec2<f32>(f32(gid.x), f32(gid.y)));
  let dirs = 2;

  var occSum = 0.0;
  var weightSum = 0.0;

  for (var d = 0; d < 2; d = d + 1) {
    let angle = (f32(d) + noise) * (3.14159265 / f32(dirs));
    let dir2d = vec2<f32>(cos(angle), sin(angle));

    for (var sgn = -1; sgn <= 1; sgn = sgn + 2) {
      var maxSin = 0.0;
      for (var s = 1; s <= 6; s = s + 1) {
        if (s > steps) { break; }
        let frac = (f32(s) - 0.35 * noise) / f32(steps);
        let samplePx = clamp(fullPx + vec2<i32>(dir2d * f32(sgn) * screenRadiusPx * frac), vec2<i32>(0), fullRes - 1);
        let sDepth = textureLoad(depthTex, samplePx, 0);
        if (sDepth <= 0.000001) { continue; }

        let sUV = (vec2<f32>(f32(samplePx.x), f32(samplePx.y)) + 0.5) * invScreen;
        let sView = reconstructViewPos(sUV, sDepth, frame.projMat);
        let diff = sView - viewPos;
        let dist2 = dot(diff, diff);
        if (dist2 > 0.0001 && dist2 < worldRadius * worldRadius) {
          let invD = inverseSqrt(dist2);
          let elev = dot(diff * invD, viewN);
          let falloff = clamp(1.0 - dist2 / (worldRadius * worldRadius), 0.0, 1.0);
          maxSin = max(maxSin, max(elev - 0.065, 0.0) * falloff);
        }
      }
      occSum = occSum + maxSin;
      weightSum = weightSum + 1.0;
    }
  }

  var rawAO = clamp(1.0 - (occSum / max(weightSum, 1.0)) * 1.65, 0.10, 1.0);
  // 后置 GTAO 自动对镜面水洼/极光滑金属退避，避免漫反射遮蔽抹掉 SSR 倒影与镜面高光
  if (isPostGtao) {
    let glossKeep = smoothstep(0.06, 0.34, rawSurf.w);
    rawAO = mix(1.0, rawAO, glossKeep);
  }
  let depthKey = clamp(linDepth / 180.0, 0.0, 1.0);
  textureStore(aoOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(rawAO, depthKey, 0.0, 1.0));
}
`;

export const BILATERAL_AO_WGSL = /* wgsl */`
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var dstTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn cs_blur(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(srcTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }

  let centerPx = vec2<i32>(i32(gid.x), i32(gid.y));
  let maxPx = vec2<i32>(i32(dims.x) - 1, i32(dims.y) - 1);
  let center = textureLoad(srcTex, centerPx, 0);
  let cDepth = center.g;

  var sum = hf(0.0);
  var wSum = hf(0.0);
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let sp = clamp(centerPx + vec2<i32>(dx, dy), vec2<i32>(0), maxPx);
      let s = textureLoad(srcTex, sp, 0);
      let spatialW = exp(hf(-f32(dx * dx + dy * dy) * 0.22));
      let depthDiff = min(abs(s.g - cDepth) * 48.0, 8.0);
      let rangeW = exp(hf(-depthDiff * depthDiff));
      let w = spatialW * rangeW;
      sum = sum + hf(s.r) * w;
      wSum = wSum + w;
    }
  }
  let ao = clamp(f32(sum / max(wSum, hf(0.0005))), 0.10, 1.0);
  textureStore(dstTex, centerPx, vec4<f32>(ao, cDepth, 0.0, 1.0));
}
`;

export const VOLUMETRIC_FOG_WGSL = /* wgsl */`
${POST_COMMON}

struct EnvBox {
  minDim: vec4<f32>,
  maxFeath: vec4<f32>,
  dustParams: vec4<f32>,
};

struct EnvZonesUniforms {
  boxMeta: vec4<u32>,
  boxes: array<EnvBox, 4>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var depthTex: texture_depth_2d;
@group(1) @binding(1) var shadowMap: texture_depth_2d_array;
@group(1) @binding(2) var shadowSampler: sampler_comparison;
@group(1) @binding(3) var fogOut: texture_storage_2d<rgba16float, write>;
@group(1) @binding(4) var<uniform> envZones: EnvZonesUniforms;

fn henyeyGreenstein(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.01), 1.5);
  return (1.0 - g2) / (4.0 * 3.14159265 * denom);
}

// Phase 3: 双瓣相位函数（前向锐利丁达尔 Mie 瓣 + 柔和广角回散射瓣）
fn dualLobePhase(cosTheta: f32) -> f32 {
  let fwdLobe = henyeyGreenstein(cosTheta, 0.84);
  let backLobe = henyeyGreenstein(cosTheta, -0.22);
  return fwdLobe * 0.68 + backLobe * 0.32;
}

fn evalDustBoxMask(p: vec3<f32>, bmin: vec3<f32>, bmax: vec3<f32>, feather: f32) -> f32 {
  let c = (bmin + bmax) * 0.5;
  let h = max((bmax - bmin) * 0.5, vec3<f32>(0.01));
  let q = abs(p - c) - h;
  let distOut = length(max(q, vec3<f32>(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
  return smoothstep(max(feather, 0.1), -max(feather * 0.25, 0.05), distOut);
}

fn sampleShadowSimple(worldPos: vec3<f32>, distFromCam: f32) -> f32 {
  let maxCasc = i32(frame.cascadeSplits.w);
  var cIdx = 0;
  if (distFromCam > frame.cascadeSplits.x && maxCasc > 1) { cIdx = 1; }
  if (distFromCam > frame.cascadeSplits.y && maxCasc > 2) { cIdx = 2; }
  if (distFromCam > frame.cascadeSplits.z) { return 1.0; }

  let lp = frame.cascadeVP[cIdx] * vec4<f32>(worldPos, 1.0);
  let ndc = lp.xyz / lp.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (uv.x < 0.01 || uv.x > 0.99 || uv.y < 0.01 || uv.y > 0.99 || ndc.z <= 0.0 || ndc.z >= 1.0) {
    return 1.0;
  }
  return textureSampleCompareLevel(shadowMap, shadowSampler, uv, cIdx, ndc.z - 0.0012);
}

@compute @workgroup_size(8, 8)
fn cs_volfog(@builtin(global_invocation_id) gid: vec3<u32>) {
  let halfRes = vec2<u32>(u32(frame.screenParams.z), u32(frame.screenParams.w));
  if (gid.x >= halfRes.x || gid.y >= halfRes.y) { return; }

  let fullRes = vec2<i32>(i32(frame.screenParams.x), i32(frame.screenParams.y));
  let fullPx = clamp(vec2<i32>(i32(gid.x * 2u), i32(gid.y * 2u)), vec2<i32>(0), fullRes - 1);
  let depth = textureLoad(depthTex, fullPx, 0);

  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + 0.5) / frame.screenParams.zw;
  let camPos = frame.cameraPosTime.xyz;
  let time = frame.cameraPosTime.w;

  var endPos: vec3<f32>;
  var maxDist = 170.0;
  let isSky = depth <= 0.000001;
  if (!isSky) {
    endPos = reconstructWorldPos(uv, depth, frame.invViewProj);
    maxDist = min(length(endPos - camPos), 185.0);
  } else {
    let farWorld = reconstructWorldPos(uv, 0.001, frame.invViewProj);
    let rayDirFar = normalize(farWorld - camPos);
    endPos = camPos + rayDirFar * maxDist;
  }

  let rayDir = normalize(endPos - camPos);
  let sunDir = normalize(frame.sunDirInt.xyz);
  let cosTheta = dot(rayDir, sunDir);
  let phase = min(dualLobePhase(cosTheta) * 1.95 + 0.05, 5.2);

  let steps = clamp(i32(frame.shadowParams.w), 8, 32);
  let stepLen = maxDist / f32(steps);
  let jitter = interleavedGradientNoise(vec2<f32>(f32(gid.x), f32(gid.y)));
  let baseDensity = frame.sunColorFog.w;
  let heightFalloff = frame.postParams.z;
  let sunVis = smoothstep(-0.04, 0.08, sunDir.y);
  let fogSunGain = max(frame.lookParams.w, 0.05);
  let fogStart = max(frame.lookParams.z, 1.0);
  let sunScatterCol = frame.sunColorFog.rgb * frame.sunDirInt.w * fogSunGain * sunVis;
  let sunSide = pow(max(cosTheta, 0.0), 3.4) * sunVis;
  let coolFog = mix(vec3<f32>(0.028, 0.046, 0.072), vec3<f32>(0.14, 0.19, 0.26), clamp(sunDir.y * 2.2 + 0.25, 0.0, 1.0));
  let warmHaze = frame.sunColorFog.rgb * vec3<f32>(0.44, 0.34, 0.23) * sunVis;
  let ambientFog = mix(coolFog, warmHaze, sunSide * 0.72);

  let boxCnt = min(envZones.boxMeta.x, 4u);
  let zonesOn = (envZones.boxMeta.y & 1u) != 0u;
  let lCount = min(frame.cullParams.z, 8u);

  var accumLight = vec3<f32>(0.0);
  var transmittance = 1.0;

  for (var i = 0; i < 32; i = i + 1) {
    if (i >= steps) { break; }
    let d = (f32(i) + jitter) * stepLen;
    let p = camPos + rayDir * d;

    let ambDist = smoothstep(fogStart, fogStart + 40.0, d);
    let sunDist = smoothstep(1.2, 7.5, d);
    let hDens = exp(-max(p.y - 2.0, 0.0) * heightFalloff);
    var localDens = baseDensity * hDens * mix(0.04 + 0.96 * ambDist, 0.22 + 0.78 * sunDist, sunSide);

    // Phase 3: 室内尘埃盒（仓库内自动抑制室外雨雾，仅保留受阴影裁切的金色丁达尔光束与局部灯晕）
    var dustAdd = 0.0;
    var dustWarm = 0.0;
    var indoorMask = 0.0;
    if (zonesOn && boxCnt > 0u) {
      for (var bi = 0u; bi < boxCnt; bi = bi + 1u) {
        let bx = envZones.boxes[bi];
        if (bx.dustParams.w > 0.5 && bx.dustParams.x > 0.0005) {
          let m = evalDustBoxMask(p, bx.minDim.xyz, bx.maxFeath.xyz, max(bx.maxFeath.w * 0.5, 0.35));
          if (m > 0.001) {
            indoorMask = max(indoorMask, m);
            let driftP = p * 0.42 + vec3<f32>(time * 0.07, -time * 0.04, time * 0.05);
            let turb = 0.78 + 0.34 * sin(driftP.x * 2.1 + driftP.z * 1.6) * cos(driftP.y * 2.3 - driftP.z * 1.8);
            dustAdd = dustAdd + m * bx.dustParams.x * turb;
            dustWarm = max(dustWarm, m * bx.dustParams.y);
          }
        }
      }
    }
    localDens = localDens * (1.0 - indoorMask * 0.92);

    let totDens = localDens + dustAdd;
    if (totDens > 1e-5) {
      let sh = sampleShadowSimple(p, d);
      let skyFogScale = select(1.0, 0.78, isSky);
      let ambWeight = select(0.56, 0.14, isSky) * (0.15 + 0.85 * ambDist);
      var scatter = (sunScatterCol * sh * phase * sunDist * skyFogScale + ambientFog * ambWeight) * localDens;

      if (dustAdd > 1e-5) {
        let dustNear = smoothstep(1.8, 5.8, d);
        let dustPhase = min(dualLobePhase(cosTheta), 0.90) * 0.65 + 0.35;
        let dustSun = sunScatterCol * sh * dustNear * dustPhase * 1.12 * mix(vec3<f32>(0.88, 0.95, 1.06), vec3<f32>(1.06, 0.92, 0.74), dustWarm);
        var dustPt = vec3<f32>(0.0);
        for (var li = 0u; li < lCount; li = li + 1u) {
          let pl = frame.lights[li];
          let toL = pl.posRadius.xyz - p;
          let d2 = dot(toL, toL);
          let rad = pl.posRadius.w;
          if (d2 < rad * rad) {
            let tAtt = max(0.0, 1.0 - sqrt(d2) / rad);
            let att = (tAtt * tAtt) / (1.0 + d2 * 0.30);
            dustPt = dustPt + pl.colorInt.rgb * min(pl.colorInt.w, 24.0) * att * 0.052;
          }
        }
        let dustAmb = vec3<f32>(0.0004, 0.0007, 0.0013);
        scatter = scatter + (dustSun + dustPt + dustAmb) * dustAdd;
      }

      let stepTrans = exp(-totDens * stepLen);
      accumLight = accumLight + transmittance * scatter * ((1.0 - stepTrans) / max(totDens, 1e-5));
      transmittance = transmittance * stepTrans;
      if (transmittance < 0.08) { break; }
    }
  }

  let outTrans = select(transmittance, mix(transmittance, 1.0, 0.68), isSky);
  textureStore(fogOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(accumLight, outTrans));
}
`;

export const FOG_BLUR_WGSL = /* wgsl */`
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var dstTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cs_fog_blur(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(srcTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }

  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let maxPx = vec2<i32>(i32(dims.x) - 1, i32(dims.y) - 1);
  var sum = hv4(0.0);
  var wSum = hf(0.0);
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let w = select(hf(1.2), hf(2.4), dx == 0) * select(hf(1.2), hf(2.4), dy == 0);
      sum = sum + hv4(textureLoad(srcTex, clamp(c + vec2<i32>(dx, dy), vec2<i32>(0), maxPx), 0)) * w;
      wSum = wSum + w;
    }
  }
  var ring2 = array<vec2<i32>, 4>(vec2<i32>(-2, 0), vec2<i32>(2, 0), vec2<i32>(0, -2), vec2<i32>(0, 2));
  for (var k = 0; k < 4; k = k + 1) {
    sum = sum + hv4(textureLoad(srcTex, clamp(c + ring2[k], vec2<i32>(0), maxPx), 0)) * hf(1.1);
    wSum = wSum + hf(1.1);
  }
  textureStore(dstTex, c, vec4<f32>(sum / wSum));
}
`;

export const BLOOM_WGSL = /* wgsl */`
struct BloomParams {
  threshold: f32,
  knee: f32,
  mode: u32,
  pad0: u32,
};

@group(0) @binding(0) var<uniform> params: BloomParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var addTex: texture_2d<f32>;
@group(0) @binding(3) var linSamp: sampler;
@group(0) @binding(4) var dstTex: texture_storage_2d<rgba16float, write>;

fn softThreshold(col: hv3, thr: hf, knee: hf) -> hv3 {
  let br = max(col.r, max(col.g, col.b));
  let rq = clamp(br - thr + knee, hf(0.0), hf(2.0) * knee);
  let soft = (rq * rq) / max(hf(4.0) * knee, hf(0.0005));
  let contrib = max(soft, br - thr) / max(br, hf(0.0005));
  return col * max(contrib, hf(0.0));
}

@compute @workgroup_size(8, 8)
fn cs_bloom(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstDims = textureDimensions(dstTex);
  if (gid.x >= dstDims.x || gid.y >= dstDims.y) { return; }

  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + 0.5) / vec2<f32>(f32(dstDims.x), f32(dstDims.y));
  let srcDims = vec2<f32>(textureDimensions(srcTex));
  let texel = 1.0 / srcDims;

  let s0 = textureSampleLevel(srcTex, linSamp, uv, 0.0).rgb;
  let s1 = textureSampleLevel(srcTex, linSamp, uv + vec2<f32>(-texel.x, -texel.y), 0.0).rgb;
  let s2 = textureSampleLevel(srcTex, linSamp, uv + vec2<f32>( texel.x, -texel.y), 0.0).rgb;
  let s3 = textureSampleLevel(srcTex, linSamp, uv + vec2<f32>(-texel.x,  texel.y), 0.0).rgb;
  let s4 = textureSampleLevel(srcTex, linSamp, uv + vec2<f32>( texel.x,  texel.y), 0.0).rgb;
  let c0 = clamp(select(s0, vec3<f32>(0.0), (bitcast<vec3<u32>>(s0) & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u)), vec3<f32>(0.0), vec3<f32>(32.0));
  let c1 = clamp(select(s1, vec3<f32>(0.0), (bitcast<vec3<u32>>(s1) & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u)), vec3<f32>(0.0), vec3<f32>(32.0));
  let c2 = clamp(select(s2, vec3<f32>(0.0), (bitcast<vec3<u32>>(s2) & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u)), vec3<f32>(0.0), vec3<f32>(32.0));
  let c3 = clamp(select(s3, vec3<f32>(0.0), (bitcast<vec3<u32>>(s3) & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u)), vec3<f32>(0.0), vec3<f32>(32.0));
  let c4 = clamp(select(s4, vec3<f32>(0.0), (bitcast<vec3<u32>>(s4) & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u)), vec3<f32>(0.0), vec3<f32>(32.0));

  var outCol = (hv3(c0) * hf(4.0) + hv3(c1) + hv3(c2) + hv3(c3) + hv3(c4)) * hf(0.125);

  if (params.mode == 0u) {
    let vmS = textureSampleLevel(addTex, linSamp, uv, 0.0);
    let vmRgb = hv3(clamp(select(vmS.rgb, vec3<f32>(0.0), (bitcast<vec3<u32>>(vmS.rgb) & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u)), vec3<f32>(0.0), vec3<f32>(32.0)));
    let vmA = hf(clamp(select(vmS.a, 0.0, (bitcast<u32>(vmS.a) & 0x7f800000u) == 0x7f800000u), 0.0, 1.0));
    outCol = min(outCol * (hf(1.0) - vmA) + vmRgb, hv3(14.0));
    outCol = softThreshold(outCol, hf(params.threshold), hf(params.knee));
  } else if (params.mode == 2u) {
    let base = hv3(textureLoad(addTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0).rgb);
    outCol = base + outCol * hf(0.62);
  }

  textureStore(dstTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(vec3<f32>(outCol), 1.0));
}
`;

export const ANAMORPHIC_WGSL = /* wgsl */`
struct StreakParams {
  stepScale: f32,
  threshold: f32,
  isExtract: u32,
  pad0: u32,
};

@group(0) @binding(0) var<uniform> sp: StreakParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var linSamp: sampler;
@group(0) @binding(3) var dstTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cs_streak(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(dstTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }

  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + 0.5) / vec2<f32>(f32(dims.x), f32(dims.y));
  let texelX = 1.0 / f32(dims.x);

  var acc = hv3(0.0);
  var wSum = hf(0.0);
  let thrH = hf(sp.threshold);
  for (var i = -6; i <= 6; i = i + 1) {
    let w = exp(hf(-abs(f32(i)) * 0.62));
    let sampleUV = vec2<f32>(clamp(uv.x + f32(i) * texelX * sp.stepScale, 0.001, 0.999), uv.y);
    let cRaw = textureSampleLevel(srcTex, linSamp, sampleUV, 0.0).rgb;
    var c = hv3(clamp(select(cRaw, vec3<f32>(0.0), (bitcast<vec3<u32>>(cRaw) & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u)), vec3<f32>(0.0), vec3<f32>(32.0)));
    if (sp.isExtract == 1u) {
      let br = max(c.r, max(c.g, c.b));
      let keep = max(br - thrH, hf(0.0)) / max(br, hf(0.0005));
      c = min(c * keep, hv3(5.5));
    }
    acc = acc + c * w;
    wSum = wSum + w;
  }
  let tint = select(hv3(1.0), hv3(0.96, 1.00, 1.08), sp.isExtract == 0u);
  textureStore(dstTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(vec3<f32>((acc / wSum) * tint), 1.0));
}
`;

// Phase 3: 人眼自动曝光（单 Workgroup 256 线程中心加权对数亮度归约）+ 硬件深度缓冲太阳遮挡率测定
export const ADAPT_LUMA_WGSL = /* wgsl */`
${POST_COMMON}

struct AdaptParams {
  timing: vec4<f32>, // x: dt, y: speedUp, z: speedDown, w: keyValue
  bounds: vec4<f32>, // x: minExp, y: maxExp, z: enabled, w: resetFlag
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var hdrTex: texture_2d<f32>;
@group(1) @binding(1) var depthTex: texture_depth_2d;
@group(1) @binding(2) var linSamp: sampler;
@group(1) @binding(3) var<uniform> adaptParams: AdaptParams;
@group(1) @binding(4) var<storage, read_write> adaptState: vec4<f32>;

var<workgroup> wgLogLuma: array<f32, 256>;
var<workgroup> wgWeight: array<f32, 256>;

@compute @workgroup_size(16, 16)
fn cs_adapt(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(local_invocation_index) lidx: u32) {
  let uv = (vec2<f32>(f32(lid.x), f32(lid.y)) + 0.5) / 16.0;
  let hdrCol = apeironSanitizeColor(textureSampleLevel(hdrTex, linSamp, uv, 0.0).rgb, 32.0);
  let luma = max(dot(hdrCol, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.001);
  // 限幅对数亮度，避免单一超亮像素或天空小角拉爆整帧曝光
  let logL = clamp(log2(luma), -6.5, 4.5);
  let centered = uv * 2.0 - 1.0;
  let centerW = exp(-dot(centered, centered) * 1.45) * 0.85 + 0.15;

  wgLogLuma[lidx] = logL * centerW;
  wgWeight[lidx] = centerW;
  workgroupBarrier();

  var stride = 128u;
  loop {
    if (stride == 0u) { break; }
    if (lidx < stride) {
      wgLogLuma[lidx] = wgLogLuma[lidx] + wgLogLuma[lidx + stride];
      wgWeight[lidx] = wgWeight[lidx] + wgWeight[lidx + stride];
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }

  if (lidx == 0u) {
    let avgLog = wgLogLuma[0] / max(wgWeight[0], 1e-4);
    let avgLuma = exp2(avgLog);
    let dt = clamp(adaptParams.timing.x, 0.001, 0.1);
    let speedUp = adaptParams.timing.y;
    let speedDown = adaptParams.timing.z;
    let keyVal = adaptParams.timing.w;
    let minExp = adaptParams.bounds.x;
    let maxExp = adaptParams.bounds.y;
    let autoOn = adaptParams.bounds.z > 0.5;
    let doReset = adaptParams.bounds.w > 0.5 || adaptState.w < 0.5;

    let prevLuma = select(adaptState.x, avgLuma, doReset);
    let adaptRate = select(speedDown, speedUp, avgLuma > prevLuma);
    let alpha = 1.0 - exp(-dt * adaptRate);
    let nextLuma = select(mix(prevLuma, avgLuma, alpha), avgLuma, doReset);
    // 电影感非线性人眼适配曲线（γ=0.55），避免暗沥青/阴影场景把曝光顶死到上限导致画面泛白
    let desiredExp = clamp(pow(keyVal / max(nextLuma, 0.018), 0.55), minExp, maxExp);
    let outExp = select(1.0, desiredExp, autoOn);

    // 25 点黄金螺旋硬件深度缓冲太阳遮挡率测定（Reverse-Z：天空深度 <= 0.00001）
    let sunDir = normalize(frame.sunDirInt.xyz);
    let sunWorld = frame.cameraPosTime.xyz + sunDir * 500.0;
    let sunClip = frame.viewProj * vec4<f32>(sunWorld, 1.0);
    var rawSunVis = 0.0;
    if (sunClip.w > 0.05 && sunDir.y > -0.04) {
      let sunNdc = sunClip.xyz / sunClip.w;
      let sunUV = vec2<f32>(sunNdc.x * 0.5 + 0.5, 0.5 - sunNdc.y * 0.5);
      if (sunUV.x > -0.22 && sunUV.x < 1.22 && sunUV.y > -0.22 && sunUV.y < 1.22) {
        let fullRes = vec2<i32>(i32(frame.screenParams.x), i32(frame.screenParams.y));
        let aspect = frame.screenParams.x / max(frame.screenParams.y, 1.0);
        let diskR = vec2<f32>(0.022 / aspect, 0.022);
        var skyHits = 0.0;
        var validTaps = 0.0;
        for (var k = 0; k < 25; k = k + 1) {
          let fk = f32(k);
          let r = sqrt((fk + 0.5) / 25.0);
          let ang = fk * 2.39996323;
          let tapUV = sunUV + vec2<f32>(cos(ang), sin(ang)) * (diskR * r);
          if (tapUV.x >= 0.002 && tapUV.x <= 0.998 && tapUV.y >= 0.002 && tapUV.y <= 0.998) {
            let tapPx = clamp(vec2<i32>(tapUV * frame.screenParams.xy), vec2<i32>(0), fullRes - 1);
            let dVal = textureLoad(depthTex, tapPx, 0);
            if (dVal <= 0.000001) {
              skyHits = skyHits + 1.0;
            }
            validTaps = validTaps + 1.0;
          }
        }
        if (validTaps > 0.5) {
          let edgeFade = smoothstep(-0.22, 0.06, sunUV.x) * smoothstep(1.22, 0.94, sunUV.x)
                       * smoothstep(-0.22, 0.06, sunUV.y) * smoothstep(1.22, 0.94, sunUV.y);
          let elevFade = smoothstep(-0.04, 0.06, sunDir.y);
          let rainFade = 1.0 - frame.weatherParams.x * 0.65;
          rawSunVis = (skyHits / validTaps) * edgeFade * elevFade * rainFade;
        }
      }
    }
    let prevSunVis = select(adaptState.z, rawSunVis, doReset);
    let sunAlpha = 1.0 - exp(-dt * 14.0);
    let nextSunVis = mix(prevSunVis, rawSunVis, sunAlpha);

    adaptState = vec4<f32>(nextLuma, outExp, nextSunVis, 1.0);
  }
}
`;

export const COMPOSITE_WGSL = /* wgsl */`
${POST_COMMON}
${WGSL_HASH_UTILS}

struct MotionUniforms {
  prevViewProj: mat4x4<f32>,
  motionParams: vec4<f32>, // x: shutterScale, y: enabled, z: vmDepthCut, w: maxRadiusUV
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(2) @binding(0) var hdrTex: texture_2d<f32>;
@group(2) @binding(1) var fogTex: texture_2d<f32>;
@group(2) @binding(2) var bloomTex: texture_2d<f32>;
@group(2) @binding(3) var streakTex: texture_2d<f32>;
@group(2) @binding(4) var depthTex: texture_depth_2d;
@group(2) @binding(5) var linSamp: sampler;
@group(2) @binding(6) var<uniform> motion: MotionUniforms;
@group(2) @binding(7) var<storage, read> adaptState: vec4<f32>;
@group(2) @binding(8) var<uniform> cineParams: vec4<f32>; // x: autoExpOn, y: sunFlareStr, z: lensDirtStr, w: pad
@group(2) @binding(9) var vmColorTex: texture_2d<f32>;
@group(2) @binding(10) var gtaoTex: texture_2d<f32>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_comp(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}

fn acesFilmicH(x: hv3) -> hv3 {
  return clamp((x * (hf(2.51) * x + hf(0.03))) / (x * (hf(2.43) * x + hf(0.59)) + hf(0.14)), hv3(0.0), hv3(1.0));
}

fn agxDefaultContrastApproxH(x: hv3) -> hv3 {
  let x2 = x * x;
  let x4 = x2 * x2;
  return hf(15.5) * x4 * x2
       - hf(40.14) * x4 * x
       + hf(31.96) * x4
       - hf(6.868) * x2 * x
       + hf(0.4298) * x2
       + hf(0.1191) * x
       - hf(0.00232);
}

fn agxToneMapH(val: hv3, contrastPow: hf, satMul: hf) -> hv3 {
  let agxMat = mat3x3<hf>(
    hv3(0.842479, 0.042328, 0.042376),
    hv3(0.078434, 0.878469, 0.078434),
    hv3(0.079224, 0.079166, 0.879143)
  );
  let agxMatInv = mat3x3<hf>(
    hv3( 1.196879, -0.052897, -0.052972),
    hv3(-0.098021,  1.151903, -0.098043),
    hv3(-0.099030, -0.098961,  1.151074)
  );

  var c = agxMat * max(val, hv3(0.0001));
  c = clamp(log2(c), hv3(-12.4739), hv3(4.0261));
  c = (c - hv3(-12.4739)) * hf(0.060606);
  c = agxDefaultContrastApproxH(c);
  c = agxMatInv * c;

  let luma = dot(c, hv3(0.2126, 0.7152, 0.0722));
  c = pow(max(c, hv3(0.0001)), hv3(contrastPow));
  c = mix(hv3(luma), c, satMul);
  return clamp(c, hv3(0.0), hv3(1.0));
}



// Phase 3: 零贴图程序化电影镜头脏污遮罩（散景水斑 + 镜头微尘环，仅由高光/太阳光晕激发）
fn evalLensDirt(uv: vec2<f32>, aspect: f32) -> f32 {
  let p = vec2<f32>((uv.x - 0.5) * aspect, uv.y - 0.5);
  var dirt = 0.0;
  // 两层不同尺度的干涸水渍/散景斑点
  for (var layerIdx = 0; layerIdx < 2; layerIdx = layerIdx + 1) {
    let sc = select(7.5, 14.0, layerIdx == 1);
    let q = p * sc + vec2<f32>(f32(layerIdx) * 3.7, f32(layerIdx) * 1.9);
    let ip = floor(q);
    let fp = fract(q);
    for (var dy = -1; dy <= 1; dy = dy + 1) {
      for (var dx = -1; dx <= 1; dx = dx + 1) {
        let cell = ip + vec2<f32>(f32(dx), f32(dy));
        let rnd = apeironHash22(cell);
        if (rnd.x > 0.42) {
          let ctr = vec2<f32>(f32(dx), f32(dy)) + (0.18 + 0.64 * rnd);
          let dist = length(fp - ctr);
          let rad = 0.14 + rnd.y * 0.24;
          let spot = smoothstep(rad, rad * 0.35, dist);
          let ring = smoothstep(rad * 0.25, 0.0, abs(dist - rad * 0.78)) * 0.45;
          let w = select(0.52, 0.30, layerIdx == 1) * (rnd.x - 0.42) * 1.65;
          dirt = dirt + (spot * 0.55 + ring) * w;
        }
      }
    }
  }
  let edgeBoost = 0.55 + 0.75 * smoothstep(0.20, 0.88, length(uv - vec2<f32>(0.5)));
  return clamp(dirt * edgeBoost, 0.0, 1.0);
}

// Phase 3: 带硬件深度遮挡测试的太阳光晕 + 6 星芒 + 光轴多片色散鬼影
fn evalSunFlare(uv: vec2<f32>, sunVis: f32, aspect: f32) -> vec3<f32> {
  if (sunVis < 0.005) { return vec3<f32>(0.0); }
  let sunDir = normalize(frame.sunDirInt.xyz);
  let sunWorld = frame.cameraPosTime.xyz + sunDir * 500.0;
  let sunClip = frame.viewProj * vec4<f32>(sunWorld, 1.0);
  if (sunClip.w <= 0.05) { return vec3<f32>(0.0); }
  let sunNdc = sunClip.xyz / sunClip.w;
  let sunUV = vec2<f32>(sunNdc.x * 0.5 + 0.5, 0.5 - sunNdc.y * 0.5);

  let dVec = vec2<f32>((uv.x - sunUV.x) * aspect, uv.y - sunUV.y);
  let d = length(dVec);
  let ang = atan2(dVec.y, dVec.x);

  // 1. 太阳核心软光晕与 6 瓣光圈星芒
  let coreHalo = exp(-d * 4.2) * 0.42 + exp(-d * 14.0) * 0.65;
  let rays = pow(abs(cos(ang * 3.0 + 0.35)), 18.0) * exp(-d * 6.5) * 0.48;
  let anamorphicBar = exp(-abs(dVec.y) * 34.0) * exp(-abs(dVec.x) * 1.9) * 0.24;
  var flare = frame.sunColorFog.rgb * (coreHalo + rays) + vec3<f32>(0.85, 0.92, 1.15) * anamorphicBar;

  // 2. 光轴色散鬼影（沿 sunUV -> 画面中心对称分布）
  let axis = vec2<f32>(0.5, 0.5) - sunUV;
  let ghostPos = array<f32, 4>(0.45, 0.92, 1.48, 2.05);
  let ghostRad = array<f32, 4>(0.055, 0.095, 0.042, 0.145);
  let ghostTint = array<vec3<f32>, 4>(
    vec3<f32>(1.05, 0.72, 0.36),
    vec3<f32>(0.42, 0.85, 0.78),
    vec3<f32>(0.88, 0.52, 0.32),
    vec3<f32>(0.36, 0.58, 0.98)
  );
  for (var gi = 0; gi < 4; gi = gi + 1) {
    let gUV = sunUV + axis * ghostPos[gi];
    let gd = length(vec2<f32>((uv.x - gUV.x) * aspect, uv.y - gUV.y));
    let r = ghostRad[gi];
    let disc = smoothstep(r, r * 0.15, gd) * 0.11;
    let ring = smoothstep(r * 0.28, 0.0, abs(gd - r * 0.86)) * 0.16;
    flare = flare + ghostTint[gi] * (disc + ring);
  }

  return flare * sunVis * clamp(frame.sunDirInt.w * 0.16, 0.25, 1.35);
}

@fragment
fn fs_comp(frag: VSOut) -> @location(0) vec4<f32> {
  let px = vec2<i32>(clamp(frag.pos.xy, vec2<f32>(0.0), frame.screenParams.xy - 1.0));
  let vmRaw = textureLoad(vmColorTex, px, 0);
  let vmRgb = apeironSanitizeColor(vmRaw.rgb, 48.0);
  let vmA = clamp(select(vmRaw.a, 0.0, (bitcast<u32>(vmRaw.a) & 0x7f800000u) == 0x7f800000u), 0.0, 1.0);
  let isFullVM = vmA >= 0.995;

  var bloomCol = vec3<f32>(0.0);
  let bloomEnabled = (frame.cullParams.w & 4u) != 0u;
  if (bloomEnabled) {
    bloomCol = apeironSanitizeColor(textureSampleLevel(bloomTex, linSamp, frag.uv, 0.0).rgb, 24.0);
  }

  var col = vec3<f32>(0.0);
  if (!isFullVM) {
    col = apeironSanitizeColor(textureSampleLevel(hdrTex, linSamp, frag.uv, 0.0).rgb, 48.0);

    // 相机速度矢量运动模糊（在纯净世界 HDR 域执行，零枪模串色渗漏）
    if (motion.motionParams.y > 0.5) {
      let mDepth = textureLoad(depthTex, px, 0);
      let vmDepthCut = motion.motionParams.z;
      if (mDepth > 0.000001 && mDepth < vmDepthCut) {
        let worldP = reconstructWorldPos(frag.uv, mDepth, frame.invViewProj);
        let camDist = length(worldP - frame.cameraPosTime.xyz);
        let vmFade = smoothstep(1.20, 1.75, camDist);
        let prevClip = motion.prevViewProj * vec4<f32>(worldP, 1.0);
        if (prevClip.w > 0.05 && vmFade > 0.01) {
          let prevUV = vec2<f32>(prevClip.x / prevClip.w * 0.5 + 0.5, 0.5 - prevClip.y / prevClip.w * 0.5);
          let rawVel = frag.uv - prevUV;
          let rawLen = length(rawVel);
          if (rawLen > 0.00001 && rawLen < 0.42) {
            var vel = rawVel * motion.motionParams.x * vmFade;
            let velPx = length(vel * frame.screenParams.xy);
            if (velPx >= 0.72) {
              let maxR = motion.motionParams.w;
              let vLen = length(vel);
              vel = vel * min(1.0, maxR / max(vLen, 1e-5));
              let j = interleavedGradientNoise(frag.pos.xy) - 0.5;
              var acc = col;
              var wSum = 1.0;
              let maxScreen = vec2<i32>(i32(frame.screenParams.x) - 1, i32(frame.screenParams.y) - 1);
              for (var i = -3; i <= 3; i = i + 1) {
                if (i == 0) { continue; }
                let t = (f32(i) + j * 0.85) / 3.5;
                let sUV = clamp(frag.uv + vel * t, vec2<f32>(0.002), vec2<f32>(0.998));
                let sPx = clamp(vec2<i32>(sUV * frame.screenParams.xy), vec2<i32>(0), maxScreen);
                let sDepth = textureLoad(depthTex, sPx, 0);
                if (sDepth < vmDepthCut) {
                  let w = 1.0 - abs(t) * 0.35;
                  acc = acc + apeironSanitizeColor(textureSampleLevel(hdrTex, linSamp, sUV, 0.0).rgb, 48.0) * w;
                  wSum = wSum + w;
                }
              }
              col = acc / wSum;
            }
          }
        }
      }
    }

    if ((frame.cullParams.w & 128u) != 0u) {
      let aoDepth = textureLoad(depthTex, px, 0);
      if (aoDepth > 0.000001) {
        let gtao = textureSampleLevel(gtaoTex, linSamp, frag.uv, 0.0).r;
        let directLuma = dot(col, vec3<f32>(0.2126, 0.7152, 0.0722));
        let litFade = smoothstep(0.14, 0.72, directLuma);
        let aoEff = mix(1.0, clamp(gtao, 0.24, 1.0), 0.72 * (1.0 - 0.84 * litFade));
        let coolAO = mix(vec3<f32>(aoEff), vec3<f32>(1.0), vec3<f32>(0.0, 0.03, 0.07));
        col = col * coolAO;
      }
    }

    // 远景体积雾仅作用于世界像素，再由 4x MSAA 预乘 Alpha 平滑覆盖枪模轮廓
    let volEnabled = (frame.cullParams.w & 2u) != 0u;
    if (volEnabled) {
      let fog = textureSampleLevel(fogTex, linSamp, frag.uv, 0.0);
      let fogT = clamp(select(fog.a, 1.0, (bitcast<u32>(fog.a) & 0x7f800000u) == 0x7f800000u), 0.0, 1.0);
      col = col * fogT + apeironSanitizeColor(fog.rgb, 24.0);
    } else {
      let depth = textureLoad(depthTex, px, 0);
      if (depth > 0.000001) {
        let wp = reconstructWorldPos(frag.uv, depth, frame.invViewProj);
        let dist = max(length(wp - frame.cameraPosTime.xyz) - 24.0, 0.0);
        let f = 1.0 - exp(-dist * frame.sunColorFog.w * 0.55);
        let fogCol = vec3<f32>(0.05, 0.09, 0.14);
        col = mix(col, fogCol, clamp(f, 0.0, 0.78));
      }
    }

    var streakCol = vec3<f32>(0.0);
    let streakEnabled = (frame.cullParams.w & 64u) != 0u;
    if (streakEnabled) {
      streakCol = apeironSanitizeColor(textureSampleLevel(streakTex, linSamp, frag.uv, 0.0).rgb, 16.0);
      col = col + streakCol * frame.postParams.w;
    }

    let aspect = frame.screenParams.x / max(frame.screenParams.y, 1.0);
    let sunVis = adaptState.z;
    var flareCol = vec3<f32>(0.0);
    if (cineParams.y > 0.005 && sunVis > 0.005) {
      flareCol = evalSunFlare(frag.uv, sunVis, aspect) * cineParams.y;
      col = col + flareCol;
    }
    if (cineParams.z > 0.005) {
      let dirtTrigger = bloomCol * (frame.postParams.y * 1.45) + flareCol * 1.35 + streakCol * (frame.postParams.w * 0.85);
      let trigEnergy = max(dirtTrigger.r, max(dirtTrigger.g, dirtTrigger.b));
      if (trigEnergy > 0.015) {
        let dirtMask = evalLensDirt(frag.uv, aspect);
        col = col + dirtTrigger * (dirtMask * cineParams.z * 0.85);
      }
    }
  }

  // 4x MSAA 独立预乘 Alpha 视模合成（零背景加载、零 vmDepth 解析、平滑抗锯齿轮廓）
  col = col * (1.0 - vmA) + vmRgb;
  if (bloomEnabled) {
    col = col + bloomCol * (frame.postParams.y * mix(1.0, 0.55, vmA));
  }

  // Phase 3: 人眼自动曝光（与手动镜头曝光平滑乘算）
  let autoExpMul = mix(1.0, clamp(adaptState.y, 0.48, 2.45), clamp(cineParams.x, 0.0, 1.0));
  col = col * (frame.postParams.x * autoExpMul);

  let vigUV = frag.uv * 2.0 - 1.0;
  let vigStr = clamp(frame.gradeParams.z, 0.0, 0.45);
  let vig = 1.0 - dot(vigUV, vigUV) * vigStr;
  col = col * clamp(vig, max(0.55, 1.0 - vigStr * 1.65), 1.0);

  let colH = hv3(apeironSanitizeColor(col, 48.0));
  let useAgX = (frame.cullParams.w & 16u) != 0u;
  let acesMappedH = hv3(pow(max(vec3<f32>(acesFilmicH(colH)), vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)));
  var mappedH: hv3;
  if (useAgX) {
    let agxPowH = hf(clamp(frame.gradeParams.x, 0.85, 1.35));
    let agxSatH = hf(clamp(frame.gradeParams.y, 0.70, 1.45));
    mappedH = mix(acesMappedH, agxToneMapH(colH, agxPowH, agxSatH), hf(clamp(cineParams.w, 0.0, 1.0)));
  } else {
    mappedH = acesMappedH;
  }

  let lumaSrgb = f32(dot(mappedH, hv3(0.299, 0.587, 0.114)));
  return vec4<f32>(vec3<f32>(mappedH), lumaSrgb);
}
`;

export const FXAA_WGSL = /* wgsl */`
${POST_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(2) @binding(0) var ldrTex: texture_2d<f32>;
@group(2) @binding(1) var linSamp: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fxaa(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}

@fragment
fn fs_fxaa(frag: VSOut) -> @location(0) vec4<f32> {
  let rcp = 1.0 / frame.screenParams.xy;
  let center = textureSampleLevel(ldrTex, linSamp, frag.uv, 0.0);
  let fxaaEnabled = (frame.cullParams.w & 8u) != 0u;
  let sharpenGrainOn = (frame.cullParams.w & 32u) != 0u;

  var col = hv3(center.rgb);

  if (fxaaEnabled) {
    let lumaM = hf(center.a);
    let lumaNW = hf(textureSampleLevel(ldrTex, linSamp, frag.uv + vec2<f32>(-rcp.x, -rcp.y), 0.0).a);
    let lumaNE = hf(textureSampleLevel(ldrTex, linSamp, frag.uv + vec2<f32>( rcp.x, -rcp.y), 0.0).a);
    let lumaSW = hf(textureSampleLevel(ldrTex, linSamp, frag.uv + vec2<f32>(-rcp.x,  rcp.y), 0.0).a);
    let lumaSE = hf(textureSampleLevel(ldrTex, linSamp, frag.uv + vec2<f32>( rcp.x,  rcp.y), 0.0).a);

    let lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
    let lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
    let lumaRange = lumaMax - lumaMin;

    if (lumaRange >= max(hf(0.0312), lumaMax * hf(0.125))) {
      var dir = vec2<f32>(
        -f32((lumaNW + lumaNE) - (lumaSW + lumaSE)),
         f32((lumaNW + lumaSW) - (lumaNE + lumaSE))
      );
      let dirReduce = max(f32(lumaNW + lumaNE + lumaSW + lumaSE) * (0.25 * 0.125), 1.0 / 128.0);
      let rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
      dir = clamp(dir * rcpDirMin, vec2<f32>(-8.0), vec2<f32>(8.0)) * rcp;

      let rgbA = hf(0.5) * (
        hv3(textureSampleLevel(ldrTex, linSamp, frag.uv + dir * (1.0 / 3.0 - 0.5), 0.0).rgb) +
        hv3(textureSampleLevel(ldrTex, linSamp, frag.uv + dir * (2.0 / 3.0 - 0.5), 0.0).rgb)
      );
      let rgbB = rgbA * hf(0.5) + hf(0.25) * (
        hv3(textureSampleLevel(ldrTex, linSamp, frag.uv + dir * -0.5, 0.0).rgb) +
        hv3(textureSampleLevel(ldrTex, linSamp, frag.uv + dir *  0.5, 0.0).rgb)
      );
      let lumaB = dot(rgbB, hv3(0.299, 0.587, 0.114));
      col = select(rgbB, rgbA, (lumaB < lumaMin) || (lumaB > lumaMax));
    }
  }

  if (sharpenGrainOn) {
    let nN = hv3(textureSampleLevel(ldrTex, linSamp, frag.uv + vec2<f32>(0.0, -rcp.y), 0.0).rgb);
    let nS = hv3(textureSampleLevel(ldrTex, linSamp, frag.uv + vec2<f32>(0.0,  rcp.y), 0.0).rgb);
    let nW = hv3(textureSampleLevel(ldrTex, linSamp, frag.uv + vec2<f32>(-rcp.x, 0.0), 0.0).rgb);
    let nE = hv3(textureSampleLevel(ldrTex, linSamp, frag.uv + vec2<f32>( rcp.x, 0.0), 0.0).rgb);

    let mn = min(col, min(min(nN, nS), min(nW, nE)));
    let mx = max(col, max(max(nN, nS), max(nW, nE)));
    let contrast = clamp(hv3(1.0) - (mx - mn), hv3(0.0), hv3(1.0));
    let blur4 = (nN + nS + nW + nE) * hf(0.25);
    col = clamp(col + (col - blur4) * (hf(0.26) * contrast), hv3(0.0), hv3(1.0));

    let grainSeed = frag.pos.xy + vec2<f32>(fract(frame.cameraPosTime.w * 24.0) * 193.0, fract(frame.cameraPosTime.w * 17.0) * 97.0);
    let grain = hf((interleavedGradientNoise(grainSeed) - 0.5) * 0.022);
    let lumaWeight = hf(1.0) - abs(dot(col, hv3(0.299, 0.587, 0.114)) - hf(0.45)) * hf(0.6);
    col = col + hv3(grain * lumaWeight);
  } else {
    let dither = hf((interleavedGradientNoise(frag.pos.xy) - 0.5) / 255.0);
    col = col + hv3(dither);
  }

  return vec4<f32>(apeironSanitizeColor(vec3<f32>(col), 1.0), 1.0);
}
`;
