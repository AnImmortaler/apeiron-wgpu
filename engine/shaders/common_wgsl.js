// APEIRON-WGPU Pure Engine Common Shaders (Zero Game-Specific Assets)
// Includes: MIPMAP_BLIT_WGSL, SKY_ATMOSPHERE_WGSL (Storm Cloud Deck + Golden Break),
//           OCEAN_PREVIEW_WGSL, and EnvZone-Sheltered RAIN_WGSL.

export const MIPMAP_BLIT_WGSL = /* wgsl */`
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_blit(@builtin(vertex_index) vid: u32) -> VSOut {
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
fn fs_blit(frag: VSOut) -> @location(0) vec4<f32> {
  let c = textureSample(srcTex, srcSamp, frag.uv);
  let b = bitcast<vec4<u32>>(c);
  let bad = (b & vec4<u32>(0x7f800000u)) == vec4<u32>(0x7f800000u);
  return clamp(select(c, vec4<f32>(0.0, 0.0, 0.0, 1.0), bad), vec4<f32>(0.0), vec4<f32>(64.0));
}
`;


export const WGSL_FRAME_STRUCTS = /* wgsl */`
struct PointLight {
  posRadius: vec4<f32>,
  colorInt: vec4<f32>,
};

struct FrameUniforms {
  viewProj: mat4x4<f32>,
  invViewProj: mat4x4<f32>,
  viewMat: mat4x4<f32>,
  projMat: mat4x4<f32>,
  cameraPosTime: vec4<f32>,
  sunDirInt: vec4<f32>,
  sunColorFog: vec4<f32>,
  screenParams: vec4<f32>,
  cascadeSplits: vec4<f32>,
  shadowParams: vec4<f32>,
  postParams: vec4<f32>,
  cullParams: vec4<u32>,
  frustum: array<vec4<f32>, 6>,
  cascadeVP: array<mat4x4<f32>, 3>,
  lights: array<PointLight, 8>,
  weatherParams: vec4<f32>,
  ssrParams: vec4<f32>,
  lookParams: vec4<f32>,
  gradeParams: vec4<f32>,
};
`;

export const WGSL_ENV_STRUCTS = /* wgsl */`
struct EnvBox {
  minDim: vec4<f32>,
  maxFeath: vec4<f32>,
  dustParams: vec4<f32>,
};

struct EnvZonesUniforms {
  boxMeta: vec4<u32>,
  boxes: array<EnvBox, 4>,
};
`;

export const WGSL_GLTF_STRUCTS = /* wgsl */`
struct ObjectTransform {
  model: mat4x4<f32>,
  normalMat: mat4x4<f32>,
  boundingSphere: vec4<f32>,
  skinInfo: vec4<u32>,
};

struct SkinVertex {
  joints: vec4<u32>,
  weights: vec4<f32>,
};

struct MaterialUniforms {
  baseColorFactor: vec4<f32>,
  emissiveFactorStrength: vec4<f32>,
  pbrParams: vec4<f32>,
  alphaParams: vec4<f32>,
  uvTransform: vec4<f32>,
  detailParams: vec4<f32>,
  macroParams: vec4<f32>,
  wetParams: vec4<f32>,
  extraParams: vec4<f32>,
};

struct DrawControl {
  visibleOffset: u32,
  cascadeIdx: u32,
  pad0: u32,
  pad1: u32,
};

fn computeCofactor3x3(m: mat4x4<f32>) -> mat3x3<f32> {
  let c0 = m[0].xyz;
  let c1 = m[1].xyz;
  let c2 = m[2].xyz;
  let cof0 = cross(c1, c2);
  let cof1 = cross(c2, c0);
  let cof2 = cross(c0, c1);
  let det = dot(c0, cof0);
  let sgn = select(1.0, -1.0, det < 0.0);
  return mat3x3<f32>(cof0 * sgn, cof1 * sgn, cof2 * sgn);
}
`;

export const WGSL_SAFETY_UTILS = /* wgsl */`
fn apeironSanitizeVec3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let b = bitcast<vec3<u32>>(v);
  let bad = (b & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u);
  return select(v, fallback, bad);
}

fn apeironSanitizeColor(v: vec3<f32>, maxV: f32) -> vec3<f32> {
  return clamp(apeironSanitizeVec3(v, vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(maxV));
}

fn apeironSafeNorm(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let sv = apeironSanitizeVec3(v, fallback);
  let l2 = dot(sv, sv);
  if (l2 > 1e-10) { return sv * inverseSqrt(l2); }
  return fallback;
}
`;

