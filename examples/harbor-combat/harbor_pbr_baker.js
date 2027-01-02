// APEIRON-WGPU Harbor Combat PBR Baker & Procedural Decals

// Phase 3 GPU Compute Shader：零外部图片烘焙 16 套写实工业级 2K 无缝 PBR 材质阵列
// Layer 0 : 裂纹港口浇筑混凝土 (Cracked Port Concrete)
// Layer 1 : 镀锌晶花冷钢板 (Voronoi Spangle Galvanized Steel)
// Layer 2 : 工业喷漆微锈钢 (Painted Weathered Steel)
// Layer 3 : 骨料湿润港口沥青 (Aggregate Wet Harbor Asphalt + Rain Puddles)
// Layer 4 : 防滑花纹钢板 (Diamond Tread Plate)
// Layer 5 : 风化木质托盘板 (Weathered Timber Planks)
// Layer 6 : 工业警示斜纹漆 (Hazard Chevron Paint)
// Layer 7 : 集装箱瓦楞钢板 (Corrugated Container Steel)
// Layer 8 : 2x2 斜纹碳纤维 (2x2 Twill Carbon Fiber)
// Layer 9 : 枪身防滑聚合物 (Tactical Stippled Polymer)
// Layer 10: 阳极氧化钛合金 (Anodized Brushed Titanium)
// Layer 11: 机甲陶瓷复合装甲 (Ceramic Composite Armor)
// Layer 12: 军规 Ripstop 战术布料 [软材质隔离] (Ripstop Tactical Fabric)
// Layer 13: 粒面战术真皮手套 [软材质隔离] (Pebbled Tactical Leather)
// Layer 14: 船体焊缝钢板 (Marine Hull Plate with Scalloped Weld Beads)
// Layer 15: 工业硫化橡胶/护舷 [软材质隔离] (Vulcanized Industrial Rubber)

