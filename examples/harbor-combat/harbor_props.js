// Step 4B-2 高密度港口天际线与近景工业道具几何库（100% 原创开源）
// 全部几何体严格输出 8-float 格式 [px, py, pz, nx, ny, nz, u, v]，可直接合批进全局 Uber-Buffer

import { appendBeveledBox, appendChamferCylinder } from "./bevel_geo.js";

function computeRadius(verts) {
  let maxR2 = 0;
  for (let i = 0; i < verts.length; i += 8) {
    const r2 = verts[i] * verts[i] + verts[i + 1] * verts[i + 1] + verts[i + 2] * verts[i + 2];
    if (r2 > maxR2) maxR2 = r2;
  }
  return Math.sqrt(maxR2);
}

// 通用任意方向斜撑钢梁（用于在 3D 空间两点 p0 -> p1 之间构建真实桁架斜杆与 A 字门腿）
function appendOrientedBeam(verts, indices, p0, p1, w, h) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dz = p1[2] - p0[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return;

  const ax = dx / len, ay = dy / len, az = dz / len;
  // 构造稳定正交基底 (right, up, axis)
  let upx = 0, upy = 1, upz = 0;
  if (Math.abs(ay) > 0.96) { upx = 1; upy = 0; upz = 0; }
  let rx = upy * az - upz * ay;
  let ry = upz * ax - upx * az;
  let rz = upx * ay - upy * ax;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;

  const ux = ay * rz - az * ry;
  const uy = az * rx - ax * rz;
  const uz = ax * ry - ay * rx;

  const hw = w * 0.5;
  const hh = h * 0.5;
  const ring = (t) => {
    const cx = p0[0] + dx * t;
    const cy = p0[1] + dy * t;
    const cz = p0[2] + dz * t;
    return [
      [cx - rx * hw - ux * hh, cy - ry * hw - uy * hh, cz - rz * hw - uz * hh],
      [cx + rx * hw - ux * hh, cy + ry * hw - uy * hh, cz + rz * hw - uz * hh],
      [cx + rx * hw + ux * hh, cy + ry * hw + uy * hh, cz + rz * hw + uz * hh],
      [cx - rx * hw + ux * hh, cy - ry * hw + uy * hh, cz - rz * hw + uz * hh],
    ];
  };

  const r0 = ring(0);
  const r1 = ring(1);

  const pushQuad = (a, b, c, d, n, uMax, vMax) => {
    const base = verts.length / 8;
    verts.push(
      a[0], a[1], a[2], n[0], n[1], n[2], 0, 0,
      b[0], b[1], b[2], n[0], n[1], n[2], uMax, 0,
      c[0], c[1], c[2], n[0], n[1], n[2], uMax, vMax,
      d[0], d[1], d[2], n[0], n[1], n[2], 0, vMax
    );
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  // 4 个侧面（确保右手系逆时针外法线）
  const sides = [
    [r0[0], r0[1], r1[1], r1[0], [-ux, -uy, -uz]],
    [r0[1], r0[2], r1[2], r1[1], [ rx,  ry,  rz]],
    [r0[2], r0[3], r1[3], r1[2], [ ux,  uy,  uz]],
    [r0[3], r0[0], r1[0], r1[3], [-rx, -ry, -rz]],
  ];
  for (const [a, b, c, d, n] of sides) {
    // 用叉积核验绕序，保证背面剔除开启时绝不翻转
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    if (cx * n[0] + cy * n[1] + cz * n[2] >= 0) {
      pushQuad(a, b, c, d, n, 1.0, len * 0.4);
    } else {
      pushQuad(a, d, c, b, n, 1.0, len * 0.4);
    }
  }
}

// 1. 巨型港口岸桥集装箱起重机（Ship-to-Shore Quay Crane，总高 ~36m，悬臂跨度 ~46m，瞬间撑起商业大港天际线！）
export function buildQuayCraneMesh() {
  const v = [], idx = [];
  const legSpanX = 11.5;   // 沿轨道跨度
  const legSpanZ = 10.5;   // 门架前后跨度
  const deckH = 17.5;      // 大梁标高
  const apexH = 34.0;      // A 字塔顶标高

  // 底部 4 组轨道走行台车（Bogie Trucks）
  for (const sx of [-legSpanX * 0.5, legSpanX * 0.5]) {
    for (const sz of [-legSpanZ * 0.5, legSpanZ * 0.5]) {
      appendBeveledBox(v, idx, sx, 0.75, sz, 3.8, 1.4, 1.8, 0.08);
    }
  }
  // 底部纵梁连接前后走行台车
  for (const sz of [-legSpanZ * 0.5, legSpanZ * 0.5]) {
    appendBeveledBox(v, idx, 0, 1.75, sz, legSpanX + 3.2, 0.95, 1.15, 0.06);
  }

  // 4 根斜倾主门腿（从底部向大梁层微微收拢）
  const topX = legSpanX * 0.42;
  const topZ = legSpanZ * 0.44;
  for (const sxSign of [-1, 1]) {
    for (const szSign of [-1, 1]) {
      const bx = sxSign * legSpanX * 0.5;
      const bz = szSign * legSpanZ * 0.5;
      const tx = sxSign * topX;
      const tz = szSign * topZ;
      appendOrientedBeam(v, idx, [bx, 1.8, bz], [tx, deckH, tz], 1.15, 1.15);
    }
  }

  // 中层横向联系梁 + X 型抗风斜撑
  const midH = 9.5;
  const midX = legSpanX * 0.46;
  const midZ = legSpanZ * 0.47;
  for (const sxSign of [-1, 1]) {
    appendBeveledBox(v, idx, sxSign * midX, midH, 0, 0.75, 0.85, legSpanZ * 0.92, 0.04);
    appendBeveledBox(v, idx, sxSign * topX, deckH, 0, 0.95, 1.15, legSpanZ * 0.96, 0.05);
    // 门腿侧面斜撑
    appendOrientedBeam(v, idx, [sxSign * legSpanX * 0.5, 2.2, -legSpanZ * 0.5], [sxSign * midX, midH, midZ], 0.48, 0.48);
    appendOrientedBeam(v, idx, [sxSign * legSpanX * 0.5, 2.2,  legSpanZ * 0.5], [sxSign * midX, midH, -midZ], 0.48, 0.48);
  }
  // 高空门框横梁（留出下方通车净空）
  for (const szSign of [-1, 1]) {
    appendBeveledBox(v, idx, 0, deckH, szSign * topZ, topX * 2.2, 1.25, 1.05, 0.05);
    appendBeveledBox(v, idx, 0, deckH - 3.6, szSign * (topZ + 0.12), topX * 2.15, 0.65, 0.65, 0.04);
  }

  // 上部高耸 A 字塔架（从 deckH 直指 apexH = 34m）
  for (const sxSign of [-1, 1]) {
    const ax = sxSign * topX;
    appendOrientedBeam(v, idx, [ax, deckH, -topZ], [sxSign * 3.4, apexH, -0.8], 0.92, 0.92);
    appendOrientedBeam(v, idx, [ax, deckH,  topZ], [sxSign * 3.4, apexH,  0.8], 0.92, 0.92);
  }
  // 塔顶横梁与避雷针
  appendBeveledBox(v, idx, 0, apexH, 0, 7.6, 1.1, 2.2, 0.06);
  appendChamferCylinder(v, idx, 0, apexH + 2.4, 0, 0.08, 0.04, 4.0, 8, 0.02);

  // 超长前伸海侧大悬臂 + 后伸平衡臂（沿 +Z 伸向海面 29m，沿 -Z 伸向陆侧 17m）
  const boomZMin = -17.0, boomZMax = 29.0;
  const boomLen = boomZMax - boomZMin;
  const boomMidZ = (boomZMin + boomZMax) * 0.5;
  for (const sxSign of [-1, 1]) {
    appendBeveledBox(v, idx, sxSign * 2.8, deckH + 1.1, boomMidZ, 0.85, 1.45, boomLen, 0.05);
  }
  // 悬臂横向联结桁架
  for (let z = boomZMin + 1.5; z <= boomZMax - 1.0; z += 4.5) {
    appendBeveledBox(v, idx, 0, deckH + 1.5, z, 6.2, 0.55, 0.45, 0.03);
  }

  // 高空拉杆（从 34m 塔顶斜拉至海侧悬臂前端与陆侧配重端，最经典的岸桥剪影！）
  for (const sxSign of [-1, 1]) {
    const tx = sxSign * 3.2;
    const bx = sxSign * 2.8;
    appendOrientedBeam(v, idx, [tx, apexH - 0.3,  0.6], [bx, deckH + 1.6, 26.5], 0.28, 0.28);
    appendOrientedBeam(v, idx, [tx, apexH - 0.3,  0.6], [bx, deckH + 1.6, 15.5], 0.24, 0.24);
    appendOrientedBeam(v, idx, [tx, apexH - 0.3, -0.6], [bx, deckH + 1.6, -15.5], 0.28, 0.28);
  }

  // 悬臂中部机房（Machinery House）+ 下挂驾驶室小车（Trolley & Cab）
  appendBeveledBox(v, idx, 0, deckH + 3.2, -3.5, 6.8, 3.2, 9.2, 0.08);
  appendBeveledBox(v, idx, 0, deckH - 1.2, 11.5, 3.8, 2.2, 3.4, 0.06);
  // 下垂吊具钢缆与集装箱抓斗（Spreader）
  for (const sx of [-1.2, 1.2]) {
    for (const sz of [-0.6, 0.6]) {
      appendOrientedBeam(v, idx, [sx, deckH - 2.2, 11.5 + sz], [sx * 1.4, deckH - 7.8, 11.5 + sz * 1.5], 0.07, 0.07);
    }
  }
  appendBeveledBox(v, idx, 0, deckH - 8.1, 11.5, 5.2, 0.55, 2.4, 0.04);

  return { name: "quay_crane", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// 2. 港口安保控制室 / 闸口岗亭（Gate Control Booth，带挑檐雨棚、 recessed 窗框、空调外机与天线）
export function buildGatehouseMesh() {
  const v = [], idx = [];
  // 混凝土基座台阶
  appendBeveledBox(v, idx, 0, 0.18, 0, 5.8, 0.36, 4.4, 0.04);
  // 主体墙体（留出正面/侧面厚实钢框建筑层次）
  appendBeveledBox(v, idx, 0, 1.72, 0, 5.2, 2.85, 3.8, 0.05);
  // 四个外角加固工字立柱
  for (const sx of [-2.62, 2.62]) {
    for (const sz of [-1.92, 1.92]) {
      appendBeveledBox(v, idx, sx, 1.78, sz, 0.22, 3.0, 0.22, 0.025);
    }
  }
  // 宽大工业钢结构悬挑雨棚（Canopy）
  appendBeveledBox(v, idx, 0, 3.28, 0.55, 6.2, 0.28, 5.4, 0.04);
  // 雨棚前立柱
  for (const sx of [-2.75, 2.75]) {
    appendBeveledBox(v, idx, sx, 1.72, 2.95, 0.18, 3.0, 0.18, 0.02);
  }
  // 正面外凸观察窗台与防雨遮阳板
  appendBeveledBox(v, idx, 0, 1.52, 1.98, 3.4, 0.14, 0.28, 0.02);
  appendBeveledBox(v, idx, 0, 2.58, 2.02, 3.5, 0.12, 0.36, 0.02);
  // 屋顶设备箱（空调外机 + 通讯雷达杆）
  appendBeveledBox(v, idx, -1.5, 3.82, -0.6, 1.35, 0.85, 0.95, 0.04);
  appendBeveledBox(v, idx,  1.2, 3.68, -0.9, 0.95, 0.56, 0.72, 0.03);
  appendChamferCylinder(v, idx, 1.9, 5.1, -1.2, 0.07, 0.045, 3.4, 10, 0.015);
  appendBeveledBox(v, idx, 1.9, 6.4, -1.2, 1.15, 0.08, 0.08, 0.01);

  return { name: "gatehouse", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// 3. 港口安保铁艺围栏段（单段宽 4.0m × 高 2.7m，带顶部防翻越斜臂与立杆）
export function buildPerimeterFenceMesh() {
  const v = [], idx = [];
  const w = 4.0, h = 2.45;
  // 两侧主立柱 + 混凝土柱脚
  for (const sx of [-w * 0.5, w * 0.5]) {
    appendBeveledBox(v, idx, sx, 0.12, 0, 0.24, 0.24, 0.24, 0.02);
    appendChamferCylinder(v, idx, sx, h * 0.5, 0, 0.045, 0.045, h, 8, 0.01);
    // 顶部向外 45° 防攀爬蛇腹铁丝支臂
    appendOrientedBeam(v, idx, [sx, h - 0.05, 0], [sx, h + 0.42, 0.36], 0.055, 0.055);
  }
  // 3 道横向钢梁 + 顶部 2 道防攀爬横丝
  appendBeveledBox(v, idx, 0, 0.22, 0, w, 0.06, 0.06, 0.01);
  appendBeveledBox(v, idx, 0, 1.25, 0, w, 0.05, 0.05, 0.01);
  appendBeveledBox(v, idx, 0, h - 0.06, 0, w, 0.06, 0.06, 0.01);
  appendBeveledBox(v, idx, 0, h + 0.18, 0.18, w, 0.025, 0.025, 0.005);
  appendBeveledBox(v, idx, 0, h + 0.38, 0.34, w, 0.025, 0.025, 0.005);
  // 竖向密集钢栅栏杆
  for (let i = -7; i <= 7; i++) {
    appendBeveledBox(v, idx, i * 0.25, h * 0.5, 0, 0.024, h - 0.22, 0.024, 0.005);
  }
  return { name: "perimeter_fence", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// 4. 工业 IBC 吨桶（塑胶储液方罐 + 外置镀锌钢管防撞笼 + 托盘底座）
export function buildIbcToteMesh() {
  const v = [], idx = [];
  // 底部金属托盘
  appendBeveledBox(v, idx, 0, 0.075, 0, 1.18, 0.15, 1.02, 0.02);
  // 内部高密度白色塑胶罐体
  appendBeveledBox(v, idx, 0, 0.62, 0, 1.06, 0.96, 0.90, 0.06);
  // 顶部黑色旋盖
  appendChamferCylinder(v, idx, 0, 1.13, 0, 0.12, 0.12, 0.09, 10, 0.015);
  // 外围防护钢笼（4 根竖管 + 3 圈横围管）
  for (const sx of [-0.56, 0.56]) {
    for (const sz of [-0.48, 0.48]) {
      appendBeveledBox(v, idx, sx, 0.63, sz, 0.045, 0.98, 0.045, 0.008);
    }
  }
  for (const ry of [0.24, 0.62, 1.04]) {
    appendBeveledBox(v, idx, 0, ry,  0.48, 1.16, 0.038, 0.038, 0.006);
    appendBeveledBox(v, idx, 0, ry, -0.48, 1.16, 0.038, 0.038, 0.006);
    appendBeveledBox(v, idx,  0.56, ry, 0, 0.038, 0.038, 1.00, 0.006);
    appendBeveledBox(v, idx, -0.56, ry, 0, 0.038, 0.038, 1.00, 0.006);
  }
  return { name: "ibc_tote", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// 5. 大型工业电缆卷盘（Cable Reel，双侧木轮盘 + 缠绕深色电缆芯 + 中心轴孔）
export function buildCableReelMesh() {
  const v = [], idx = [];
  // 竖立放置（绕 X/Z 放倒更方便，这里做成横向滚动轮盘，用分段圆盘拼出）
  const rOut = 0.72, rCore = 0.44, halfW = 0.36;
  // 借助垂直圆柱转 90° 的等效几何：做成平放或立放皆可，此处做成经典立放于托木上的大卷轴
  // 用 16 边形沿 X 轴排列两片法兰盘和中间卷芯
  const vertsLen = (arr) => arr.length / 8;
  const addDiskX = (cx, rad, thick, segs = 16) => {
    const x0 = cx - thick * 0.5, x1 = cx + thick * 0.5;
    const base = vertsLen(v);
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      v.push(x0, rOut + ca * rad, sa * rad, 0, ca, sa, u, 0);
      v.push(x1, rOut + ca * rad, sa * rad, 0, ca, sa, u, 1);
    }
    for (let i = 0; i < segs; i++) {
      const a = base + i * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, b, c, b, d, c);
    }
    // 两面侧盘
    for (const [px, nx] of [[x0, -1], [x1, 1]]) {
      const cIdx = vertsLen(v);
      v.push(px, rOut, 0, nx, 0, 0, 0.5, 0.5);
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        v.push(px, rOut + ca * rad, sa * rad, nx, 0, 0, 0.5 + ca * 0.5, 0.5 + sa * 0.5);
      }
      for (let i = 0; i < segs; i++) {
        if (nx > 0) idx.push(cIdx, cIdx + 1 + i, cIdx + 2 + i);
        else idx.push(cIdx, cIdx + 2 + i, cIdx + 1 + i);
      }
    }
  };

  addDiskX(-halfW, rOut, 0.08, 16);
  addDiskX( halfW, rOut, 0.08, 16);
  addDiskX(0, rCore, halfW * 2.0 - 0.08, 16);
  // 底部防滚木楔
  appendBeveledBox(v, idx, 0, 0.08, -0.52, 0.88, 0.16, 0.18, 0.02);
  appendBeveledBox(v, idx, 0, 0.08,  0.52, 0.88, 0.16, 0.18, 0.02);

  return { name: "cable_reel", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// 6. 港口防撞橡胶轮胎堆（3 层错落叠放重型卡车轮胎）
export function buildTireStackMesh() {
  const v = [], idx = [];
  const layers = [
    [0.00, 0.14, 0.00],
    [0.05, 0.42, -0.04],
    [-0.04, 0.70, 0.03],
  ];
  for (const [cx, cy, cz] of layers) {
    appendChamferCylinder(v, idx, cx, cy, cz, 0.44, 0.44, 0.27, 16, 0.065);
  }
  return { name: "tire_stack", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// 7. 加强框架工业木货箱（带外框压条与交叉斜撑，GTAO 缝隙立体感极强）
export function buildWoodCrateMesh() {
  const v = [], idx = [];
  const sx = 1.45, sy = 1.15, sz = 1.25;
  // 内凹主箱芯
  appendBeveledBox(v, idx, 0, sy * 0.5 + 0.04, 0, sx - 0.10, sy - 0.10, sz - 0.10, 0.02);
  // 顶部与底部 4 根外包框条
  for (const py of [0.07, sy + 0.01]) {
    appendBeveledBox(v, idx, 0, py,  sz * 0.5 - 0.04, sx, 0.12, 0.09, 0.012);
    appendBeveledBox(v, idx, 0, py, -sz * 0.5 + 0.04, sx, 0.12, 0.09, 0.012);
    appendBeveledBox(v, idx,  sx * 0.5 - 0.04, py, 0, 0.09, 0.12, sz, 0.012);
    appendBeveledBox(v, idx, -sx * 0.5 + 0.04, py, 0, 0.09, 0.12, sz, 0.012);
  }
  // 4 根角立柱
  for (const px of [-sx * 0.5 + 0.045, sx * 0.5 - 0.045]) {
    for (const pz of [-sz * 0.5 + 0.045, sz * 0.5 - 0.045]) {
      appendBeveledBox(v, idx, px, sy * 0.5 + 0.04, pz, 0.11, sy, 0.11, 0.012);
    }
  }
  // 正背面交叉加固斜木条
  for (const pz of [-sz * 0.5 + 0.02, sz * 0.5 - 0.02]) {
    appendOrientedBeam(v, idx, [-sx * 0.44, 0.14, pz], [sx * 0.44, sy - 0.06, pz], 0.09, 0.06);
  }
  return { name: "wood_crate", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// 8. 工业警示反光交通锥（Traffic Cone）
export function buildTrafficConeMesh() {
  const v = [], idx = [];
  appendBeveledBox(v, idx, 0, 0.035, 0, 0.44, 0.07, 0.44, 0.015);
  appendChamferCylinder(v, idx, 0, 0.39, 0, 0.16, 0.042, 0.68, 12, 0.015);
  return { name: "traffic_cone", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}