export const WGSL_HASH_UTILS = /* wgsl */`
fn apeironHash11(n: f32) -> f32 {
  var p = fract(n * 0.1031);
  p = p * (p + 33.33);
  p = p * (p + p);
  return fract(p);
}

fn apeironHash21(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  p3 = p3 + dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn apeironHash22(p: vec2<f32>) -> vec2<f32> {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * vec3<f32>(0.1031, 0.1030, 0.0973));
  p3 = p3 + dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

fn apeironValueNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(apeironHash21(i), apeironHash21(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(apeironHash21(i + vec2<f32>(0.0, 1.0)), apeironHash21(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y
  );
}
`;

export const WGSL_OCT_UTILS = /* wgsl */`
fn apeironOctEncode(n: vec3<f32>) -> vec2<f32> {
  let invL1 = 1.0 / max(abs(n.x) + abs(n.y) + abs(n.z), 1e-6);
  var p = n.xz * invL1;
  if (n.y < 0.0) {
    let sx = select(-1.0, 1.0, p.x >= 0.0);
    let sz = select(-1.0, 1.0, p.y >= 0.0);
    p = vec2<f32>((1.0 - abs(p.y)) * sx, (1.0 - abs(p.x)) * sz);
  }
  return p * 0.5 + vec2<f32>(0.5);
}

fn apeironOctDecode(uv: vec2<f32>) -> vec3<f32> {
  let f = uv * 2.0 - vec2<f32>(1.0);
  var n = vec3<f32>(f.x, 1.0 - abs(f.x) - abs(f.y), f.y);
  if (n.y < 0.0) {
    let sx = select(-1.0, 1.0, n.x >= 0.0);
    let sz = select(-1.0, 1.0, n.z >= 0.0);
    let nx = (1.0 - abs(n.z)) * sx;
    let nz = (1.0 - abs(n.x)) * sz;
    n = vec3<f32>(nx, n.y, nz);
  }
  return normalize(n);
}
`;