export const BAKE_PBR_WGSL = /* wgsl */`
struct BakeParams {
  texSize: u32,
  layerCount: u32,
  pad1: u32,
  pad2: u32,
};

@group(0) @binding(0) var<uniform> bake: BakeParams;
@group(0) @binding(1) var albedoOut: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var normalOut: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(3) var ormOut: texture_storage_2d_array<rgba8unorm, write>;

fn hash21Tile(p: vec2<f32>, period: f32) -> f32 {
  let q = p - floor(p / period) * period;
  var p3 = fract(vec3<f32>(q.x, q.y, q.x) * 0.1031);
  p3 = p3 + dot(p3, vec3<f32>(p3.y + 33.33, p3.z + 33.33, p3.x + 33.33));
  return fract((p3.x + p3.y) * p3.z);
}

fn hash22Tile(p: vec2<f32>, period: f32) -> vec2<f32> {
  let q = p - floor(p / period) * period;
  var p3 = fract(vec3<f32>(q.x, q.y, q.x) * vec3<f32>(0.1031, 0.1030, 0.0973));
  p3 = p3 + dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

fn valueNoiseTile(uv: vec2<f32>, period: f32) -> f32 {
  let p = uv * period;
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21Tile(i, period);
  let b = hash21Tile(i + vec2<f32>(1.0, 0.0), period);
  let c = hash21Tile(i + vec2<f32>(0.0, 1.0), period);
  let d = hash21Tile(i + vec2<f32>(1.0, 1.0), period);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn fbmTile(uv: vec2<f32>, basePeriod: f32) -> f32 {
  var v = 0.0;
  var amp = 0.5;
  var per = basePeriod;
  for (var i = 0; i < 4; i = i + 1) {
    v = v + amp * valueNoiseTile(uv, per);
    per = per * 2.0;
    amp = amp * 0.5;
  }
  return v;
}

// 无缝平铺 Voronoi：返回 (F1 距离, F2-F1 边界距离, 晶胞随机ID0, 晶胞随机ID1)
fn voronoiTile(uv: vec2<f32>, period: f32) -> vec4<f32> {
  let p = uv * period;
  let ip = floor(p);
  let fp = fract(p);
  var f1 = 8.0;
  var f2 = 8.0;
  var id0 = 0.0;
  var id1 = 0.0;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let cell = ip + vec2<f32>(f32(dx), f32(dy));
      let rnd = hash22Tile(cell, period);
      let diff = vec2<f32>(f32(dx), f32(dy)) + (0.14 + 0.72 * rnd) - fp;
      let d = length(diff);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        id0 = rnd.x;
        id1 = rnd.y;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return vec4<f32>(f1, f2 - f1, id0, id1);
}

fn evalHeight(uv: vec2<f32>, layer: u32) -> f32 {
  if (layer == 0u) {
    // Layer 0: 裂纹港口浇筑混凝土（模板缝 + 拉杆孔 + Voronoi 收缩裂纹 + 粗砂孔隙）
    let fine = valueNoiseTile(uv, 128.0) * 0.08 + valueNoiseTile(uv, 256.0) * 0.06;
    let subtle = fbmTile(uv, 8.0) * 0.14;
    let gx = abs(fract(uv.x * 2.0) - 0.5);
    let gy = abs(fract(uv.y * 2.0) - 0.5);
    let seam = max(smoothstep(0.486, 0.498, gx), smoothstep(0.486, 0.498, gy));
    let tieUV = fract(uv * 2.0) - vec2<f32>(0.5, 0.5);
    let holeA = length(abs(tieUV) - vec2<f32>(0.34, 0.34));
    let tieHole = smoothstep(0.026, 0.012, holeA) * 0.28;
    let microPit = smoothstep(0.84, 0.96, valueNoiseTile(uv + vec2<f32>(0.23, 0.41), 96.0)) * 0.12;
    let warp = vec2<f32>(fbmTile(uv + vec2<f32>(0.13, 0.29), 6.0), fbmTile(uv + vec2<f32>(0.67, 0.41), 6.0)) * 0.065;
    let vorC = voronoiTile(uv + warp, 4.0);
    let crackMask = smoothstep(0.48, 0.72, fbmTile(uv + vec2<f32>(0.42, 0.11), 4.0));
    let crackLine = smoothstep(0.036, 0.006, vorC.y) * crackMask;
    let spall = smoothstep(0.08, 0.02, vorC.y) * crackMask * valueNoiseTile(uv, 96.0) * 0.09;
    return clamp(0.62 + subtle + fine - seam * 0.24 - tieHole - microPit - crackLine * 0.34 - spall, 0.0, 1.0);
  }
  if (layer == 1u) {
    // Layer 1: 镀锌晶花冷钢板（Voronoi 锌晶体微凸起 + 接缝 + 铆钉）
    let sp = voronoiTile(uv, 26.0);
    let spFine = voronoiTile(uv + vec2<f32>(0.31, 0.17), 56.0);
    let spH = (sp.z * 0.65 + spFine.z * 0.35) * 0.065;
    let brush = valueNoiseTile(vec2<f32>(uv.x * 0.5, uv.y * 4.0), 64.0) * 0.032;
    let gx = fract(uv.x * 2.0);
    let gy = fract(uv.y * 2.0);
    let seam = max(smoothstep(0.486, 0.498, abs(gx - 0.5)), smoothstep(0.486, 0.498, abs(gy - 0.5)));
    let rivetD = min(
      min(length(vec2<f32>(gx - 0.06, gy - 0.06)), length(vec2<f32>(gx - 0.94, gy - 0.06))),
      min(length(vec2<f32>(gx - 0.06, gy - 0.94)), length(vec2<f32>(gx - 0.94, gy - 0.94)))
    );
    let rivet = smoothstep(0.022, 0.008, rivetD) * 0.16;
    return clamp(0.54 + spH + brush + rivet - seam * 0.22, 0.0, 1.0);
  }
  if (layer == 2u) {
    let orangePeel = valueNoiseTile(uv, 192.0) * 0.055 + valueNoiseTile(uv, 96.0) * 0.045;
    let chipNoise = fbmTile(uv + vec2<f32>(0.17, 0.63), 12.0);
    let chip = smoothstep(0.74, 0.80, chipNoise) * 0.12;
    let seam = smoothstep(0.488, 0.498, abs(fract(uv.y * 2.0) - 0.5)) * 0.18;
    return clamp(0.58 + orangePeel - chip - seam, 0.0, 1.0);
  }
  if (layer == 3u) {
    // Layer 3: 高频写实碎石骨料港口沥青（细密矿石颗粒 + 轮辙微起伏 + 疲劳龟裂）
    let grit1 = valueNoiseTile(uv, 256.0) * 0.19;
    let grit2 = valueNoiseTile(uv, 512.0) * 0.15;
    let aggFine = voronoiTile(uv + vec2<f32>(0.19, 0.43), 120.0);
    let stoneB = smoothstep(0.45, 0.10, aggFine.x) * (0.50 + 0.50 * aggFine.z) * 0.11;
    let tireTrack = sin(uv.x * 6.28318 * 2.0) * 0.032;
    let undulate = fbmTile(uv, 4.0) * 0.14;
    let cWarp = vec2<f32>(fbmTile(uv + vec2<f32>(0.21, 0.57), 6.0), fbmTile(uv + vec2<f32>(0.77, 0.13), 6.0)) * 0.05;
    let cVor = voronoiTile(uv + cWarp, 5.0);
    let crack = smoothstep(0.030, 0.006, cVor.y) * smoothstep(0.44, 0.72, fbmTile(uv, 4.0)) * 0.22;
    return clamp(0.40 + grit1 + grit2 + stoneB + undulate + tireTrack - crack, 0.0, 1.0);
  }
  if (layer == 4u) {
    let cell = uv * 18.0;
    let cid = floor(cell);
    let local = fract(cell) - 0.5;
    let parity = (i32(cid.x) + i32(cid.y)) & 1;
    let p = select(vec2<f32>(local.y, -local.x), local, parity == 0);
    let lozenge = abs(p.x) * 1.9 + abs(p.y) * 5.2;
    let bump = smoothstep(0.85, 0.48, lozenge) * 0.42;
    let grain = valueNoiseTile(uv, 160.0) * 0.04;
    return clamp(0.32 + bump + grain, 0.0, 1.0);
  }
  if (layer == 5u) {
    let plankIdx = floor(uv.y * 4.0);
    let py = fract(uv.y * 4.0);
    let plankSeam = smoothstep(0.465, 0.495, abs(py - 0.5)) * 0.34;
    let grain = valueNoiseTile(vec2<f32>(uv.x * 0.5, uv.y * 10.0 + plankIdx * 0.17), 32.0) * 0.12
              + valueNoiseTile(vec2<f32>(uv.x * 1.0, uv.y * 24.0), 64.0) * 0.07;
    let splin = fbmTile(vec2<f32>(uv.x * 0.5, uv.y * 4.0), 8.0) * 0.09;
    return clamp(0.56 + grain + splin - plankSeam, 0.0, 1.0);
  }
  if (layer == 6u) {
    let scuff = fbmTile(uv, 16.0) * 0.07 + valueNoiseTile(uv, 160.0) * 0.04;
    return clamp(0.54 + scuff, 0.0, 1.0);
  }
  if (layer == 7u) {
    let ribPhase = fract(uv.x * 12.0);
    let trap = smoothstep(0.14, 0.28, ribPhase) - smoothstep(0.72, 0.86, ribPhase);
    let microPaint = valueNoiseTile(uv, 192.0) * 0.035;
    let topBand = smoothstep(0.94, 0.96, uv.y) + smoothstep(0.06, 0.04, uv.y);
    let ribH = mix(trap * 0.48, 0.52, clamp(topBand, 0.0, 1.0));
    return clamp(0.24 + ribH + microPaint, 0.0, 1.0);
  }
  if (layer == 8u) {
    // Layer 8: 2x2 斜纹碳纤维编织（精细纤维丝束微纹 + 树脂立体起伏）
    let cell = uv * 48.0;
    let id = floor(cell);
    let f = fract(cell);
    let diag = (i32(id.x) + i32(id.y)) & 3;
    let isWarp = diag < 2;
    let uStrand = select(f.y, f.x, isWarp);
    let vStrand = select(f.x, f.y, isWarp);
    let arch = sin(uStrand * 3.14159) * (0.70 + 0.30 * sin(vStrand * 3.14159));
    let filament = sin(vStrand * 6.283185 * 5.0) * 0.035;
    let micro = valueNoiseTile(uv, 256.0) * 0.025;
    return clamp(0.30 + arch * 0.46 + filament + micro, 0.0, 1.0);
  }
  if (layer == 9u) {
    let stip1 = valueNoiseTile(uv, 192.0) * 0.16;
    let stip2 = valueNoiseTile(uv + vec2<f32>(0.37, 0.19), 384.0) * 0.13;
    let moldSeam = smoothstep(0.491, 0.499, abs(fract(uv.y * 2.0) - 0.5)) * 0.14;
    return clamp(0.50 + stip1 + stip2 - moldSeam, 0.0, 1.0);
  }
  if (layer == 10u) {
    let brush1 = valueNoiseTile(vec2<f32>(uv.x * 0.25, uv.y * 12.0), 64.0) * 0.075;
    let brush2 = valueNoiseTile(vec2<f32>(uv.x * 0.5, uv.y * 24.0), 128.0) * 0.055;
    let millLine = smoothstep(0.492, 0.499, abs(fract(uv.x * 4.0) - 0.5)) * 0.10;
    return clamp(0.52 + brush1 + brush2 - millLine, 0.0, 1.0);
  }
  if (layer == 11u) {
    let gx = fract(uv.x * 2.0);
    let gy = fract(uv.y * 2.0);
    let seamX = smoothstep(0.486, 0.497, abs(gx - 0.5));
    let seamY = smoothstep(0.486, 0.497, abs(gy - 0.5));
    let seam = max(seamX, seamY);
    let cornerUV = min(vec2<f32>(gx, gy), vec2<f32>(1.0 - gx, 1.0 - gy));
    let boltD = length(cornerUV - vec2<f32>(0.065, 0.065));
    let boltRecess = smoothstep(0.028, 0.017, boltD) * 0.24;
    let boltHead = smoothstep(0.014, 0.008, boltD) * 0.20;
    let grain = valueNoiseTile(uv, 160.0) * 0.05 + fbmTile(uv, 12.0) * 0.06;
    return clamp(0.58 + grain - seam * 0.28 - boltRecess + boltHead, 0.0, 1.0);
  }
  if (layer == 12u) {
    let weaveX = sin(uv.x * 6.283185 * 144.0) * 0.5 + 0.5;
    let weaveY = sin(uv.y * 6.283185 * 144.0) * 0.5 + 0.5;
    let twill = mix(weaveX, weaveY, step(0.5, fract((uv.x + uv.y) * 72.0))) * 0.14;
    let ripX = smoothstep(0.43, 0.50, abs(fract(uv.x * 24.0) - 0.5));
    let ripY = smoothstep(0.43, 0.50, abs(fract(uv.y * 24.0) - 0.5));
    let ripGrid = max(ripX, ripY) * 0.16;
    let foldUV = vec2<f32>(uv.x * 1.0 + uv.y * 0.5, uv.y * 1.5 - uv.x * 0.5);
    let clothCrease = fbmTile(foldUV, 6.0) * 0.24 + valueNoiseTile(uv, 96.0) * 0.05;
    return clamp(0.36 + twill + ripGrid + clothCrease, 0.0, 1.0);
  }
  if (layer == 13u) {
    let p1 = valueNoiseTile(uv, 128.0);
    let p2 = valueNoiseTile(uv + vec2<f32>(0.37, 0.61), 256.0);
    let pebble = (1.0 - abs(p1 * 2.0 - 1.0)) * 0.18 + (1.0 - abs(p2 * 2.0 - 1.0)) * 0.14;
    let crease = fbmTile(vec2<f32>(uv.x * 0.75, uv.y * 1.5), 10.0) * 0.18;
    let pore = smoothstep(0.84, 0.96, valueNoiseTile(uv + vec2<f32>(0.19, 0.73), 384.0)) * 0.10;
    return clamp(0.40 + pebble + crease - pore, 0.0, 1.0);
  }
  if (layer == 14u) {
    // Layer 14: 船体焊缝重钢板（交错拼板 + 鱼鳞凸焊缝 + 轻微板面应力鼓曲 + 锈蚀凹坑）
    let rowIdx = floor(uv.y * 3.0);
    let sx = fract(uv.x * 2.0 + (rowIdx - floor(rowIdx * 0.5) * 2.0) * 0.5);
    let sy = fract(uv.y * 3.0);
    let distH = min(sy, 1.0 - sy);
    let distV = min(sx, 1.0 - sx);
    // 鱼鳞焊波（沿焊缝周期性隆起）
    let rippleH = 0.72 + 0.28 * sin(uv.x * 6.283185 * 54.0 + valueNoiseTile(uv, 32.0) * 2.2);
    let rippleV = 0.72 + 0.28 * sin(uv.y * 6.283185 * 48.0 + valueNoiseTile(uv, 32.0) * 2.2);
    let weldH = smoothstep(0.036, 0.008, distH) * rippleH;
    let weldV = smoothstep(0.026, 0.006, distV) * rippleV;
    let weldBead = max(weldH, weldV);
    // 钢板微微热应力鼓曲（船体典型油罐/肋骨压痕感）
    let oilCan = sin(sx * 3.14159) * sin(sy * 3.14159) * 0.07;
    let pit = smoothstep(0.76, 0.90, fbmTile(uv + vec2<f32>(0.29, 0.53), 16.0)) * 0.10;
    let mill = valueNoiseTile(uv, 160.0) * 0.04;
    return clamp(0.48 + oilCan + mill + weldBead * 0.34 - pit, 0.0, 1.0);
  }
  // Layer 15: 工业硫化橡胶 / 码头防撞护舷 / 电缆护套 [软材质分支]
  let rib = smoothstep(0.32, 0.48, abs(fract(uv.y * 16.0) - 0.5)) * 0.12;
  let stipA = valueNoiseTile(uv, 180.0) * 0.13;
  let stipB = valueNoiseTile(uv + vec2<f32>(0.41, 0.27), 360.0) * 0.10;
  let scuff = fbmTile(vec2<f32>(uv.x * 2.0, uv.y * 0.6), 8.0) * 0.10;
  let seam = smoothstep(0.490, 0.499, abs(fract(uv.x * 2.0) - 0.5)) * 0.10;
  return clamp(0.44 + rib + stipA + stipB + scuff - seam, 0.0, 1.0);
}

@compute @workgroup_size(8, 8, 1)
fn cs_bake(@builtin(global_invocation_id) gid: vec3<u32>) {
  let size = bake.texSize;
  if (gid.x >= size || gid.y >= size || gid.z >= bake.layerCount) {
    return;
  }
  let invSize = 1.0 / f32(size);
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + 0.5) * invSize;
  let layer = gid.z;

  let hC = evalHeight(uv, layer);
  let hL = evalHeight(uv - vec2<f32>(invSize, 0.0), layer);
  let hR = evalHeight(uv + vec2<f32>(invSize, 0.0), layer);
  let hD = evalHeight(uv - vec2<f32>(0.0, invSize), layer);
  let hU = evalHeight(uv + vec2<f32>(0.0, invSize), layer);

  var bumpStrength = 2.4;
  if (layer == 0u) { bumpStrength = 2.8; }
  if (layer == 1u) { bumpStrength = 2.1; }
  if (layer == 2u) { bumpStrength = 1.6; }
  if (layer == 3u) { bumpStrength = 3.9; }
  if (layer == 4u) { bumpStrength = 4.2; }
  if (layer == 5u) { bumpStrength = 2.6; }
  if (layer == 6u) { bumpStrength = 1.4; }
  if (layer == 7u) { bumpStrength = 5.4; }
  if (layer == 8u) { bumpStrength = 3.4; }
  if (layer == 9u) { bumpStrength = 2.4; }
  if (layer == 10u) { bumpStrength = 2.1; }
  if (layer == 11u) { bumpStrength = 3.4; }
  if (layer == 12u) { bumpStrength = 3.6; }
  if (layer == 13u) { bumpStrength = 3.1; }
  if (layer == 14u) { bumpStrength = 3.8; }
  if (layer == 15u) { bumpStrength = 2.8; }

  let dx = (hR - hL) * bumpStrength;
  let dy = (hU - hD) * bumpStrength;
  var N = normalize(vec3<f32>(-dx, -dy, 1.0));

  var albedo = vec3<f32>(0.5);
  var ao = clamp(0.68 + (hC - 0.5) * 0.55, 0.28, 1.0);
  var rough = 0.72;
  var metal = 0.0;

  if (layer == 0u) {
    // 裂纹混凝土：骨料斑点 + 裂纹暗沟 + 泛碱亮边
    let tone = fbmTile(uv + vec2<f32>(0.11, 0.27), 6.0);
    let streak = valueNoiseTile(vec2<f32>(uv.x * 2.0, uv.y * 0.25), 16.0);
    let warp = vec2<f32>(fbmTile(uv + vec2<f32>(0.13, 0.29), 6.0), fbmTile(uv + vec2<f32>(0.67, 0.41), 6.0)) * 0.065;
    let vorC = voronoiTile(uv + warp, 4.0);
    let crackMask = smoothstep(0.48, 0.72, fbmTile(uv + vec2<f32>(0.42, 0.11), 4.0));
    let crackLine = smoothstep(0.036, 0.006, vorC.y) * crackMask;
    let efflo = smoothstep(0.11, 0.04, vorC.y) * (1.0 - crackLine) * crackMask * 0.14;
    let baseC = mix(vec3<f32>(0.47, 0.49, 0.50), vec3<f32>(0.60, 0.61, 0.61), tone);
    albedo = baseC * (0.88 + 0.16 * hC) * mix(0.92, 1.03, streak) + vec3<f32>(efflo);
    albedo = mix(albedo, vec3<f32>(0.14, 0.15, 0.16), crackLine * 0.82);
    ao = clamp(ao * (1.0 - crackLine * 0.65), 0.18, 1.0);
    rough = clamp(0.85 - (tone - 0.5) * 0.14 + crackLine * 0.12, 0.66, 0.96);
    metal = 0.0;
  } else if (layer == 1u) {
    // 镀锌晶花冷钢板：强化工业面板明暗与粗糙度起伏，拉出金属拉丝与铆钉细节
    let spA = voronoiTile(uv, 30.0);
    let spB = voronoiTile(uv + vec2<f32>(0.31, 0.17), 64.0);
    let crystal = spA.z * 0.65 + spB.z * 0.35;
    let edgeFlash = smoothstep(0.06, 0.0, spA.y) * 0.05;
    let grime = fbmTile(uv + vec2<f32>(0.37, 0.19), 6.0);
    let facetTilt = vec2<f32>(spA.z - 0.5, spA.w - 0.5) * 0.065 + vec2<f32>(spB.z - 0.5, spB.w - 0.5) * 0.032;
    N = normalize(vec3<f32>(N.x + facetTilt.x, N.y + facetTilt.y, N.z));
    albedo = mix(vec3<f32>(0.50, 0.54, 0.58), vec3<f32>(0.72, 0.75, 0.79), crystal) * (0.84 + 0.22 * grime) + vec3<f32>(edgeFlash);
    rough = clamp(0.28 + (1.0 - crystal) * 0.18 + (1.0 - grime) * 0.16, 0.20, 0.62);
    metal = 0.88;
  } else if (layer == 2u) {
    let chip = smoothstep(0.74, 0.80, fbmTile(uv + vec2<f32>(0.17, 0.63), 12.0));
    let wear = fbmTile(uv, 8.0);
    let paintCol = vec3<f32>(0.86, 0.87, 0.88) * (0.92 + 0.12 * wear);
    let rustCol = vec3<f32>(0.36, 0.19, 0.11);
    albedo = mix(paintCol, rustCol, chip * 0.82);
    rough = mix(0.46 + (1.0 - wear) * 0.14, 0.86, chip);
    metal = mix(0.22, 0.10, chip);
  } else if (layer == 3u) {
    // 写实雨港沥青：高频碎石骨料 + 清晰暗色潮湿过渡环 + 镜面低洼积水洼（晴雨均有真实港湾虚实对比）
    let pLow = fbmTile(uv + vec2<f32>(0.52, 0.18), 4.0);
    let pMid = fbmTile(uv + vec2<f32>(0.19, 0.73), 12.0);
    let puddleField = pLow * 0.68 + pMid * 0.32;
    let dampRing = smoothstep(0.49, 0.60, puddleField);
    let puddle = smoothstep(0.58, 0.70, puddleField);

    let grit = valueNoiseTile(uv, 256.0) * 0.60 + valueNoiseTile(uv, 512.0) * 0.40;
    let aggF = voronoiTile(uv + vec2<f32>(0.19, 0.43), 120.0);
    let quartzSpark = smoothstep(0.80, 0.96, aggF.z) * smoothstep(0.34, 0.10, aggF.x);
    let dryAsph = mix(vec3<f32>(0.17, 0.18, 0.19), vec3<f32>(0.30, 0.31, 0.32), grit)
                + vec3<f32>(0.055, 0.055, 0.050) * quartzSpark;

    let dampAsph = dryAsph * 0.70;
    albedo = mix(dryAsph, dampAsph, dampRing);
    albedo = mix(albedo, dryAsph * 0.46, puddle);
    rough = mix(clamp(0.88 - grit * 0.10 - quartzSpark * 0.10, 0.62, 0.94), 0.50, dampRing);
    rough = mix(rough, 0.072, puddle);
    metal = 0.02;

    let flatN = normalize(mix(N, vec3<f32>(0.0, 0.0, 1.0), puddle * 0.95));
    let coords = vec2<i32>(i32(gid.x), i32(gid.y));
    textureStore(albedoOut, coords, i32(layer), vec4<f32>(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0));
    textureStore(normalOut, coords, i32(layer), vec4<f32>(flatN * 0.5 + 0.5, 1.0));
    textureStore(ormOut,    coords, i32(layer), vec4<f32>(ao, rough, metal, hC));
    return;
  } else if (layer == 4u) {
    let raised = smoothstep(0.45, 0.68, hC);
    let grime = fbmTile(uv, 8.0);
    albedo = mix(vec3<f32>(0.22, 0.24, 0.27), vec3<f32>(0.54, 0.57, 0.60), raised * (0.7 + 0.3 * grime));
    rough = mix(0.64, 0.24, raised);
    metal = mix(0.65, 0.92, raised);
  } else if (layer == 5u) {
    let plankIdx = floor(uv.y * 4.0);
    let pTint = hash21Tile(vec2<f32>(plankIdx, 3.0), 8.0);
    let streak = valueNoiseTile(vec2<f32>(uv.x * 0.5, uv.y * 12.0 + plankIdx * 0.2), 32.0);
    let woodA = vec3<f32>(0.50, 0.39, 0.28);
    let woodB = vec3<f32>(0.36, 0.29, 0.22);
    let seamDark = smoothstep(0.32, 0.16, hC);
    albedo = mix(mix(woodB, woodA, pTint * 0.6 + streak * 0.4), vec3<f32>(0.10, 0.08, 0.06), seamDark);
    rough = clamp(0.76 + (1.0 - streak) * 0.14, 0.62, 0.94);
    metal = 0.0;
  } else if (layer == 6u) {
    let stripe = fract((uv.x + uv.y) * 4.0);
    let isYellow = smoothstep(0.47, 0.50, stripe) - smoothstep(0.97, 1.00, stripe);
    let scratch = smoothstep(0.78, 0.88, fbmTile(uv + vec2<f32>(0.4, 0.2), 16.0));
    let yellowCol = vec3<f32>(0.88, 0.62, 0.10);
    let blackCol = vec3<f32>(0.10, 0.11, 0.12);
    let basePaint = mix(blackCol, yellowCol, clamp(isYellow, 0.0, 1.0));
    albedo = mix(basePaint, vec3<f32>(0.42, 0.44, 0.46), scratch * 0.55);
    rough = mix(0.44, 0.32, scratch);
    metal = mix(0.05, 0.65, scratch);
  } else if (layer == 7u) {
    let grime = fbmTile(uv + vec2<f32>(0.21, 0.44), 6.0);
    let verticalRun = valueNoiseTile(vec2<f32>(uv.x * 6.0, uv.y * 0.5), 16.0);
    let shade = mix(0.84, 1.0, smoothstep(0.25, 0.65, hC));
    albedo = vec3<f32>(0.88, 0.89, 0.90) * shade * mix(0.90, 1.02, grime * 0.6 + verticalRun * 0.4);
    ao = clamp(0.62 + hC * 0.55, 0.35, 1.0);
    rough = clamp(0.48 + (1.0 - grime) * 0.18, 0.36, 0.72);
    metal = 0.28;
  } else if (layer == 8u) {
    let cell = uv * 48.0;
    let id = floor(cell);
    let diag = (i32(id.x) + i32(id.y)) & 3;
    let isWarp = diag < 2;
    let weaveTone = select(0.64, 0.98, isWarp);
    albedo = vec3<f32>(0.80, 0.83, 0.88) * weaveTone * (0.76 + 0.34 * hC);
    ao = clamp(0.64 + hC * 0.46, 0.40, 1.0);
    rough = select(0.34, 0.20, isWarp);
    metal = 0.24;
  } else if (layer == 9u) {
    let micro = valueNoiseTile(uv, 256.0);
    let handling = fbmTile(uv + vec2<f32>(0.13, 0.51), 6.0);
    albedo = vec3<f32>(0.88, 0.89, 0.91) * (0.86 + 0.18 * micro) * (0.92 + 0.12 * handling);
    ao = clamp(0.74 + (hC - 0.5) * 0.45, 0.45, 1.0);
    rough = clamp(0.62 - handling * 0.14 + (1.0 - micro) * 0.08, 0.44, 0.76);
    metal = 0.06;
  } else if (layer == 10u) {
    let streak = valueNoiseTile(vec2<f32>(uv.x * 0.25, uv.y * 16.0), 64.0);
    let sheen = fbmTile(uv + vec2<f32>(0.41, 0.22), 8.0);
    albedo = vec3<f32>(0.89, 0.91, 0.93) * (0.86 + 0.16 * streak) * (0.93 + 0.10 * sheen);
    ao = clamp(0.76 + (hC - 0.5) * 0.38, 0.50, 1.0);
    rough = clamp(0.24 + (1.0 - streak) * 0.12 + (1.0 - sheen) * 0.08, 0.18, 0.42);
    metal = 0.88;
  } else if (layer == 11u) {
    let wear = fbmTile(uv + vec2<f32>(0.29, 0.67), 8.0);
    let seamDark = smoothstep(0.46, 0.30, hC);
    let edgeChip = smoothstep(0.74, 0.84, fbmTile(uv + vec2<f32>(0.61, 0.11), 16.0)) * 0.35;
    let baseC = vec3<f32>(0.90, 0.91, 0.92) * (0.90 + 0.14 * wear);
    albedo = mix(baseC, vec3<f32>(0.24, 0.26, 0.28), seamDark * 0.80);
    albedo = mix(albedo, vec3<f32>(0.95, 0.96, 0.98), edgeChip * (1.0 - seamDark));
    ao = clamp(0.72 + (hC - 0.5) * 0.65, 0.32, 1.0);
    rough = clamp(0.46 - wear * 0.10 - edgeChip * 0.20 + seamDark * 0.32, 0.22, 0.86);
    metal = clamp(0.32 + edgeChip * 0.55, 0.18, 0.88);
  } else if (layer == 12u) {
    // Layer 12 [软材质]: 军规 Ripstop 战术布料（高哑光零金属）
    let ripX = smoothstep(0.43, 0.50, abs(fract(uv.x * 24.0) - 0.5));
    let ripY = smoothstep(0.43, 0.50, abs(fract(uv.y * 24.0) - 0.5));
    let ripGrid = max(ripX, ripY);
    let macroTone = fbmTile(uv + vec2<f32>(0.22, 0.48), 6.0);
    albedo = vec3<f32>(0.88, 0.89, 0.90) * (0.82 + 0.24 * hC) * (0.92 + 0.14 * macroTone) * (1.0 + ripGrid * 0.09);
    ao = clamp(0.68 + (hC - 0.45) * 0.55, 0.42, 1.0);
    rough = clamp(0.92 - macroTone * 0.08 - ripGrid * 0.04, 0.82, 0.96);
    metal = 0.0;
  } else if (layer == 13u) {
    // Layer 13 [软材质]: 粒面山羊皮/战术真皮（自然微哑光零金属）
    let grain = valueNoiseTile(uv, 256.0);
    let patina = fbmTile(uv + vec2<f32>(0.31, 0.17), 8.0);
    albedo = vec3<f32>(0.90, 0.90, 0.89) * (0.80 + 0.28 * hC) * (0.90 + 0.16 * patina) * (0.94 + 0.10 * grain);
    ao = clamp(0.66 + (hC - 0.45) * 0.60, 0.38, 1.0);
    rough = clamp(0.84 - patina * 0.12 - (hC - 0.5) * 0.12, 0.64, 0.92);
    metal = 0.0;
  } else if (layer == 14u) {
    // Layer 14: 船体焊缝钢板（鱼鳞焊缝热影响暗带 + 焊道亮脊 + 船壳海盐锈蚀）
    let rowIdx = floor(uv.y * 3.0);
    let sx = fract(uv.x * 2.0 + (rowIdx - floor(rowIdx * 0.5) * 2.0) * 0.5);
    let sy = fract(uv.y * 3.0);
    let distH = min(sy, 1.0 - sy);
    let distV = min(sx, 1.0 - sx);
    let weldBand = max(smoothstep(0.042, 0.010, distH), smoothstep(0.032, 0.008, distV));
    let heatHalo = max(smoothstep(0.095, 0.025, distH), smoothstep(0.072, 0.018, distV)) * (1.0 - weldBand * 0.6);
    let plateId = hash21Tile(vec2<f32>(floor(uv.x * 2.0), rowIdx), 6.0);
    let patina = fbmTile(uv + vec2<f32>(0.29, 0.53), 10.0);
    let rust = smoothstep(0.70, 0.84, patina) * 0.72 + heatHalo * smoothstep(0.45, 0.78, valueNoiseTile(uv, 24.0)) * 0.45;
    let steelBase = vec3<f32>(0.76, 0.79, 0.82) * (0.88 + 0.18 * plateId) * (0.88 + 0.18 * patina);
    let weldCol = vec3<f32>(0.58, 0.60, 0.63) * (0.82 + 0.30 * hC);
    let heatCol = vec3<f32>(0.34, 0.31, 0.30);
    let rustCol = vec3<f32>(0.36, 0.15, 0.07);
    albedo = mix(steelBase, heatCol, heatHalo * 0.45);
    albedo = mix(albedo, weldCol, weldBand * 0.75);
    albedo = mix(albedo, rustCol, clamp(rust, 0.0, 0.85));
    ao = clamp(0.70 + (hC - 0.48) * 0.55 - heatHalo * 0.14, 0.30, 1.0);
    rough = clamp(0.46 + (1.0 - patina) * 0.16 - weldBand * 0.10 + clamp(rust, 0.0, 1.0) * 0.38, 0.28, 0.92);
    metal = clamp(0.68 + weldBand * 0.18 - clamp(rust, 0.0, 1.0) * 0.58, 0.08, 0.90);
  } else {
    // Layer 15 [软材质]: 工业硫化橡胶（高哑光防反光、擦痕灰化、零金属）
    let wear = fbmTile(uv + vec2<f32>(0.18, 0.62), 8.0);
    let grain = valueNoiseTile(uv, 256.0);
    let scuff = smoothstep(0.64, 0.86, wear) * 0.22;
    albedo = (vec3<f32>(0.24, 0.25, 0.26) * (0.85 + 0.24 * hC) + vec3<f32>(0.12, 0.12, 0.13) * scuff) * (0.92 + 0.12 * grain);
    ao = clamp(0.66 + (hC - 0.45) * 0.55, 0.36, 1.0);
    rough = clamp(0.86 - scuff * 0.12 + (1.0 - grain) * 0.08, 0.68, 0.95);
    metal = 0.0;
  }

  let normalEnc = N * 0.5 + 0.5;
  let coords = vec2<i32>(i32(gid.x), i32(gid.y));
  let layerIdx = i32(layer);
  textureStore(albedoOut, coords, layerIdx, vec4<f32>(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0));
  textureStore(normalOut, coords, layerIdx, vec4<f32>(clamp(normalEnc, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0));
  textureStore(ormOut,    coords, layerIdx, vec4<f32>(clamp(ao, 0.0, 1.0), clamp(rough, 0.05, 1.0), clamp(metal, 0.0, 1.0), hC));
}
`;

