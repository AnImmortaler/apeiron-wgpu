// Generic GPU Instanced Billboard / Velocity-Stretched / Surface-Aligned Particle Shader
// Supports both lit smoke/dust/fire lobes (premultiplied alpha, spherical + billow normal, wisp erosion)
// and HDR additive tracers/sparks/flashes (single-channel R mask).

import { WGSL_FRAME_STRUCTS } from "./common_wgsl.js";

export const FX_PARTICLES_WGSL = /* wgsl */`
${WGSL_FRAME_STRUCTS}

struct FxBatchParams {
  atlasAndPx: vec4<f32>, // xy: cols, rows; z: worldPxAtDist1; w: litFlag (1=lit, 0=add)
  ambLo: vec4<f32>,      // rgb: ambient shadow tint
  ambHi: vec4<f32>,      // rgb: ambient sky tint
  sunTint: vec4<f32>,    // rgb: sun tint
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> params: FxBatchParams;
@group(1) @binding(1) var atlasTex: texture_2d<f32>;
@group(1) @binding(2) var atlasSampler: sampler;

struct VSIn {
  @location(0) quadPos: vec2<f32>,
  @location(1) aPos: vec4<f32>,
  @location(2) aAxis: vec4<f32>,
  @location(3) aCol: vec4<f32>,
  @location(4) aMisc: vec4<f32>,
};

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) col: vec4<f32>,
  @location(2) info: vec4<f32>, // x: age, y: shade/hot, z: litFlag, w: viewDist (-mv.z)
  @location(3) vOff: vec3<f32>,
  @location(4) toCam: vec3<f32>,
  @location(5) vT: vec3<f32>,
  @location(6) vB: vec3<f32>,
  @location(7) mode: f32,
};

@vertex
fn vs_fx_particle(v: VSIn) -> VSOut {
  var out: VSOut;
  let c = v.quadPos;
  let center = v.aPos.xyz;
  let size = v.aPos.w;
  let mode = v.aMisc.y;

  let vm = frame.viewMat;
  let camR = vec3<f32>(vm[0].x, vm[1].x, vm[2].x);
  let camU = vec3<f32>(vm[0].y, vm[1].y, vm[2].y);
  let toCamRaw = frame.cameraPosTime.xyz - center;
  let dist = length(toCamRaw);
  let toCam = toCamRaw / max(dist, 1e-4);

  let sn = sin(v.aAxis.w);
  let cs = cos(v.aAxis.w);
  let rc = vec2<f32>(c.x * cs - c.y * sn, c.x * sn + c.y * cs);

  var off = vec3<f32>(0.0);
  var vT = camR;
  var vB = camU;
  var comp = 1.0;
  let uPx = params.atlasAndPx.z;

  if (mode < 0.5) {
    off = (camR * rc.x + camU * rc.y) * size;
    vT = camR * cs + camU * sn;
    vB = camU * cs - camR * sn;
  } else if (mode < 1.5) {
    let segLen = length(v.aAxis.xyz);
    let d = v.aAxis.xyz / max(segLen, 1e-5);
    let sideRaw = cross(d, toCam);
    let sl = length(sideRaw);
    let side = select(camR, sideRaw / max(sl, 1e-5), sl > 1e-3);
    var w = max(size, dist * uPx * 1.4);
    comp = size / max(w, 1e-5);
    if (v.aMisc.w > 1.5) {
      w = min(w, dist * uPx * v.aMisc.w);
    }
    off = d * (c.x * max(segLen, w)) + side * (c.y * w);
    vT = d;
    vB = side;
  } else {
    let n = normalize(v.aAxis.xyz + vec3<f32>(0.0, 1e-5, 0.0));
    let t = normalize(select(cross(vec3<f32>(0.0, 1.0, 0.0), n), cross(n, vec3<f32>(1.0, 0.0, 0.0)), abs(n.y) > 0.9));
    let b = cross(n, t);
    off = (t * rc.x + b * rc.y) * size;
    vT = t * cs + b * sn;
    vB = b * cs - t * sn;
  }

  let worldPos = center + off;
  let mv = vm * vec4<f32>(worldPos, 1.0);
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);

  let fIdx = floor(v.aMisc.x + 0.5);
  let cols = max(1.0, params.atlasAndPx.x);
  let rows = max(1.0, params.atlasAndPx.y);
  let colIdx = fIdx - floor(fIdx / cols) * cols;
  let rowIdx = floor(fIdx / cols);
  let localUv = c + vec2<f32>(0.5, 0.5);
  out.uv = vec2<f32>((colIdx + localUv.x) / cols, (rowIdx + localUv.y) / rows);
  out.col = vec4<f32>(v.aCol.rgb * comp, v.aCol.a);
  out.info = vec4<f32>(v.aMisc.z, v.aMisc.w, params.atlasAndPx.w, -mv.z);
  out.vOff = off / max(size, 1e-4);
  out.toCam = toCam;
  out.vT = vT;
  out.vB = vB;
  out.mode = mode;
  return out;
}

@fragment
fn fs_fx_particle(inp: VSOut) -> @location(0) vec4<f32> {
  let texS = textureSample(atlasTex, atlasSampler, inp.uv);
  if (inp.info.z > 0.5) {
    let age = inp.info.x;
    let shadeRaw = inp.info.y;
    let er = age * 0.45;
    let edgeW = select(0.6, 0.38, shadeRaw > 1.5);
    var a = smoothstep(er, er + edgeW, texS.a) * inp.col.a;
    a *= smoothstep(0.2, 0.9, inp.info.w);
    if (a < 0.004) {
      discard;
    }
    let V = normalize(inp.toCam);
    let q = inp.vOff * 2.0;
    let r2 = min(dot(q, q), 1.0);
    let Ns = q + V * (sqrt(1.0 - r2) * 0.9 + 0.05);
    let tn = texS.rg * 2.0 - vec2<f32>(1.0, 1.0);
    let Nb = inp.vT * tn.x + inp.vB * tn.y + V * sqrt(max(1.0 - dot(tn, tn), 0.0));
    let N = normalize(Ns * 0.55 + Nb);
    let sunDir = normalize(frame.sunDirInt.xyz);
    let wrap = clamp((dot(N, sunDir) + 0.45) / 1.45, 0.0, 1.0);
    let back = pow(clamp(dot(-V, sunDir), 0.0, 1.0), 5.0);
    let thin = 1.0 - texS.b * smoothstep(0.0, 0.5, a);
    let hot = step(1.5, shadeRaw);
    let shade = shadeRaw - 2.0 * hot;
    let sunL = params.sunTint.rgb * (wrap * wrap * 0.85 + back * (0.15 + 1.3 * thin)) * shade;
    let amb = mix(params.ambLo.rgb, params.ambHi.rgb, N.y * 0.5 + 0.5) * (1.0 - 0.35 * texS.b);
    var col = inp.col.rgb * (amb + sunL);
    if (hot > 0.5) {
      let lump = clamp(dot(tn, vec2<f32>(0.6, 0.8)) * 0.6 + 0.5, 0.0, 1.0);
      let core = texS.b * texS.b * smoothstep(0.15, 0.9, texS.a);
      let fire = inp.col.rgb * (0.10 + 1.7 * core) * (0.45 + 1.1 * lump);
      col = vec3<f32>(0.045, 0.042, 0.04) * (amb + sunL) + fire;
    }
    return vec4<f32>(col * a, a);
  }
  let k = texS.r * texS.a * inp.col.a;
  if (k < 0.002) {
    discard;
  }
  // Surface-aligned additive rings (water splash ripples) stay delicate instead of blowing out to neon white
  let ringAtten = select(1.0, 0.34, inp.mode > 1.5);
  return vec4<f32>(inp.col.rgb * (k * ringAtten), 0.0);
}
`;