const SKY_OCEAN_SHARED = /* wgsl */`
${WGSL_FRAME_STRUCTS}
${WGSL_HASH_UTILS}

struct GOut {
  @location(0) hdr: vec4<f32>,
  @location(1) surface: vec4<f32>,
};

fn skyFbm3(p: vec2<f32>) -> f32 {
  var s = 0.0;
  var a = 0.5;
  var q = p;
  let rot = mat2x2<f32>(1.6, 1.2, -1.2, 1.6);
  for (var i = 0; i < 3; i = i + 1) {
    s = s + a * apeironValueNoise2(q);
    q = rot * q + vec2<f32>(17.3, 9.7);
    a = a * 0.5;
  }
  return s / 0.875;
}

fn skyFbm5(p: vec2<f32>) -> f32 {
  var s = 0.0;
  var a = 0.5;
  var q = p;
  let rot = mat2x2<f32>(1.6, 1.2, -1.2, 1.6);
  for (var i = 0; i < 5; i = i + 1) {
    s = s + a * apeironValueNoise2(q);
    q = rot * q + vec2<f32>(17.3, 9.7);
    a = a * 0.5;
  }
  return s / 0.96875;
}

fn skyToSunFactor(d: vec3<f32>, s: vec3<f32>) -> f32 {
  let dxz = normalize(d.xz + vec2<f32>(1e-5, 0.0));
  let sxz = normalize(s.xz + vec2<f32>(1e-5, 0.0));
  return clamp(dot(dxz, sxz) * 0.5 + 0.5, 0.0, 1.0);
}

fn skyHorizonColor(d: vec3<f32>, s: vec3<f32>, uHor: vec3<f32>, uHorAway: vec3<f32>, nightT: f32) -> vec3<f32> {
  let ts = skyToSunFactor(d, s);
  var c = mix(uHorAway, uHorAway * 1.25 + vec3<f32>(0.05, 0.03, 0.02) * (1.0 - nightT), smoothstep(0.2, 0.75, ts));
  c = mix(c, uHor * vec3<f32>(1.38, 1.15, 0.92), pow(ts, 6.0) * (1.0 - nightT * 0.82));
  c = mix(c, vec3<f32>(1.0, 0.62, 0.28) * (1.65 * (1.0 - nightT)), pow(ts, 28.0));
  return c;
}

// Procedural Storm Harbour Sky (low-angle golden horizon break + rolling slate cloud deck)
fn evalSkyRadiance(dir: vec3<f32>, sunDir: vec3<f32>, sunColor: vec3<f32>, time: f32, rainAmt: f32, includeDetails: bool) -> vec3<f32> {
  let d = normalize(dir);
  let s = normalize(sunDir);
  let elev = clamp(s.y, -0.18, 1.0);
  let h = clamp(d.y, 0.0, 1.0);
  let mu = clamp(dot(d, s), -1.0, 1.0);
  let sPos = max(mu, 0.0);
  let ts = skyToSunFactor(d, s);

  let nightT = smoothstep(0.04, -0.028, elev);
  let clearT = clamp(1.0 - smoothstep(0.05, 0.55, rainAmt), 0.0, 1.0) * smoothstep(0.04, 0.26, elev);
  let uHorAwayBase = mix(vec3<f32>(0.16, 0.22, 0.30), vec3<f32>(0.22, 0.36, 0.56), clearT);
  let uHorAway = mix(uHorAwayBase, vec3<f32>(0.016, 0.028, 0.052), nightT);
  let uHorBase = mix(vec3<f32>(0.95, 0.55, 0.28), vec3<f32>(0.54, 0.68, 0.84), clearT);
  let uHor = mix(uHorBase, vec3<f32>(0.028, 0.046, 0.082), nightT);
  let uSunCol = mix(sunColor, vec3<f32>(0.12, 0.18, 0.32), nightT);

  // ---- clear sky behind / below the deck ----
  let hc = skyHorizonColor(d, s, uHor, uHorAway, nightT);
  let midStorm = mix(vec3<f32>(0.15, 0.24, 0.36), vec3<f32>(0.72, 0.50, 0.34), pow(ts, 3.0) * (1.0 - nightT * 0.85));
  let midClear = mix(vec3<f32>(0.12, 0.28, 0.56), vec3<f32>(0.34, 0.52, 0.76), pow(ts, 2.0));
  let midC = mix(midStorm, midClear, clearT);
  var clearC = mix(hc, midC, smoothstep(0.0, 0.17, h));
  let zenDay = mix(vec3<f32>(0.085, 0.145, 0.24), vec3<f32>(0.042, 0.130, 0.34), clearT);
  let zenCol = mix(zenDay, vec3<f32>(0.012, 0.020, 0.038), nightT);
  clearC = mix(clearC, zenCol, smoothstep(0.10, 0.50, h));

  // aureole (Mie glow round the sun)
  let mieScale = select(0.55, 1.0, includeDetails) * (1.0 - nightT * 0.92);
  clearC = clearC + uSunCol * vec3<f32>(1.0, 0.86, 0.68) * (
    pow(sPos, 7.0) * 0.14 +
    pow(sPos, 44.0) * 0.36 * mieScale +
    pow(sPos, 480.0) * 1.35 * mieScale +
    pow(sPos, 5200.0) * 7.5 * mieScale
  );

  var col = clearC;

  // ---- cloud deck (exact H6 formula) ----
  if (includeDetails && d.y > -0.02) {
    let cuv = d.xz / (h + 0.10) * vec2<f32>(0.62, 0.95);
    let wind = vec2<f32>(-0.012, 0.004) * time;
    let q = cuv + wind;
    let warp = skyFbm3(q * 0.45 + vec2<f32>(7.1, 7.1));
    let qq = q + (warp - 0.5) * 1.3;
    var dens = skyFbm5(qq);
    let ridg = 1.0 - abs(2.0 * skyFbm3(qq * 3.1 + vec2<f32>(5.0, 5.0)) - 1.0);
    dens = dens * 0.86 + (ridg - 0.6) * 0.16 * smoothstep(0.03, 0.25, h);
    let big = apeironValueNoise2(q * 0.19 + vec2<f32>(3.7, 3.7));
    let body = dens * 0.74 + big * 0.36;
    var cov = smoothstep(mix(0.31, 0.46, clearT), mix(0.50, 0.70, clearT), body);

    let edge = mix(mix(0.030, 0.065, clearT), mix(0.28, 0.14, clearT), pow(ts, 1.55));
    let rag = (apeironValueNoise2(q * 0.9 + vec2<f32>(11.0, 11.0)) - 0.5) * 0.22 + (dens - 0.5) * 0.14 + (big - 0.5) * 0.10;
    let deck = smoothstep(edge - 0.06, edge + 0.16, h + rag * (0.45 + ts * 0.75));
    let organicCov = cov * deck;
    let rim = organicCov * (1.0 - organicCov) * 3.2;

    let sunBreak = pow(sPos, 10.0) * smoothstep(0.68, 0.22, dens);
    cov = organicCov * (1.0 - 0.55 * sunBreak);

    let scud = smoothstep(0.55, 0.85, skyFbm3(q * vec2<f32>(0.55, 1.9) + vec2<f32>(31.0, 31.0)))
             * (1.0 - deck) * smoothstep(0.02, 0.10, h) * 0.50 * (1.0 - 0.75 * pow(sPos, 8.0)) * (1.0 - clearT * 0.65);

    let sd = normalize(s.xz + vec2<f32>(1e-5, 0.0));
    let densS = skyFbm5(qq + sd * 0.22);
    let relief = clamp((dens - densS) * 4.5 + 0.5, 0.0, 1.0);
    let thick = smoothstep(0.40, 0.72, body);

    let stormDark = mix(vec3<f32>(0.055, 0.078, 0.112), vec3<f32>(0.026, 0.038, 0.058), thick);
    let stormLit = mix(vec3<f32>(0.34, 0.41, 0.50), uSunCol * 1.45, pow(ts, 1.6) * 0.78);
    let stormRidge = clamp(0.18 + relief * relief * 0.62 + (1.0 - thick) * 0.28, 0.0, 1.0);
    let stormCool = mix(stormDark, stormLit, stormRidge);
    let fairCool = mix(vec3<f32>(0.94, 0.96, 1.00), vec3<f32>(0.36, 0.45, 0.58), thick) * (0.58 + 0.62 * relief);
    var cool = mix(stormCool, fairCool, clearT) * (1.0 - nightT * 0.88);
    cool = cool + vec3<f32>(0.035, 0.055, 0.085) * pow(1.0 - thick, 2.5) * (1.0 - nightT * 0.86);

    let nearSun = pow(ts, 3.2) * exp(-max(h - edge, 0.0) * 3.4) * 0.96 + pow(sPos, 5.5) * 0.88;
    var warm = (uHor * vec3<f32>(1.25, 0.68, 0.38)) * nearSun * (0.08 + 1.15 * pow(relief, 2.2));
    warm = warm + uSunCol * rim * pow(ts, 2.8) * (0.35 + 0.85 * pow(sPos, 5.0));
    var cloudC = cool + warm * (1.0 - nightT) * (1.0 - clearT * 0.55);
    cloudC = mix(cloudC, hc * 0.36 + cloudC * 0.64, exp(-h * 12.0));

    col = mix(clearC, cloudC, cov * mix(0.92, 0.86, clearT));
    let scudC = mix(vec3<f32>(0.06, 0.08, 0.11), uHor * 1.15, pow(ts, 3.0) * (1.0 - nightT)) + uSunCol * pow(sPos, 24.0) * (1.2 * (1.0 - nightT));
    col = mix(col, scudC, scud);
    col = col / (vec3<f32>(1.0) + col * 0.16);

    if (elev > -0.04) {
      let veil = (1.0 - cov * 0.76) * (1.0 - scud * 0.55);
      let elevVis = smoothstep(-0.04, 0.04, elev);
      let disk = smoothstep(0.99968, 0.99990, mu);
      let corona = (pow(sPos, 64.0) * 0.85 + pow(sPos, 360.0) * 2.4) * (1.0 - rainAmt * 0.35);
      col = col + uSunCol * (disk * 24.0 * veil + corona * (0.35 + 0.65 * veil)) * elevVis;
    }
  }

  if (d.y < 0.0) {
    let tDown = clamp(-d.y * 5.0, 0.0, 1.0);
    var low = uHorAway * 0.42;
    low = low + uHor * 0.55 * pow(ts, 6.0) * exp(d.y * 7.0);
    col = mix(hc + uSunCol * pow(sPos, 48.0) * 1.5, low, smoothstep(0.0, 1.0, tDown));
  }
  let cb = bitcast<vec3<u32>>(col);
  let badC = (cb & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u);
  return clamp(select(col, vec3<f32>(0.0), badC), vec3<f32>(0.0), vec3<f32>(64.0));
}
`;