export const DECAL_LAYERS = {
  BERTH_04: 0,
  CONTAINER_ID: 1,
  HIGH_VOLTAGE: 2,
  NO_ENTRY: 3,
  FLAMMABLE: 4,
  CRANE_ZONE: 5,
  GRIME_STREAK: 6,
  RUST_RUN: 7,
};

function makeRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function applyStencilDistress(ctx, size, seed, amount = 0.28) {
  const rand = makeRand(seed);
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  const specks = Math.floor(240 * amount);
  for (let i = 0; i < specks; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1.5 + rand() * 8.0;
    ctx.fillStyle = `rgba(0,0,0,${0.25 + rand() * 0.55})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * (0.35 + rand() * 0.8), rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < Math.floor(28 * amount); i++) {
    const x = rand() * size;
    const y = rand() * size;
    const h = 18 + rand() * 75;
    ctx.fillStyle = `rgba(0,0,0,${0.18 + rand() * 0.35})`;
    ctx.fillRect(x, y, 1.5 + rand() * 3.0, h);
  }
  ctx.restore();
}

function drawDecalCanvas(layer, size = 512) {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, size, size);

  const S = size / 512;
  ctx.scale(S, S);

  if (layer === 0) {
    ctx.fillStyle = "rgba(232, 226, 210, 0.90)";
    ctx.fillRect(28, 128, 456, 12);
    ctx.fillRect(28, 376, 456, 12);
    ctx.fillStyle = "rgba(240, 174, 58, 0.94)";
    ctx.fillRect(28, 152, 130, 52);
    ctx.fillStyle = "#101418";
    ctx.font = "900 34px Impact, 'Arial Narrow', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("SEC-04", 93, 190);

    ctx.fillStyle = "rgba(235, 230, 216, 0.92)";
    ctx.font = "900 112px Impact, 'Arial Narrow', sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("BERTH 04", 28, 326);

    ctx.font = "600 24px monospace";
    ctx.fillStyle = "rgba(220, 216, 206, 0.80)";
    ctx.fillText("NORTH TERMINAL // DEEP QUAY", 32, 362);
    applyStencilDistress(ctx, 512, 101, 0.45);
  } else if (layer === 1) {
    ctx.fillStyle = "rgba(238, 235, 226, 0.88)";
    ctx.font = "900 72px Impact, 'Arial Narrow', sans-serif";
    ctx.fillText("APRN 408219", 24, 158);
    ctx.strokeStyle = "rgba(238, 235, 226, 0.82)";
    ctx.lineWidth = 6;
    ctx.strokeRect(408, 96, 76, 72);
    ctx.font = "900 54px Impact, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("4", 446, 152);

    ctx.textAlign = "left";
    ctx.font = "700 28px monospace";
    ctx.fillStyle = "rgba(235, 232, 222, 0.78)";
    ctx.fillText("22G1  ISO-CONTAINER", 26, 212);
    ctx.fillRect(24, 232, 460, 4);
    ctx.font = "600 22px monospace";
    ctx.fillText("MAX GROSS   30,480 KG", 26, 276);
    ctx.fillText("TARE         2,240 KG", 26, 312);
    ctx.fillText("NET         28,240 KG", 26, 348);
    ctx.fillText("CU.CAP       33.2 CU.M", 26, 384);
    applyStencilDistress(ctx, 512, 202, 0.50);
  } else if (layer === 2) {
    ctx.fillStyle = "#e6a825";
    ctx.fillRect(24, 56, 464, 400);
    ctx.strokeStyle = "#121518";
    ctx.lineWidth = 14;
    ctx.strokeRect(38, 70, 436, 372);
    ctx.fillStyle = "#121518";
    ctx.fillRect(38, 70, 436, 96);

    ctx.fillStyle = "#f2b830";
    ctx.font = "900 66px Impact, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("DANGER", 256, 142);

    ctx.beginPath();
    ctx.moveTo(256, 186); ctx.lineTo(324, 304); ctx.lineTo(188, 304); ctx.closePath();
    ctx.fillStyle = "#121518";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(260, 206); ctx.lineTo(234, 256); ctx.lineTo(258, 256); ctx.lineTo(246, 294);
    ctx.lineTo(282, 244); ctx.lineTo(258, 244); ctx.closePath();
    ctx.fillStyle = "#f2b830";
    ctx.fill();

    ctx.fillStyle = "#121518";
    ctx.font = "900 50px Impact, 'Arial Narrow', sans-serif";
    ctx.fillText("HIGH VOLTAGE", 256, 368);
    ctx.font = "700 24px monospace";
    ctx.fillText("480V QUAY SUBSTATION", 256, 410);
    applyStencilDistress(ctx, 512, 303, 0.35);
  } else if (layer === 3) {
    ctx.fillStyle = "#e4dfd2";
    ctx.fillRect(28, 72, 456, 368);
    ctx.fillStyle = "#b82e1e";
    ctx.fillRect(28, 72, 456, 120);
    ctx.strokeStyle = "#14171a";
    ctx.lineWidth = 10;
    ctx.strokeRect(36, 80, 440, 352);

    ctx.fillStyle = "#f0ebe0";
    ctx.font = "900 76px Impact, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("RESTRICTED", 256, 160);

    ctx.fillStyle = "#14171a";
    ctx.font = "900 66px Impact, sans-serif";
    ctx.fillText("NO ENTRY", 256, 286);
    ctx.font = "700 26px monospace";
    ctx.fillText("AUTHORIZED CREW ONLY", 256, 344);
    ctx.fillText("PORT SECURITY ZONE B", 256, 386);
    applyStencilDistress(ctx, 512, 404, 0.38);
  } else if (layer === 4) {
    ctx.save();
    ctx.translate(256, 256);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = "#c8381c";
    ctx.fillRect(-155, -155, 310, 310);
    ctx.strokeStyle = "#f0eadc";
    ctx.lineWidth = 10;
    ctx.strokeRect(-140, -140, 280, 280);
    ctx.restore();

    ctx.fillStyle = "#f4efe2";
    ctx.font = "900 50px Impact, 'Arial Narrow', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("FLAMMABLE", 256, 272);
    ctx.font = "900 44px monospace";
    ctx.fillText("3", 256, 378);
    ctx.beginPath();
    ctx.moveTo(256, 118);
    ctx.quadraticCurveTo(295, 164, 276, 206);
    ctx.quadraticCurveTo(256, 188, 256, 214);
    ctx.quadraticCurveTo(222, 184, 256, 118);
    ctx.fill();
    applyStencilDistress(ctx, 512, 505, 0.35);
  } else if (layer === 5) {
    ctx.fillStyle = "#14181c";
    ctx.fillRect(16, 110, 480, 292);
    ctx.save();
    ctx.beginPath();
    ctx.rect(16, 110, 480, 46);
    ctx.rect(16, 356, 480, 46);
    ctx.clip();
    ctx.fillStyle = "#e6a422";
    for (let x = -120; x < 640; x += 44) {
      ctx.beginPath();
      ctx.moveTo(x, 100); ctx.lineTo(x + 22, 100);
      ctx.lineTo(x - 16, 420); ctx.lineTo(x - 38, 420);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    ctx.fillStyle = "#f0ece2";
    ctx.font = "900 72px Impact, 'Arial Narrow', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("CRANE ZONE", 256, 258);
    ctx.fillStyle = "#e6a422";
    ctx.font = "700 28px monospace";
    ctx.fillText("KEEP CLEAR OF GANTRY", 256, 314);
    applyStencilDistress(ctx, 512, 606, 0.38);
  } else if (layer === 6) {
    const rand = makeRand(707);
    for (let i = 0; i < 48; i++) {
      const x = 24 + rand() * 464;
      const w = 6 + rand() * 26;
      const h = 110 + rand() * 360;
      const g = ctx.createLinearGradient(x, 12, x, 12 + h);
      const a = 0.24 + rand() * 0.38;
      g.addColorStop(0.0, `rgba(18, 22, 24, ${a})`);
      g.addColorStop(0.45, `rgba(22, 26, 28, ${a * 0.65})`);
      g.addColorStop(1.0, "rgba(18, 22, 24, 0.0)");
      ctx.fillStyle = g;
      ctx.fillRect(x, 10 + rand() * 30, w, h);
    }
  } else {
    const rand = makeRand(808);
    for (let i = 0; i < 42; i++) {
      const x = 40 + rand() * 432;
      const w = 5 + rand() * 22;
      const h = 90 + rand() * 340;
      const g = ctx.createLinearGradient(x, 16, x, 16 + h);
      const a = 0.30 + rand() * 0.42;
      g.addColorStop(0.0, `rgba(116, 44, 18, ${a})`);
      g.addColorStop(0.5, `rgba(92, 36, 16, ${a * 0.6})`);
      g.addColorStop(1.0, "rgba(70, 28, 12, 0.0)");
      ctx.fillStyle = g;
      ctx.fillRect(x, 12 + rand() * 28, w, h);
    }
  }

  return c;
}

// 1024x512 纯代码军工武器铭文与掉漆划痕图集（对标 战术工业 机匣/导轨/瞄具/枪灯铭文细节）
export const WEAPON_STENCIL_UV = {
  model:  [8,   8,   330, 84],
  maker:  [8,   100, 560, 40],
  cal:    [8,   146, 560, 40],
  prop:   [8,   192, 700, 40],
  safe:   [8,   240, 90,  34],
  semi:   [110, 240, 90,  34],
  auto:   [212, 240, 90,  34],
  dots:   [320, 240, 60,  34],
  rack:   [8,   290, 300, 110],
  warn:   [330, 290, 420, 110],
  optic:  [580, 8,   300, 60],
  light:  [580, 76,  300, 60],
  panel:  [770, 240, 240, 250],
  r2:     [8,   420, 56,  40],
  r4:     [72,  420, 56,  40],
  r6:     [136, 420, 56,  40],
  r8:     [200, 420, 56,  40],
  r10:    [264, 420, 56,  40],
  r12:    [328, 420, 56,  40],
};

function drawWeaponStencilCanvas(W = 1024, H = 512) {
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, W, H);
  ctx.textBaseline = "middle";

  const put = (key, text, font, fill, align = "left") => {
    const [x, y, w, h] = WEAPON_STENCIL_UV[key];
    ctx.font = font;
    ctx.fillStyle = fill;
    ctx.textAlign = align;
    ctx.fillText(text, align === "left" ? x + 2 : x + w * 0.5, y + h * 0.5 + 1, w - 4);
  };

  const fLabel = "'Arial Narrow', 'Barlow Condensed', Arial, sans-serif";
  const fMono  = "'Courier New', ui-monospace, monospace";
  const fDisp  = "Impact, 'Arial Narrow', sans-serif";
  const ink    = "rgba(202, 204, 198, 0.90)";
  const redInk = "rgba(196, 56, 40, 0.94)";
  const tanInk = "rgba(212, 200, 162, 0.88)";

  put("model", "M41-AP", `900 78px ${fDisp}`, ink);
  put("maker", "APEIRON ARMS WORKS  ·  NORTH QUAY", `700 28px ${fLabel}`, ink);
  put("cal",   "CAL 6.8x51   SN AE-004217", `700 26px ${fMono}`, ink);
  put("prop",  "PROPERTY OF PORT AUTHORITY - BERTH 04 ARMOURY", `700 26px ${fLabel}`, ink);
  put("safe",  "S", `700 30px ${fLabel}`, ink, "center");
  put("semi",  "1", `700 30px ${fLabel}`, ink, "center");
  put("auto",  "A", `700 30px ${fLabel}`, redInk, "center");
  put("rack",  "B4-07", `900 102px ${fDisp}`, tanInk, "center");
  put("optic", "HX-2 HOLO", `700 42px ${fLabel}`, ink, "center");
  put("light", "900 LM  IPX8", `700 38px ${fLabel}`, ink, "center");

  for (const n of [2, 4, 6, 8, 10, 12]) {
    put("r" + n, "T" + n, `700 28px ${fMono}`, "rgba(192, 194, 190, 0.84)", "center");
  }

  // 安全警示块
  {
    const [wx, wy] = WEAPON_STENCIL_UV.warn;
    ctx.fillStyle = ink;
    ctx.textAlign = "left";
    ctx.font = `700 22px ${fLabel}`;
    ["WARNING - CLEAR CHAMBER BEFORE", "STOWAGE. AUTHORISED PORT", "SECURITY ONLY. PA-REG 44/7"].forEach((line, k) => {
      ctx.fillText(line, wx + 2, wy + 20 + k * 34);
    });
  }

  // 快慢机红白刻度点
  {
    const [dx, dy, , dh] = WEAPON_STENCIL_UV.dots;
    ctx.fillStyle = ink;
    ctx.beginPath(); ctx.arc(dx + 12, dy + dh * 0.5, 6.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = redInk;
    ctx.beginPath(); ctx.arc(dx + 40, dy + dh * 0.5, 6.5, 0, Math.PI * 2); ctx.fill();
  }

  // 机匣侧壁刻线、沉头梅花螺丝与油渍压痕贴片（彻底打破大面积素黑机匣！）
  {
    const [px, py, pw, ph] = WEAPON_STENCIL_UV.panel;
    ctx.strokeStyle = "rgba(14, 16, 18, 0.72)";
    ctx.lineWidth = 4;
    ctx.strokeRect(px + 10, py + 12, pw - 20, ph - 24);
    ctx.strokeStyle = "rgba(195, 200, 204, 0.28)";
    ctx.lineWidth = 2;
    ctx.strokeRect(px + 14, py + 16, pw - 28, ph - 32);
    // 4 颗军工沉头六角螺丝
    const bolts = [[px + 30, py + 32], [px + pw - 30, py + 32], [px + 30, py + ph - 32], [px + pw - 30, py + ph - 32]];
    for (const [bx, by] of bolts) {
      ctx.fillStyle = "rgba(18, 20, 22, 0.85)";
      ctx.beginPath(); ctx.arc(bx, by, 13, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "rgba(182, 186, 190, 0.55)";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(bx, by, 10, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "rgba(8, 10, 12, 0.95)";
      ctx.beginPath(); ctx.arc(bx, by, 5, 0, Math.PI * 2); ctx.fill();
    }
    // 防滑斜向检修凹槽刻度线
    for (let k = 0; k < 5; k++) {
      const sy = py + 72 + k * 24;
      ctx.fillStyle = "rgba(12, 14, 16, 0.65)";
      ctx.fillRect(px + 54, sy, pw - 108, 6);
      ctx.fillStyle = "rgba(205, 208, 212, 0.24)";
      ctx.fillRect(px + 54, sy + 6, pw - 108, 2);
    }
  }

  // 2,600 处程序化微细掉漆刮痕（战术工业 同款 destination-out 盐蚀磨损工艺）
  ctx.globalCompositeOperation = "destination-out";
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 2600; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.24 + rnd() * 0.58})`;
    const sz = rnd() < 0.9 ? (1.0 + rnd() * 1.5) : (2.0 + rnd() * 5.0);
    ctx.fillRect(rnd() * W, rnd() * H, sz, sz * (0.4 + rnd()));
  }
  ctx.globalCompositeOperation = "source-over";
  return c;
}

