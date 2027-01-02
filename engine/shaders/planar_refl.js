// Step 5B-3 通用水平面镜像反射着色器（Planar Reflection，纯原创引擎模块）
// 利用主相机 viewProj 投影镜像顶点 y' = 2*planeY - y，实现与主画面 1:1 像素对齐的完整倒影（含镜像天空与屏外高空建筑）
import {
  WGSL_FRAME_STRUCTS, WGSL_GLTF_STRUCTS, WGSL_SAFETY_UTILS, WGSL_HASH_UTILS,
} from "./common_wgsl.js";

const PLANAR_COMMON = /* wgsl */`
${WGSL_FRAME_STRUCTS}
${WGSL_GLTF_STRUCTS}
${WGSL_SAFETY_UTILS}
${WGSL_HASH_UTILS}

struct PlanarUniforms {
  planeY: f32,
  strength: f32,
  maxRough: f32,
  pad0: f32,
};

fn plSkyFbm(p: vec2<f32>) -> f32 {
  var v = 0.0;
  var a = 0.5;
  var q = p;
  let rot = mat2x2<f32>(0.80, 0.60, -0.60, 0.80);
  for (var i = 0; i < 4; i = i + 1) {
    v = v + a * apeironValueNoise2(q);
    q = rot * q * 2.03 + vec2<f32>(11.3, 7.9);
    a = a * 0.48;
  }
  return v;
}

fn evalPlanarSky(dir: vec3<f32>, sunDir: vec3<f32>, sunColor: vec3<f32>, time: f32, rainAmt: f32) -> vec3<f32> {
  let d = apeironSafeNorm(dir, vec3<f32>(0.0, 1.0, 0.0));
  let s = apeironSafeNorm(sunDir, vec3<f32>(0.0, 1.0, 0.0));
  let elev = clamp(s.y, -0.18, 1.0);
  let y = clamp(d.y, 0.0, 1.0);

  let sunsetT = smoothstep(0.40, 0.01, elev);
  let nightT = smoothstep(0.05, -0.10, elev);

  var zenithCol = mix(vec3<f32>(0.042, 0.115, 0.26), vec3<f32>(0.030, 0.062, 0.145), sunsetT);
  zenithCol = mix(zenithCol, vec3<f32>(0.024, 0.042, 0.072), rainAmt * 0.55);
  zenithCol = mix(zenithCol, vec3<f32>(0.005, 0.010, 0.024), nightT);

  let sunAzimAlign = clamp(dot(normalize(vec2<f32>(d.x, d.z) + vec2<f32>(1e-4)), normalize(vec2<f32>(s.x, s.z) + vec2<f32>(1e-4))) * 0.5 + 0.5, 0.0, 1.0);
  let dayHor = mix(vec3<f32>(0.16, 0.24, 0.34), vec3<f32>(0.34, 0.44, 0.54), sunAzimAlign);
  let goldenHor = mix(vec3<f32>(0.13, 0.18, 0.25), vec3<f32>(1.15, 0.68, 0.34), pow(sunAzimAlign, 1.8));
  var horizonCol = mix(dayHor, goldenHor, sunsetT);
  horizonCol = mix(horizonCol, horizonCol * vec3<f32>(0.88, 0.91, 0.95), rainAmt * 0.25);
  horizonCol = mix(horizonCol, vec3<f32>(0.016, 0.030, 0.058), nightT);

  var sky = mix(zenithCol, horizonCol, pow(1.0 - y, 3.1));
  let cosTheta = clamp(dot(d, s), 0.0, 1.0);
  let mieWide = pow(cosTheta, 5.5) * mix(0.26, 0.95, sunsetT) * (1.0 - nightT * 0.92);
  let mieTight = pow(cosTheta, 72.0) * 1.65 * (1.0 - nightT * 0.95) * (1.0 - rainAmt * 0.25);
  sky = sky + sunColor * (mieWide + mieTight) * mix(1.0, 0.40, y);

  if (d.y > 0.008) {
    let cloudUV = d.xz / (d.y + 0.14) * vec2<f32>(0.76, 1.05) + vec2<f32>(time * 0.009, time * 0.003);
    let cBase = plSkyFbm(cloudUV);
    let cDetail = plSkyFbm(cloudUV * 2.6 - vec2<f32>(time * 0.014, 0.0));
    let cMix = cBase * 0.66 + cDetail * 0.34;
    let lowCut = mix(0.42, 0.28, rainAmt);
    let density = smoothstep(lowCut, 0.74, cMix);
    let fade = smoothstep(0.008, 0.09, d.y) * smoothstep(0.98, 0.16, d.y);
    let mask = density * fade;

    let cloudDark = mix(vec3<f32>(0.036, 0.052, 0.076), vec3<f32>(0.024, 0.034, 0.050), rainAmt) * (1.0 - nightT * 0.78);
    let coolSilver = vec3<f32>(0.34, 0.41, 0.50);
    let warmGold = sunColor * 1.55;
    let cloudLit = mix(coolSilver, warmGold, pow(sunAzimAlign, 1.6) * (sunsetT * 0.85 + 0.15)) * (1.0 - nightT * 0.86);
    let rimLight = pow(cosTheta, 5.5) * (1.15 - rainAmt * 0.20) * (1.0 - cBase * 0.50);
    let ridge = smoothstep(0.28, 0.72, 1.0 - cDetail);
    let cloudCol = mix(cloudDark, cloudLit, clamp(0.10 + ridge * 0.38 + rimLight, 0.0, 1.0));
    sky = mix(sky, cloudCol, mask * mix(0.72, 0.92, rainAmt));
  }

  if (elev > -0.04) {
    let corona = pow(cosTheta, 48.0) * 0.72 + pow(cosTheta, 220.0) * 0.55;
    sky = sky + sunColor * corona * smoothstep(-0.04, 0.05, elev) * (1.0 - rainAmt * 0.45);
  }
  return apeironSanitizeColor(sky, 24.0);
}
`;