export const SKY_ATMOSPHERE_WGSL = /* wgsl */`
${SKY_OCEAN_SHARED}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_sky(@builtin(vertex_index) vid: u32) -> VSOut {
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
fn fs_sky(frag: VSOut) -> GOut {
  let clip = vec4<f32>(frag.uv.x, frag.uv.y, 0.001, 1.0);
  let worldH = frame.invViewProj * clip;
  let worldPos = worldH.xyz / worldH.w;
  let rayDir = normalize(worldPos - frame.cameraPosTime.xyz);

  let sky = evalSkyRadiance(rayDir, frame.sunDirInt.xyz, frame.sunColorFog.rgb, frame.cameraPosTime.w, frame.weatherParams.x, true);
  var out: GOut;
  out.hdr = vec4<f32>(sky, 1.0);
  out.surface = vec4<f32>(0.5, 1.0, 0.5, 1.0);
  return out;
}
`;

export const RAIN_WGSL = /* wgsl */`
${WGSL_FRAME_STRUCTS}
${WGSL_ENV_STRUCTS}
${WGSL_HASH_UTILS}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> envZones: EnvZonesUniforms;

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) rainColor: vec3<f32>,
  @location(2) rainAlpha: f32,
};



@vertex
fn vs_rain(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VSOut {
  var qPos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0,  1.0), vec2<f32>(-1.0,  1.0)
  );
  let corner = qPos[vid];
  let rainAmt = frame.weatherParams.x;
  let fid = f32(iid);

  let rx = apeironHash11(fid * 1.13 + 0.7);
  let ry = apeironHash11(fid * 2.41 + 3.1);
  let rz = apeironHash11(fid * 3.77 + 9.2);
  let rSpd = apeironHash11(fid * 5.19 + 1.9);

  let boxSize = vec3<f32>(44.0, 24.0, 44.0);
  let t = frame.cameraPosTime.w;
  let fallSpeed = 16.5 + rSpd * 7.5;
  let windVel = vec3<f32>(-3.4, -fallSpeed, -1.8);

  let basePos = vec3<f32>(rx, ry, rz) * boxSize + windVel * t;
  let camPos = frame.cameraPosTime.xyz;
  let rel = (fract((basePos - camPos) / boxSize + 0.5) - 0.5) * boxSize;
  let worldCenter = camPos + rel;

  var sheltered = 0.0;
  let boxCnt = min(envZones.boxMeta.x, 4u);
  if ((envZones.boxMeta.y & 1u) != 0u) {
    for (var bi = 0u; bi < boxCnt; bi = bi + 1u) {
      let bx = envZones.boxes[bi];
      if (bx.dustParams.w > 0.5 && bx.dustParams.z > 0.5) {
        if (worldCenter.x > bx.minDim.x && worldCenter.x < bx.maxFeath.x &&
            worldCenter.y > bx.minDim.y && worldCenter.y < bx.maxFeath.y + 0.35 &&
            worldCenter.z > bx.minDim.z && worldCenter.z < bx.maxFeath.z) {
          sheltered = 1.0;
        }
      }
    }
  }

  let distCam = length(rel);
  let nearFade = smoothstep(1.5, 4.0, distCam);
  let farFade = smoothstep(22.0, 10.0, distCam);
  let heightFade = smoothstep(-0.2, 1.5, worldCenter.y);

  let velDir = normalize(windVel);
  let toCam = normalize(camPos - worldCenter);
  var side = cross(toCam, velDir);
  let sideLen = length(side);
  if (sideLen < 0.001) {
    side = vec3<f32>(1.0, 0.0, 0.0);
  } else {
    side = side / sideLen;
  }

  let streakLen = (0.34 + rSpd * 0.36) * (0.72 + 0.28 * rainAmt);
  let streakWidth = 0.0052 + rSpd * 0.0040;
  let worldPos = worldCenter + side * (corner.x * streakWidth) + velDir * (corner.y * streakLen);

  let sunDir = normalize(frame.sunDirInt.xyz);
  let sunScatter = pow(max(dot(-toCam, sunDir), 0.0), 3.2) * 0.85 + 0.30;
  let dayLift = smoothstep(-0.08, 0.14, sunDir.y);
  let baseMist = mix(vec3<f32>(0.30, 0.38, 0.48), vec3<f32>(0.72, 0.78, 0.86), dayLift);
  var col = baseMist + frame.sunColorFog.rgb * (frame.sunDirInt.w * 0.14 * sunScatter);

  let lCount = min(frame.cullParams.z, 8u);
  for (var i = 0u; i < lCount; i = i + 1u) {
    let pl = frame.lights[i];
    let toL = pl.posRadius.xyz - worldCenter;
    let d2 = dot(toL, toL);
    let rad = pl.posRadius.w * 0.95;
    if (d2 < rad * rad) {
      let d = sqrt(d2);
      let att = pow(clamp(1.0 - d / rad, 0.0, 1.0), 2.0) * (1.0 / (1.0 + d2 * 0.07));
      col = col + pl.colorInt.rgb * pl.colorInt.w * att * 0.55;
    }
  }

  var out: VSOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = corner * 0.5 + 0.5;
  out.rainColor = col;
  out.rainAlpha = nearFade * farFade * heightFade * rainAmt * (0.12 + 0.18 * rSpd) * (1.0 - sheltered);
  return out;
}

@fragment
fn fs_rain(frag: VSOut) -> @location(0) vec4<f32> {
  let radial = 1.0 - abs(frag.uv.x * 2.0 - 1.0);
  let lengthwise = smoothstep(0.0, 0.28, frag.uv.y) * smoothstep(1.0, 0.35, frag.uv.y);
  let a = radial * radial * lengthwise * frag.rainAlpha;
  if (a < 0.004) {
    discard;
  }
  return vec4<f32>(frag.rainColor, a);
}
`;