export const INDUSTRIAL_MATERIAL_LAYERS = {
  CONCRETE: 0,
  STEEL_GALV: 1,
  STEEL_PAINTED: 2,
  ASPHALT_WET: 3,
  DIAMOND_PLATE: 4,
  WOOD_PALLET: 5,
  HAZARD_STRIPE: 6,
  CONTAINER_RIB: 7,
  WEAPON_CARBON: 8,
  GUN_POLYMER: 9,
  ANODIZED_TITANIUM: 10,
  MECH_CERAMIC_ARMOR: 11,
  TACTICAL_FABRIC: 12,
  GLOVE_LEATHER: 13,
  HULL_WELD_STEEL: 14,
  INDUSTRIAL_RUBBER: 15,
};

export function bakeHarborPBRBank(device, mipPipeline, mipSampler, texSize = 512) {
  const layerCount = 16;
  const t0 = performance.now();
  const bakePipeline = device.createComputePipeline({
    layout: "auto",
    compute: {
      module: device.createShaderModule({ code: BAKE_PBR_WGSL }),
      entryPoint: "cs_bake",
    },
  });
  const bakeUniform = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(bakeUniform, 0, new Uint32Array([texSize, layerCount, 0, 0]));

  const arrDesc = {
    size: [texSize, texSize, layerCount],
    mipLevelCount: 1,
    format: "rgba8unorm",
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
  };
  const arrAlb = device.createTexture(arrDesc);
  const arrNrm = device.createTexture(arrDesc);
  const arrOrm = device.createTexture(arrDesc);

  const bakeBG = device.createBindGroup({
    layout: bakePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: bakeUniform } },
      { binding: 1, resource: arrAlb.createView({ dimension: "2d-array", baseMipLevel: 0, mipLevelCount: 1 }) },
      { binding: 2, resource: arrNrm.createView({ dimension: "2d-array", baseMipLevel: 0, mipLevelCount: 1 }) },
      { binding: 3, resource: arrOrm.createView({ dimension: "2d-array", baseMipLevel: 0, mipLevelCount: 1 }) },
    ],
  });

  const mipCount = Math.floor(Math.log2(texSize)) + 1;
  const encoder = device.createCommandEncoder();
  const cpass = encoder.beginComputePass();
  cpass.setPipeline(bakePipeline);
  cpass.setBindGroup(0, bakeBG);
  const wg = Math.ceil(texSize / 8);
  cpass.dispatchWorkgroups(wg, wg, layerCount);
  cpass.end();

  const mipLayout = mipPipeline.getBindGroupLayout(0);
  const copyAndMip = (srcArr, layer) => {
    const tex = device.createTexture({
      size: [texSize, texSize, 1],
      mipLevelCount: mipCount,
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    encoder.copyTextureToTexture(
      { texture: srcArr, origin: [0, 0, layer] },
      { texture: tex, origin: [0, 0, 0] },
      [texSize, texSize, 1]
    );
    for (let mip = 1; mip < mipCount; mip++) {
      const srcView = tex.createView({ dimension: "2d", baseMipLevel: mip - 1, mipLevelCount: 1 });
      const dstView = tex.createView({ dimension: "2d", baseMipLevel: mip, mipLevelCount: 1 });
      const bg = device.createBindGroup({
        layout: mipLayout,
        entries: [{ binding: 0, resource: srcView }, { binding: 1, resource: mipSampler }],
      });
      const rp = encoder.beginRenderPass({
        colorAttachments: [{ view: dstView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
      });
      rp.setPipeline(mipPipeline);
      rp.setBindGroup(0, bg);
      rp.draw(3);
      rp.end();
    }
    return { gpuTex: tex, gpuView: tex.createView() };
  };

  const layers = [];
  for (let l = 0; l < layerCount; l++) {
    layers.push({
      albedo: copyAndMip(arrAlb, l),
      normal: copyAndMip(arrNrm, l),
      orm: copyAndMip(arrOrm, l),
    });
  }
  device.queue.submit([encoder.finish()]);
  arrAlb.destroy();
  arrNrm.destroy();
  arrOrm.destroy();
  bakeUniform.destroy();
  return { layers, texSize, bakeMs: performance.now() - t0 };
}

export function createHarborDecalCanvases(size = 512) {
  const out = [];
  for (let i = 0; i < 8; i++) out.push(drawDecalCanvas(i, size));
  return out;
}

export function createWeaponStencilCanvas() {
  return drawWeaponStencilCanvas(1024, 512);
}

export function createHoloReticleCanvas(size = 256) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "rgba(4, 9, 12, 0.24)";
  ctx.fillRect(0, 0, size, size);
  const cx = size * 0.5, cy = size * 0.5;
  ctx.strokeStyle = "rgba(64, 150, 175, 0.22)";
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, size - 8, size - 8);
  ctx.shadowColor = "rgba(255, 48, 28, 0.92)";
  ctx.shadowBlur = 7;
  ctx.strokeStyle = "rgba(255, 72, 42, 0.96)";
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.17, 0.22, Math.PI * 0.5 - 0.22);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.17, Math.PI * 0.5 + 0.22, Math.PI - 0.22);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.17, Math.PI + 0.22, Math.PI * 1.5 - 0.22);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.17, Math.PI * 1.5 + 0.22, Math.PI * 2 - 0.22);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.24, cy); ctx.lineTo(cx - size * 0.13, cy);
  ctx.moveTo(cx + size * 0.13, cy); ctx.lineTo(cx + size * 0.24, cy);
  ctx.moveTo(cx, cy - size * 0.24); ctx.lineTo(cx, cy - size * 0.13);
  ctx.moveTo(cx, cy + size * 0.13); ctx.lineTo(cx, cy + size * 0.24);
  ctx.stroke();
  ctx.fillStyle = "rgba(255, 110, 72, 1.0)";
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.024, 0, Math.PI * 2);
  ctx.fill();
  return c;
}

export function createMechVisorCanvas(size = 256) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "rgba(8, 12, 16, 0.80)";
  ctx.fillRect(0, 0, size, size);
  const g = ctx.createLinearGradient(0, 0, size, 0);
  g.addColorStop(0.0, "rgba(255, 110, 20, 0.18)");
  g.addColorStop(0.35, "rgba(255, 150, 38, 0.82)");
  g.addColorStop(0.5, "rgba(255, 205, 86, 0.96)");
  g.addColorStop(0.65, "rgba(255, 150, 38, 0.82)");
  g.addColorStop(1.0, "rgba(255, 110, 20, 0.18)");
  ctx.fillStyle = g;
  ctx.fillRect(0, size * 0.36, size, size * 0.28);
  ctx.fillStyle = "rgba(10, 12, 16, 0.55)";
  for (let y = 0; y < size; y += 16) ctx.fillRect(0, y, size, 5);
  return c;
}