// 单一源码生成器：同时支持 WebGPU 原生 clip-distances（fs_planar_scene 零 discard 恢复硬件 Early-Z）与标准回退
export function buildPlanarSceneWgsl(useClipDist = false) {
  const enClip = useClipDist ? /* wgsl */`enable clip_distances;
` : "";
  const clipField = useClipDist ? /* wgsl */`@builtin(clip_distances) clipDist: array<f32, 1>,` : "";
  const fsInDecl = useClipDist ? /* wgsl */`struct FSIn {
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) vertColor: vec4<f32>,
};` : "";
  const fsType = useClipDist ? /* wgsl */`FSIn` : /* wgsl */`VSOut`;
  const clipHide = useClipDist ? /* wgsl */`hiddenOut.clipDist[0] = -1.0;` : "";
  const clipSet = useClipDist ? /* wgsl */`out.clipDist[0] = wp.y - (planar.planeY + 0.015);` : "";
  const clipDiscard = useClipDist ? "" : /* wgsl */`if (frag.worldPos.y < planar.planeY + 0.015) { discard; }`;

  return /* wgsl */`${enClip}${PLANAR_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> objects: array<ObjectTransform>;
@group(1) @binding(1) var<uniform> planar: PlanarUniforms;
@group(1) @binding(2) var<storage, read> visibleIndices: array<u32>;
@group(1) @binding(3) var<storage, read> jointMatrices: array<mat4x4<f32>>;
@group(1) @binding(4) var<storage, read> skinVerts: array<SkinVertex>;

@group(2) @binding(0) var<uniform> mat: MaterialUniforms;
@group(2) @binding(1) var baseColorTex: texture_2d<f32>;
@group(2) @binding(5) var emissiveTex: texture_2d<f32>;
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
  ${clipField}
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) vertColor: vec4<f32>,
};

${fsInDecl}

@vertex
fn vs_planar_scene(vert: VSIn, @builtin(vertex_index) vertIdx: u32, @builtin(instance_index) instIdx: u32) -> VSOut {
  let obj = objects[visibleIndices[drawCtrl.visibleOffset + instIdx]];
  if (obj.boundingSphere.w <= 0.0) {
    var hiddenOut: VSOut;
    hiddenOut.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    ${clipHide}
    return hiddenOut;
  }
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

  let mirPos = vec3<f32>(wp.x, 2.0 * planar.planeY - wp.y, wp.z);

  var out: VSOut;
  out.clipPos = frame.viewProj * vec4<f32>(mirPos, 1.0);
  ${clipSet}
  out.worldPos = wp;
  out.worldNormal = wn;
  out.uv = vert.uv * mat.uvTransform.zw + mat.uvTransform.xy;
  let instTint = select(vec3<f32>(1.0), vec3<f32>(f32(obj.skinInfo.z & 255u), f32((obj.skinInfo.z >> 8u) & 255u), f32((obj.skinInfo.z >> 16u) & 255u)) * (1.0 / 255.0), (obj.skinInfo.z & 0x01000000u) != 0u);
  var vCol = vec4<f32>(vert.color.rgb * instTint, vert.color.a);
  if (mat.extraParams.w > 0.5 && vert.tangent.x > 0.0) {
    let bph = fract(frame.cameraPosTime.w / max(vert.tangent.x, 0.001) + vert.tangent.y);
    let duty = vert.tangent.z;
    let bk = smoothstep(0.0, 0.06, bph) * (1.0 - smoothstep(duty, duty + 0.12, bph));
    vCol = vec4<f32>(vCol.rgb * (0.02 + 0.98 * bk), vCol.a);
  }
  out.vertColor = vCol;
  return out;
}

fn shadePlanarFragment(frag: ${fsType}, baseSample: vec4<f32>, emSample: vec3<f32>) -> vec4<f32> {
  let baseLin = pow(max(baseSample.rgb, vec3<f32>(0.0)), vec3<f32>(2.2)) * mat.baseColorFactor.rgb * frag.vertColor.rgb;
  let emissive = pow(max(emSample, vec3<f32>(0.0)), vec3<f32>(2.2))
               * mat.emissiveFactorStrength.rgb
               * mat.emissiveFactorStrength.w;

  if (mat.alphaParams.z > 0.5) {
    return vec4<f32>(apeironSanitizeColor(baseLin + emissive, 24.0), 1.0);
  }

  let n = apeironSafeNorm(frag.worldNormal, vec3<f32>(0.0, 1.0, 0.0));
  let L = apeironSafeNorm(frame.sunDirInt.xyz, vec3<f32>(0.0, 1.0, 0.0));
  let ndl = max(dot(n, L), 0.0);
  let sunLit = baseLin * frame.sunColorFog.rgb * frame.sunDirInt.w * ndl * 0.44;
  let skyAmb = baseLin * mix(vec3<f32>(0.045, 0.062, 0.088), vec3<f32>(0.24, 0.31, 0.42), n.y * 0.5 + 0.5) * 0.88;

  var ptLit = vec3<f32>(0.0);
  let lCount = min(frame.cullParams.z, 8u);
  for (var i = 0u; i < lCount; i = i + 1u) {
    let pl = frame.lights[i];
    let toL = pl.posRadius.xyz - frag.worldPos;
    let d = length(toL);
    if (d < pl.posRadius.w) {
      let att = pow(clamp(1.0 - d / pl.posRadius.w, 0.0, 1.0), 2.0) / (1.0 + d * d * 1.05);
      let k = max(dot(n, toL / max(d, 0.2)), 0.0);
      ptLit = ptLit + baseLin * pl.colorInt.rgb * min(pl.colorInt.w, 32.0) * k * att * 0.24;
    }
  }

  var outCol = sunLit + skyAmb + ptLit + emissive;
  let camDist = length(frag.worldPos - frame.cameraPosTime.xyz);
  let fogK = 1.0 - exp(-max(camDist - 12.0, 0.0) * frame.sunColorFog.w * 0.45);
  let fogCol = vec3<f32>(0.055, 0.075, 0.105);
  outCol = mix(outCol, fogCol, clamp(fogK, 0.0, 0.58));
  return vec4<f32>(apeironSanitizeColor(outCol, 24.0), 1.0);
}

@fragment
fn fs_planar_scene(frag: ${fsType}) -> @location(0) vec4<f32> {
  let duv1 = dpdx(frag.uv);
  let duv2 = dpdy(frag.uv);
  let baseSample = textureSampleGrad(baseColorTex, texSampler, frag.uv, duv1, duv2);
  let emPower = (mat.emissiveFactorStrength.r + mat.emissiveFactorStrength.g + mat.emissiveFactorStrength.b) * mat.emissiveFactorStrength.w;
  var emSample = vec3<f32>(0.0);
  if (emPower > 0.0001) {
    emSample = textureSampleGrad(emissiveTex, texSampler, frag.uv, duv1, duv2).rgb;
  }
  ${clipDiscard}
  return shadePlanarFragment(frag, baseSample, emSample);
}

@fragment
fn fs_planar_mask(frag: ${fsType}) -> @location(0) vec4<f32> {
  let duv1 = dpdx(frag.uv);
  let duv2 = dpdy(frag.uv);
  let baseSample = textureSampleGrad(baseColorTex, texSampler, frag.uv, duv1, duv2);
  let emPower = (mat.emissiveFactorStrength.r + mat.emissiveFactorStrength.g + mat.emissiveFactorStrength.b) * mat.emissiveFactorStrength.w;
  var emSample = vec3<f32>(0.0);
  if (emPower > 0.0001) {
    emSample = textureSampleGrad(emissiveTex, texSampler, frag.uv, duv1, duv2).rgb;
  }
  let texSize = vec2<f32>(textureDimensions(baseColorTex));
  let rho2 = max(dot(duv1 * texSize, duv1 * texSize), dot(duv2 * texSize, duv2 * texSize));
  let mip = max(0.0, 0.5 * log2(max(rho2, 1e-6)));
  let effCut = mat.alphaParams.x / (1.0 + min(mip, 4.0) * 0.44);
  ${clipDiscard}
  let alpha = baseSample.a * mat.baseColorFactor.a * frag.vertColor.a;
  if (mat.alphaParams.y > 0.5 && alpha < effCut) {
    discard;
  }
  return shadePlanarFragment(frag, baseSample, emSample);
}
`;
}