// ============================================================================
// 通用地面雨滴溅射水花与细密涟漪环（自动受 EnvZones 遮雨盒剔除，仅室外生效）
// ============================================================================
export const RAIN_SPLASH_WGSL = /* wgsl */`
${WGSL_FRAME_STRUCTS}
${WGSL_ENV_STRUCTS}
${WGSL_HASH_UTILS}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> envZones: EnvZonesUniforms;

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) splashCol: vec3<f32>,
  @location(2) splashInfo: vec2<f32>,
};



@vertex
fn vs_rain_splash(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VSOut {
  var qPos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0)
  );
  let corner = qPos[vid];
  let rainAmt = frame.weatherParams.x;
  let fid = f32(iid);
  let t = frame.cameraPosTime.w;
  let rate = 2.8 + apeironHash11(fid * 3.17 + 1.3) * 2.2;
  let cycle = floor(t * rate + apeironHash11(fid * 7.41 + 2.9) * 10.0);
  let phase = fract(t * rate + apeironHash11(fid * 7.41 + 2.9) * 10.0);

  let rx = apeironHash11(fid * 1.73 + cycle * 13.1) - 0.5;
  let rz = apeironHash11(fid * 2.89 + cycle * 19.7) - 0.5;
  let camPos = frame.cameraPosTime.xyz;
  let span = 20.0;
  let center = vec3<f32>(camPos.x + rx * span, frame.weatherParams.z + 0.012, camPos.z + rz * span);

  var sheltered = 0.0;
  let boxCnt = min(envZones.boxMeta.x, 4u);
  if ((envZones.boxMeta.y & 1u) != 0u) {
    for (var bi = 0u; bi < boxCnt; bi = bi + 1u) {
      let bx = envZones.boxes[bi];
      if (bx.dustParams.w > 0.5 && bx.dustParams.z > 0.5) {
        if (center.x > bx.minDim.x - 0.3 && center.x < bx.maxFeath.x + 0.3 &&
            center.y > bx.minDim.y - 0.5 && center.y < bx.maxFeath.y + 0.4 &&
            center.z > bx.minDim.z - 0.3 && center.z < bx.maxFeath.z + 0.3) {
          sheltered = 1.0;
        }
      }
    }
  }

  let distCam = length(center - camPos);
  let fade = smoothstep(1.1, 2.6, distCam) * smoothstep(11.5, 4.2, distCam) * (1.0 - sheltered);
  let rad = (0.014 + 0.044 * phase) * (0.75 + 0.45 * apeironHash11(fid * 5.3 + cycle));

  let isCrown = (iid % 2u) == 0u;
  var worldPos: vec3<f32>;
  if (isCrown) {
    let toCam = normalize(vec3<f32>(camPos.x - center.x, 0.0, camPos.z - center.z) + vec3<f32>(1e-4, 0.0, 0.0));
    let right = vec3<f32>(-toCam.z, 0.0, toCam.x);
    let crownH = 0.028 * sin(phase * 3.14159) + 0.005;
    worldPos = center + right * (corner.x * rad * 0.70) + vec3<f32>(0.0, (corner.y * 0.5 + 0.5) * crownH, 0.0);
  } else {
    worldPos = center + vec3<f32>(corner.x * rad, 0.0, corner.y * rad);
  }

  let sunDir = normalize(frame.sunDirInt.xyz);
  let dayLift = smoothstep(-0.08, 0.14, sunDir.y);
  let baseCol = mix(vec3<f32>(0.22, 0.28, 0.36), vec3<f32>(0.52, 0.56, 0.62), dayLift) + frame.sunColorFog.rgb * (frame.sunDirInt.w * 0.045);
  let alphaPeak = select(0.16, 0.22, isCrown);
  var out: VSOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = corner;
  out.splashCol = baseCol;
  out.splashInfo = vec2<f32>(select(phase, -phase - 0.01, isCrown), fade * rainAmt * (1.0 - phase) * (1.0 - phase) * smoothstep(0.0, 0.10, phase) * alphaPeak);
  return out;
}

@fragment
fn fs_rain_splash(frag: VSOut) -> @location(0) vec4<f32> {
  if (frag.splashInfo.y < 0.003) { discard; }
  var mask = 0.0;
  if (frag.splashInfo.x < 0.0) {
    let x = frag.uv.x;
    let y = frag.uv.y * 0.5 + 0.5;
    let arc = abs(y - (1.0 - x * x * 0.90) * 0.68);
    let spray = smoothstep(0.24, 0.02, arc) * smoothstep(0.0, 0.22, y) * (1.0 - abs(x));
    mask = spray * 0.85;
  } else {
    let r = length(frag.uv);
    let ringR = 0.22 + frag.splashInfo.x * 0.68;
    mask = smoothstep(0.068, 0.010, abs(r - ringR)) * smoothstep(1.0, 0.82, r);
  }
  let a = mask * frag.splashInfo.y;
  if (a < 0.003) { discard; }
  return vec4<f32>(frag.splashCol, a);
}
`;

