// APEIRON-WGPU Pure WebGPU Texture Baker Shaders (Sobel Height-to-Normal)

const BAKER_QUAD_VS = /*wgsl*/`
struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};
@vertex fn vs_quad(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}
`;

export const NORMAL_WGSL = /*wgsl*/`
${BAKER_QUAD_VS}
@group(0) @binding(0) var<uniform> uParams: vec4<f32>;
@group(0) @binding(1) var tH: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
fn sampleH(uv: vec2<f32>) -> f32 {
  let t = textureSampleLevel(tH, samp, uv, 0.0);
  return t.r + t.g / 255.0;
}
@fragment fn fs_normal(frag: VSOut) -> @location(0) vec4<f32> {
  let e = vec2<f32>(uParams.z, 0.0);
  let l = sampleH(frag.uv - e.xy);
  let r = sampleH(frag.uv + e.xy);
  let d = sampleH(frag.uv - e.yx);
  let u = sampleH(frag.uv + e.yx);
  let ld = sampleH(frag.uv - e.xx);
  let rd = sampleH(frag.uv + vec2<f32>(e.x, -e.x));
  let lu = sampleH(frag.uv + vec2<f32>(-e.x, e.x));
  let ru = sampleH(frag.uv + e.xx);
  let gx = (r - l) * 0.5 + (ru + rd - lu - ld) * 0.25;
  let gy = (u - d) * 0.5 + (ru + lu - rd - ld) * 0.25;
  let n = normalize(vec3<f32>(-gx * uParams.x, -gy * uParams.y, 1.0));
  return vec4<f32>(n * 0.5 + vec3<f32>(0.5), 1.0);
}
`;