export const PLANAR_SKY_WGSL = /* wgsl */`
${PLANAR_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_planar_sky(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = xy;
  return out;
}

@fragment
fn fs_planar_sky(frag: VSOut) -> @location(0) vec4<f32> {
  let clip = vec4<f32>(frag.uv.x, frag.uv.y, 0.001, 1.0);
  let worldH = frame.invViewProj * clip;
  let safeW = select(worldH.w, 1.0, abs(worldH.w) < 1e-6);
  let worldPos = worldH.xyz / safeW;
  let rayDir = apeironSafeNorm(worldPos - frame.cameraPosTime.xyz, vec3<f32>(0.0, 0.0, -1.0));
  let reflDir = apeironSafeNorm(vec3<f32>(rayDir.x, abs(rayDir.y), rayDir.z), vec3<f32>(0.0, 1.0, 0.0));
  let skyRaw = evalPlanarSky(reflDir, frame.sunDirInt.xyz, frame.sunColorFog.rgb, frame.cameraPosTime.w, frame.weatherParams.x);
  let sDir = apeironSafeNorm(frame.sunDirInt.xyz, vec3<f32>(0.0, 1.0, 0.0));
  let azAlign = clamp(dot(normalize(reflDir.xz + vec2<f32>(1e-4)), normalize(sDir.xz + vec2<f32>(1e-4))) * 0.5 + 0.5, 0.0, 1.0);
  let warmBand = exp(-clamp(reflDir.y, 0.0, 1.0) * 5.8) * pow(azAlign, 3.6) * smoothstep(-0.04, 0.08, sDir.y);
  let skyWarm = apeironSanitizeColor(skyRaw + frame.sunColorFog.rgb * vec3<f32>(0.78, 0.64, 0.48) * warmBand * 0.42, 24.0);
  let skySoft = skyWarm / (vec3<f32>(1.0) + skyWarm * 0.42);
  let skyLuma = dot(skySoft, vec3<f32>(0.2126, 0.7152, 0.0722));
  let skyRefl = mix(vec3<f32>(skyLuma * 0.90), skySoft, 0.84) * vec3<f32>(0.92, 0.95, 1.00);
  return vec4<f32>(apeironSanitizeColor(skyRefl, 2.4), 1.0);
}
`;