// ============================================================================
// 通用实时双层八面体 PMREM 环境光预过滤着色器（与 SKY_OCEAN_SHARED 同文件，零跨文件宏依赖）
// Layer 0: 室外真实云层与霞光天空 + 阴天大气补光 + 湿润地面回弹
// Layer 1: 室内工业建筑天窗冷天光 + 顶棚钢架 + 暖色工矿灯 + 混凝土地面回弹
// ============================================================================


export const PMREM_BAKE_WGSL = /* wgsl */`
${SKY_OCEAN_SHARED}
${WGSL_OCT_UTILS}

struct PmremBakeParams {
  cfg: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> bake: PmremBakeParams;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_pmrem(@builtin(vertex_index) vid: u32) -> VSOut {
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
fn fs_pmrem_bake(frag: VSOut) -> @location(0) vec4<f32> {
  let dir = apeironOctDecode(frag.uv);
  let sunDir = normalize(frame.sunDirInt.xyz);
  let sunCol = frame.sunColorFog.rgb;
  let rainAmt = frame.weatherParams.x;
  let dayT = smoothstep(-0.10, 0.12, sunDir.y);

  if (bake.cfg.x < 0.5) {
    // IBL 烘焙不写入 65x 针尖太阳圆盘（太阳直射已由 evalDirectPBR 计算），但保留丰富明暗天空对比供金属与湿面反射
    var col = evalSkyRadiance(dir, sunDir, sunCol, bake.cfg.z, rainAmt, false);
    col = col + vec3<f32>(0.038, 0.056, 0.084) * dayT * smoothstep(-0.08, 0.65, dir.y);
    if (dir.y < 0.0) {
      let gnd = mix(vec3<f32>(0.052, 0.064, 0.082), vec3<f32>(0.022, 0.028, 0.038), clamp(-dir.y * 2.4, 0.0, 1.0)) * (0.20 + 0.80 * dayT);
      let horizonBand = exp(dir.y * 6.5);
      col = mix(gnd, col * 0.42, horizonBand);
    }
    let softCol = col / (vec3<f32>(1.0) + col * 0.14);
    return vec4<f32>(min(softCol, vec3<f32>(4.8)), 1.0);
  }

  let up = max(dir.y, 0.0);
  let down = max(-dir.y, 0.0);
  var col = mix(vec3<f32>(0.068, 0.082, 0.104), vec3<f32>(0.040, 0.050, 0.064), up);
  col = mix(col, vec3<f32>(0.052, 0.058, 0.068), down);

  if (dir.y > 0.25) {
    let proj = dir.xz / max(dir.y, 0.25);
    let cell = fract(proj * vec2<f32>(0.55, 0.38) + vec2<f32>(0.5));
    let winX = smoothstep(0.18, 0.24, cell.x) * smoothstep(0.82, 0.76, cell.x);
    let winZ = smoothstep(0.28, 0.34, cell.y) * smoothstep(0.72, 0.66, cell.y);
    let skylight = winX * winZ * smoothstep(0.25, 0.55, dir.y);
    col = col + vec3<f32>(0.58, 0.72, 0.88) * (skylight * 2.1);

    let lampCell = fract(proj * vec2<f32>(0.42, 0.42));
    let lampD = length(lampCell - vec2<f32>(0.5));
    let lamp = smoothstep(0.12, 0.03, lampD) * smoothstep(0.35, 0.70, dir.y);
    col = col + vec3<f32>(1.25, 0.86, 0.46) * (lamp * 1.55);
  }

  let doorDir = normalize(vec3<f32>(0.85, 0.06, 0.52));
  let doorGlow = pow(max(dot(dir, doorDir), 0.0), 5.0) * (1.0 - abs(dir.y));
  col = col + mix(vec3<f32>(0.26, 0.34, 0.44), sunCol * 0.48, 0.55) * (doorGlow * 0.90);
  return vec4<f32>(min(col, vec3<f32>(10.0)), 1.0);
}
`;

export const PMREM_PREFILTER_WGSL = /* wgsl */`
${WGSL_OCT_UTILS}

struct PmremFilterParams {
  cfg: vec4<f32>,
};

@group(0) @binding(0) var<uniform> flt: PmremFilterParams;
@group(0) @binding(1) var srcEnv: texture_2d_array<f32>;
@group(0) @binding(2) var linSamp: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_pmrem(@builtin(vertex_index) vid: u32) -> VSOut {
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

fn radicalInverseVdC(bitsIn: u32) -> f32 {
  var bits = (bitsIn << 16u) | (bitsIn >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}

@fragment
fn fs_pmrem_prefilter(frag: VSOut) -> @location(0) vec4<f32> {
  let N = apeironOctDecode(frag.uv);
  let upRef = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(N.y) < 0.96);
  let T = normalize(cross(upRef, N));
  let B = cross(N, T);
  let rough = clamp(flt.cfg.y, 0.06, 1.0);
  let a = rough * rough;
  let a2 = a * a;
  let layerIdx = i32(flt.cfg.x + 0.5);

  var acc = vec3<f32>(0.0);
  var wSum = 0.0;
  let count = 40u;
  for (var i = 0u; i < count; i = i + 1u) {
    let xi = vec2<f32>(f32(i) / f32(count), radicalInverseVdC(i));
    let phi = 6.28318530718 * xi.x;
    var cosTheta: f32;
    if (rough >= 0.94) {
      cosTheta = sqrt(max(1.0 - xi.y, 0.0));
    } else {
      cosTheta = sqrt(max((1.0 - xi.y) / (1.0 + (a2 - 1.0) * xi.y), 0.0));
    }
    let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
    let localH = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
    let H = normalize(T * localH.x + B * localH.y + N * localH.z);
    let sampleDir = select(normalize(2.0 * dot(N, H) * H - N), H, rough >= 0.94);
    let w = max(dot(N, sampleDir), 0.0);
    if (w > 0.0001) {
      let sUV = apeironOctEncode(sampleDir);
      let c = textureSampleLevel(srcEnv, linSamp, sUV, layerIdx, 0.0).rgb;
      acc = acc + c * w;
      wSum = wSum + w;
    }
  }
  let outP = acc / max(wSum, 1e-4);
  let pb = bitcast<vec3<u32>>(outP);
  let badP = (pb & vec3<u32>(0x7f800000u)) == vec3<u32>(0x7f800000u);
  return vec4<f32>(clamp(select(outP, vec3<f32>(0.0), badP), vec3<f32>(0.0), vec3<f32>(16.0)), 1.0);
}
`;