// 通用单遍 Compute 平面反射 Mipmap 降采样着色器（替代 4 次独立 RenderPass，自带 IEEE-754 防 NaN 净化）
export const PLANAR_MIP_CS_WGSL = /* wgsl */`
${WGSL_SAFETY_UTILS}
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var dstTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cs_planar_mip(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstDims = textureDimensions(dstTex);
  if (gid.x >= dstDims.x || gid.y >= dstDims.y) { return; }
  let srcDims = vec2<i32>(textureDimensions(srcTex));
  let maxSrc = srcDims - vec2<i32>(1);
  let base = vec2<i32>(i32(gid.x) * 2, i32(gid.y) * 2);
  let c0 = hv3(apeironSanitizeColor(textureLoad(srcTex, clamp(base, vec2<i32>(0), maxSrc), 0).rgb, 24.0));
  let c1 = hv3(apeironSanitizeColor(textureLoad(srcTex, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxSrc), 0).rgb, 24.0));
  let c2 = hv3(apeironSanitizeColor(textureLoad(srcTex, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxSrc), 0).rgb, 24.0));
  let c3 = hv3(apeironSanitizeColor(textureLoad(srcTex, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxSrc), 0).rgb, 24.0));
  textureStore(dstTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(vec3<f32>((c0 + c1 + c2 + c3) * hf(0.25)), 1.0));
}
`;