export const DEPTH_RESOLVE_WGSL = /* wgsl */`
@group(0) @binding(0) var msDepthTex: texture_depth_multisampled_2d;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
};

@vertex
fn vs_depth_resolve(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out: VSOut;
  out.pos = vec4<f32>(p[vid], 0.0, 1.0);
  return out;
}

@fragment
fn fs_depth_resolve(frag: VSOut) -> @builtin(frag_depth) f32 {
  let dims = vec2<i32>(textureDimensions(msDepthTex));
  let px = clamp(vec2<i32>(frag.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let d0 = textureLoad(msDepthTex, px, 0);
  let d1 = textureLoad(msDepthTex, px, 1);
  let d2 = textureLoad(msDepthTex, px, 2);
  let d3 = textureLoad(msDepthTex, px, 3);
  return max(max(d0, d1), max(d2, d3));
}
`;

// 通用保守 Reverse-Z Hi-Z 深度金字塔构建着色器（r32float 最小深度降采样，零扩展依赖）
export const HIZ_BUILD_WGSL = /* wgsl */`
@group(0) @binding(0) var srcDepthTex: texture_depth_2d;
@group(0) @binding(1) var dstHizTex: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn cs_hiz_depth(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstDims = textureDimensions(dstHizTex);
  if (gid.x >= dstDims.x || gid.y >= dstDims.y) { return; }
  let srcDims = vec2<i32>(textureDimensions(srcDepthTex));
  let maxSrc = srcDims - vec2<i32>(1);
  let base = vec2<i32>(i32(gid.x) * 2, i32(gid.y) * 2);
  let d0 = textureLoad(srcDepthTex, clamp(base, vec2<i32>(0), maxSrc), 0);
  let d1 = textureLoad(srcDepthTex, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxSrc), 0);
  let d2 = textureLoad(srcDepthTex, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxSrc), 0);
  let d3 = textureLoad(srcDepthTex, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxSrc), 0);
  textureStore(dstHizTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(min(min(d0, d1), min(d2, d3)), 0.0, 0.0, 1.0));
}
`;

export const HIZ_MIP_WGSL = /* wgsl */`
@group(0) @binding(0) var srcHizTex: texture_2d<f32>;
@group(0) @binding(1) var dstHizTex: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn cs_hiz_mip(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstDims = textureDimensions(dstHizTex);
  if (gid.x >= dstDims.x || gid.y >= dstDims.y) { return; }
  let srcDims = vec2<i32>(textureDimensions(srcHizTex));
  let maxSrc = srcDims - vec2<i32>(1);
  let base = vec2<i32>(i32(gid.x) * 2, i32(gid.y) * 2);
  let d0 = textureLoad(srcHizTex, clamp(base, vec2<i32>(0), maxSrc), 0).r;
  let d1 = textureLoad(srcHizTex, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxSrc), 0).r;
  let d2 = textureLoad(srcHizTex, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxSrc), 0).r;
  let d3 = textureLoad(srcHizTex, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxSrc), 0).r;
  textureStore(dstHizTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(min(min(d0, d1), min(d2, d3)), 0.0, 0.0, 1.0));
}
`;
