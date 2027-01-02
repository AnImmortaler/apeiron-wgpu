// APEIRON-WGPU v0.0.1 港口战斗系统 Hero 级程序化硬表面 CAD 几何库（100% 原创开源，零外部模型）
// 全部几何体输出标准 8-float 格式 [px, py, pz, nx, ny, nz, u, v]，朝向统一为 -Z，直接合批进 Uber-Buffer
import { appendBeveledBox, appendChamferCylinder } from "./bevel_geo.js";
import { WEAPON_STENCIL_UV } from "./harbor_pbr_baker.js";

function computeRadius(verts) {
  let maxR2 = 0;
  for (let i = 0; i < verts.length; i += 8) {
    const r2 = verts[i] * verts[i] + verts[i + 1] * verts[i + 1] + verts[i + 2] * verts[i + 2];
    if (r2 > maxR2) maxR2 = r2;
  }
  return Math.sqrt(maxR2);
}

function norm3(x, y, z) {
  const l = Math.hypot(x, y, z);
  return l > 1e-7 ? [x / l, y / l, z / l] : [0, 1, 0];
}
function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

function triplanarUV(p, n, scale = 1.4) {
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  if (ay >= ax && ay >= az) return [p[0] * scale, p[2] * scale];
  if (ax >= az) return [p[2] * scale, p[1] * scale];
  return [p[0] * scale, p[1] * scale];
}

function pushQuad(v, idx, p0, p1, p2, p3, nOpt = null, uvScale = 1.4) {
  let a = p0, b = p1, c = p2, d = p3;
  let n = nOpt;
  if (!n) {
    const cr = cross3(sub3(b, a), sub3(c, a));
    n = norm3(cr[0], cr[1], cr[2]);
  } else {
    const cr = cross3(sub3(b, a), sub3(c, a));
    if (dot3(cr, n) < 0) { const tmp = b; b = d; d = tmp; }
  }
  const base = v.length / 8;
  const pts = [a, b, c, d];
  for (let i = 0; i < 4; i++) {
    const uv = triplanarUV(pts[i], n, uvScale);
    v.push(pts[i][0], pts[i][1], pts[i][2], n[0], n[1], n[2], uv[0], uv[1]);
  }
  idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

// 8 点倒角八边形截面环（用于多截面隐身装甲放样壳体）
function makeOctRing(z, cx, cy, wx, hy, chTop = 0.045, chBot = 0.035, topNarrow = 0.03, botNarrow = 0.02) {
  const hx = wx * 0.5, hY = hy * 0.5;
  return [
    [cx - hx + chBot + botNarrow, cy - hY,         z],
    [cx + hx - chBot - botNarrow, cy - hY,         z],
    [cx + hx - botNarrow * 0.4,   cy - hY + chBot, z],
    [cx + hx - topNarrow * 0.4,   cy + hY - chTop, z],
    [cx + hx - chTop - topNarrow, cy + hY,         z],
    [cx - hx + chTop + topNarrow, cy + hY,         z],
    [cx - hx + topNarrow * 0.4,   cy + hY - chTop, z],
    [cx - hx + botNarrow * 0.4,   cy - hY + chBot, z],
  ];
}

// 多截面硬表面放样壳体（自动保证全部法线严格朝外 CCW）
function appendLoftedShell(v, idx, rings, capStart = true, capEnd = true, uvScale = 1.4) {
  const nRings = rings.length;
  const nPts = rings[0].length;
  for (let r = 0; r < nRings - 1; r++) {
    const r0 = rings[r], r1 = rings[r + 1];
    let cm = [0, 0, 0];
    for (let i = 0; i < nPts; i++) {
      cm[0] += (r0[i][0] + r1[i][0]); cm[1] += (r0[i][1] + r1[i][1]); cm[2] += (r0[i][2] + r1[i][2]);
    }
    cm = [cm[0] / (2 * nPts), cm[1] / (2 * nPts), cm[2] / (2 * nPts)];
    for (let i = 0; i < nPts; i++) {
      const ni = (i + 1) % nPts;
      const q0 = r0[i], q1 = r0[ni], q2 = r1[ni], q3 = r1[i];
      const fmid = [
        (q0[0] + q1[0] + q2[0] + q3[0]) * 0.25,
        (q0[1] + q1[1] + q2[1] + q3[1]) * 0.25,
        (q0[2] + q1[2] + q2[2] + q3[2]) * 0.25,
      ];
      const cr = cross3(sub3(q1, q0), sub3(q2, q0));
      let n = norm3(cr[0], cr[1], cr[2]);
      if (dot3(n, sub3(fmid, cm)) < 0) n = [-n[0], -n[1], -n[2]];
      pushQuad(v, idx, q0, q1, q2, q3, n, uvScale);
    }
  }
  const capRing = (ring, outDir) => {
    let c = [0, 0, 0];
    for (let i = 0; i < nPts; i++) { c[0] += ring[i][0]; c[1] += ring[i][1]; c[2] += ring[i][2]; }
    c = [c[0] / nPts, c[1] / nPts, c[2] / nPts];
    const cr = cross3(sub3(ring[1], ring[0]), sub3(ring[2], ring[0]));
    let n = norm3(cr[0], cr[1], cr[2]);
    if (dot3(n, outDir) < 0) n = [-n[0], -n[1], -n[2]];
    const ci = v.length / 8;
    const cuv = triplanarUV(c, n, uvScale);
    v.push(c[0], c[1], c[2], n[0], n[1], n[2], cuv[0], cuv[1]);
    const rIdxs = [];
    for (let i = 0; i < nPts; i++) {
      const p = ring[i];
      const uv = triplanarUV(p, n, uvScale);
      rIdxs.push(v.length / 8);
      v.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1]);
    }
    for (let i = 0; i < nPts; i++) {
      const ni = (i + 1) % nPts;
      const e1 = sub3(ring[i], c), e2 = sub3(ring[ni], c);
      if (dot3(cross3(e1, e2), n) >= 0) idx.push(ci, rIdxs[i], rIdxs[ni]);
      else idx.push(ci, rIdxs[ni], rIdxs[i]);
    }
  };
  const centerOf = (ring) => {
    let c = [0, 0, 0];
    for (let i = 0; i < nPts; i++) { c[0] += ring[i][0]; c[1] += ring[i][1]; c[2] += ring[i][2]; }
    return [c[0] / nPts, c[1] / nPts, c[2] / nPts];
  };
  if (capStart) capRing(rings[0], sub3(centerOf(rings[0]), centerOf(rings[1])));
  if (capEnd) capRing(rings[nRings - 1], sub3(centerOf(rings[nRings - 1]), centerOf(rings[nRings - 2])));
}

// 车削回转体（支持翼型涵道、阶梯减速器髋鼓、枪管消焰器、FLIR 光电球）
function appendLathe(v, idx, cx, cy, cz, profile, segs = 18, axis = "y", closedLoop = false, uvScale = 1.6) {
  const pts = closedLoop ? [...profile, profile[0]] : profile;
  const nSegs = pts.length - 1;
  const xfp = (x, y, z) => {
    if (axis === "x") return [cx + y, cy - x, cz + z];
    if (axis === "z") return [cx + x, cy - z, cz + y];
    return [cx + x, cy + y, cz + z];
  };
  const xfn = (x, y, z) => {
    if (axis === "x") return norm3(y, -x, z);
    if (axis === "z") return norm3(x, -z, y);
    return norm3(x, y, z);
  };
  for (let k = 0; k < nSegs; k++) {
    const [r0, y0] = pts[k], [r1, y1] = pts[k + 1];
    const dr = r1 - r0, dy = y1 - y0;
    const segL = Math.hypot(dr, dy);
    if (segL < 1e-6) continue;
    const nr = dy / segL, ny = -dr / segL;
    const v0 = (k / Math.max(1, nSegs)) * uvScale;
    const v1 = ((k + 1) / Math.max(1, nSegs)) * uvScale;
    const base = v.length / 8;
    const stride = segs + 1;
    for (const [rc, yc, vc] of [[r0, y0, v0], [r1, y1, v1]]) {
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const p = xfp(ca * rc, yc, sa * rc);
        const n = xfn(ca * nr, ny, sa * nr);
        v.push(p[0], p[1], p[2], n[0], n[1], n[2], (i / segs) * uvScale, vc);
      }
    }
    for (let i = 0; i < segs; i++) {
      const a = base + i, bI = a + 1, c = a + stride, d = c + 1;
      const pA = [v[a * 8], v[a * 8 + 1], v[a * 8 + 2]];
      const pB = [v[bI * 8], v[bI * 8 + 1], v[bI * 8 + 2]];
      const pC = [v[c * 8], v[c * 8 + 1], v[c * 8 + 2]];
      const nA = [v[a * 8 + 3], v[a * 8 + 4], v[a * 8 + 5]];
      if (dot3(cross3(sub3(pC, pA), sub3(pB, pA)), nA) >= 0) {
        idx.push(a, c, bI, bI, c, d);
      } else {
        idx.push(a, bI, c, bI, d, c);
      }
    }
  }
}

function appendAxisCylinder(v, idx, cx, cy, cz, rBot, rTop, h, segs = 14, ch = 0.008, axis = "y") {
  const c = Math.min(ch, h * 0.22, Math.min(rBot, rTop) * 0.35);
  const y0 = -h * 0.5, y1 = h * 0.5;
  appendLathe(v, idx, cx, cy, cz, [
    [0, y0], [Math.max(0.001, rBot - c), y0], [rBot, y0 + c],
    [rTop, y1 - c], [Math.max(0.001, rTop - c), y1], [0, y1]
  ], segs, axis, false, 1.4);
}

// 空间定向方钢/碳纤桁架支撑杆
function appendOrientedStrut(v, idx, p0, p1, wThick, hThick, uvScale = 1.6) {
  const d = sub3(p1, p0);
  const L = Math.hypot(d[0], d[1], d[2]);
  if (L < 1e-4) return;
  const ax = [d[0] / L, d[1] / L, d[2] / L];
  const up = Math.abs(ax[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
  const rCr = cross3(up, ax);
  const rx = norm3(rCr[0], rCr[1], rCr[2]);
  const uCr = cross3(ax, rx);
  const ux = norm3(uCr[0], uCr[1], uCr[2]);
  const hw = wThick * 0.5, hh = hThick * 0.5;
  const ring = (t) => {
    const c = [p0[0] + d[0] * t, p0[1] + d[1] * t, p0[2] + d[2] * t];
    return [
      [c[0] - rx[0] * hw - ux[0] * hh, c[1] - rx[1] * hw - ux[1] * hh, c[2] - rx[2] * hw - ux[2] * hh],
      [c[0] + rx[0] * hw - ux[0] * hh, c[1] + rx[1] * hw - ux[1] * hh, c[2] + rx[2] * hw - ux[2] * hh],
      [c[0] + rx[0] * hw + ux[0] * hh, c[1] + rx[1] * hw + ux[1] * hh, c[2] + rx[2] * hw + ux[2] * hh],
      [c[0] - rx[0] * hw + ux[0] * hh, c[1] - rx[1] * hw + ux[1] * hh, c[2] - rx[2] * hw + ux[2] * hh],
    ];
  };
  const r0 = ring(0), r1 = ring(1);
  pushQuad(v, idx, r0[0], r0[1], r1[1], r1[0], [-ux[0], -ux[1], -ux[2]], uvScale);
  pushQuad(v, idx, r0[1], r0[2], r1[2], r1[1], rx, uvScale);
  pushQuad(v, idx, r0[2], r0[3], r1[3], r1[2], ux, uvScale);
  pushQuad(v, idx, r0[3], r0[0], r1[0], r1[3], [-rx[0], -rx[1], -rx[2]], uvScale);
  pushQuad(v, idx, r0[3], r0[2], r0[1], r0[0], [-ax[0], -ax[1], -ax[2]], uvScale);
  pushQuad(v, idx, r1[0], r1[1], r1[2], r1[3], ax, uvScale);
}

// 3D 样条圆管扫掠（防扭转平行标架，用于防滚架、起落架、油管与 3D 螺旋避震弹簧）
function appendTubePath(v, idx, pts, radius, segs = 8) {
  const nPts = pts.length;
  if (nPts < 2) return;
  const base = v.length / 8;
  const stride = segs + 1;
  const t0 = norm3(...sub3(pts[1], pts[0]));
  const up = Math.abs(t0[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
  let nVec = norm3(...cross3(up, t0));
  let bVec = norm3(...cross3(t0, nVec));

  for (let k = 0; k < nPts; k++) {
    const tang = k === 0 ? norm3(...sub3(pts[1], pts[0]))
      : (k === nPts - 1 ? norm3(...sub3(pts[nPts - 1], pts[nPts - 2])) : norm3(...sub3(pts[k + 1], pts[k - 1])));
    const dTN = dot3(nVec, tang);
    nVec = norm3(nVec[0] - tang[0] * dTN, nVec[1] - tang[1] * dTN, nVec[2] - tang[2] * dTN);
    bVec = norm3(...cross3(tang, nVec));
    const c = pts[k];
    const vv = (k / (nPts - 1)) * 3.0;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nv = norm3(nVec[0] * ca + bVec[0] * sa, nVec[1] * ca + bVec[1] * sa, nVec[2] * ca + bVec[2] * sa);
      v.push(c[0] + nv[0] * radius, c[1] + nv[1] * radius, c[2] + nv[2] * radius, nv[0], nv[1], nv[2], i / segs, vv);
    }
  }
  for (let k = 0; k < nPts - 1; k++) {
    for (let i = 0; i < segs; i++) {
      const a = base + k * stride + i, bI = a + 1, c = a + stride, d = c + 1;
      const pA = [v[a * 8], v[a * 8 + 1], v[a * 8 + 2]];
      const pB = [v[bI * 8], v[bI * 8 + 1], v[bI * 8 + 2]];
      const pC = [v[c * 8], v[c * 8 + 1], v[c * 8 + 2]];
      const nA = [v[a * 8 + 3], v[a * 8 + 4], v[a * 8 + 5]];
      if (dot3(cross3(sub3(pB, pA), sub3(pC, pA)), nA) >= 0) idx.push(a, bI, c, bI, d, c);
      else idx.push(a, c, bI, bI, c, d);
    }
  }
}

function appendHelicalSpring(v, idx, p0, p1, coilR = 0.021, wireR = 0.0045, turns = 5.5, segsPerTurn = 9, wireSegs = 5) {
  const d = sub3(p1, p0);
  const L = Math.hypot(d[0], d[1], d[2]);
  if (L < 1e-4) return;
  const ax = [d[0] / L, d[1] / L, d[2] / L];
  const up = Math.abs(ax[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
  const rx = norm3(...cross3(up, ax));
  const ux = norm3(...cross3(ax, rx));
  const steps = Math.floor(turns * segsPerTurn);
  const pts = [];
  for (let s = 0; s <= steps; s++) {
    const u = s / steps;
    const ang = u * turns * Math.PI * 2;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    pts.push([
      p0[0] + ax[0] * (u * L) + (rx[0] * ca + ux[0] * sa) * coilR,
      p0[1] + ax[1] * (u * L) + (rx[1] * ca + ux[1] * sa) * coilR,
      p0[2] + ax[2] * (u * L) + (rx[2] * ca + ux[2] * sa) * coilR,
    ]);
  }
  appendTubePath(v, idx, pts, wireR, wireSegs);
}

function appendPropBlade(v, idx, cx, cy, cz, yaw, rStart, rEnd, chord, thick) {
  const ca = Math.cos(yaw), sa = Math.sin(yaw);
  const pt = (r, cOff, yOff, twist) => {
    const ct = Math.cos(twist), st = Math.sin(twist);
    return [cx + ca * r - sa * (cOff * ct), cy + cOff * st + yOff, cz + sa * r + ca * (cOff * ct)];
  };
  const segs = 5;
  const rings = [];
  for (let s = 0; s <= segs; s++) {
    const u = s / segs;
    const r = rStart + (rEnd - rStart) * u;
    const ch = chord * (0.58 + 0.62 * Math.sin(u * Math.PI * 0.88));
    const tw = 0.30 * (1 - 0.56 * u);
    const th = thick * (1 - 0.52 * u);
    rings.push([
      pt(r, -ch * 0.50, 0, tw),
      pt(r, -ch * 0.16, -th * 0.45, tw),
      pt(r,  ch * 0.22, -th * 0.40, tw),
      pt(r,  ch * 0.50, 0, tw),
      pt(r,  ch * 0.20,  th * 0.55, tw),
      pt(r, -ch * 0.16,  th * 0.60, tw),
    ]);
  }
  appendLoftedShell(v, idx, rings, true, true, 2.4);
}


// ==============================================================================
// Multi-Color + Baked Cavity AO CAD 辅助器（单网格内自由分色 + 缝隙接触压暗，零运行开销！）
// ==============================================================================
class CADBuilder {
  constructor() {
    this.v = [];
    this.c = [];
    this.idx = [];
  }
  part(rgb, ao, fn) {
    const startVert = this.v.length / 8;
    fn(this.v, this.idx);
    const endVert = this.v.length / 8;
    const r = rgb[0], g = rgb[1], b = rgb[2];
    for (let k = startVert; k < endVert; k++) {
      const ny = this.v[k * 8 + 4];
      const hemi = 0.88 + 0.12 * (ny * 0.5 + 0.5);
      this.c.push(r, g, b, Math.max(0.18, Math.min(1.0, ao * hemi)));
    }
  }
  // 支持逐顶点烘焙折痕/指缝/袖口凹槽 AO（零运行时消耗，直接拉出 ZBrush 级立体雕刻层次！）
  partWithVertexAO(rgb, fn) {
    const startVert = this.v.length / 8;
    const aoArr = [];
    fn(this.v, this.idx, aoArr);
    const endVert = this.v.length / 8;
    const r = rgb[0], g = rgb[1], b = rgb[2];
    for (let k = startVert; k < endVert; k++) {
      const locIdx = k - startVert;
      const ny = this.v[k * 8 + 4];
      const hemi = 0.86 + 0.14 * (ny * 0.5 + 0.5);
      const vAo = locIdx < aoArr.length ? aoArr[locIdx] : 0.94;
      this.c.push(r, g, b, Math.max(0.16, Math.min(1.0, vAo * hemi)));
    }
  }
  finish(name) {
    return {
      name,
      vertices: new Float32Array(this.v),
      colors: new Float32Array(this.c),
      indices: new Uint32Array(this.idx),
      radius: computeRadius(this.v),
    };
  }
}

// 在给定圆弧或矩形面上生成精确 UV [0..1] 的光学曲面镜片网格
function appendCurvedLensQuad(v, idx, cx, cy, cz, halfW, halfH, curveDepth = 0.008, segX = 10, segY = 6) {
  const base = v.length / 8;
  const stride = segX + 1;
  for (let j = 0; j <= segY; j++) {
    const tv = j / segY;
    const ly = (tv * 2 - 1) * halfH;
    for (let i = 0; i <= segX; i++) {
      const tu = i / segX;
      const lx = (tu * 2 - 1) * halfW;
      const nxCurve = Math.sin((tu - 0.5) * 0.9);
      const lz = Math.cos((tu - 0.5) * 1.4) * curveDepth - curveDepth;
      const n = norm3(nxCurve * 0.28, (tv - 0.5) * 0.12, 1.0);
      v.push(cx + lx, cy + ly, cz + lz, n[0], n[1], n[2], tu, 1.0 - tv);
    }
  }
  for (let j = 0; j < segY; j++) {
    for (let i = 0; i < segX; i++) {
      const a = base + j * stride + i;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
  }
}


// ==============================================================================
// 有机平滑法线曲面放样（专攻解剖级战术手套、指节弯曲与防雨夹克褶皱，彻底告别机械积木手！）
// ==============================================================================
function makeAnatRing(center, rxVec, ryVec, radX, radY, segs = 12, pinch = 0.0, foldAmp = 0.0, foldFreq = 3.0, foldPhase = 0.0) {
  const ring = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    const fold = foldAmp !== 0.0 ? (1.0 + foldAmp * Math.sin(a * foldFreq + foldPhase)) : 1.0;
    // pinch > 0 使手背微隆、手心微凹平，形成真实解剖手掌/手指横截面
    const sq = pinch !== 0.0 ? (1.0 - pinch * Math.max(0, -sa)) : 1.0;
    const xOff = ca * radX * fold;
    const yOff = sa * radY * sq * fold;
    ring.push([
      center[0] + rxVec[0] * xOff + ryVec[0] * yOff,
      center[1] + rxVec[1] * xOff + ryVec[1] * yOff,
      center[2] + rxVec[2] * xOff + ryVec[2] * yOff,
    ]);
  }
  return ring;
}

// 沿 3D 骨架路径构建平滑渐变法线的有机管道（支持每节点独立椭圆宽高、挤压与衣袖褶皱！）
function appendSmoothOrganicTube(v, idx, nodes, segs = 12, capStart = true, capEnd = true, uvScale = 2.6) {
  const nN = nodes.length;
  if (nN < 2) return;
  const rings = [];
  const t0 = norm3(...sub3(nodes[1].p, nodes[0].p));
  const upInit = Math.abs(t0[1]) > 0.94 ? [1, 0, 0] : [0, 1, 0];
  let rVec = norm3(...cross3(upInit, t0));
  let uVec = norm3(...cross3(t0, rVec));

  for (let k = 0; k < nN; k++) {
    const tang = k === 0 ? norm3(...sub3(nodes[1].p, nodes[0].p))
      : (k === nN - 1 ? norm3(...sub3(nodes[nN - 1].p, nodes[nN - 2].p)) : norm3(...sub3(nodes[k + 1].p, nodes[k - 1].p)));
    const dRT = dot3(rVec, tang);
    rVec = norm3(rVec[0] - tang[0] * dRT, rVec[1] - tang[1] * dRT, rVec[2] - tang[2] * dRT);
    uVec = norm3(...cross3(tang, rVec));
    const nd = nodes[k];
    rings.push(makeAnatRing(
      nd.p, rVec, uVec,
      nd.rx, nd.ry !== undefined ? nd.ry : nd.rx,
      segs, nd.pinch || 0.0, nd.fold || 0.0, nd.foldFreq || 3.0, nd.foldPhase || k * 0.9
    ));
  }

  // 计算每个顶点的平滑法线（外向径向 + 轴向斜率精确合成）
  const base = v.length / 8;
  const stride = segs + 1;
  for (let k = 0; k < nN; k++) {
    const c = nodes[k].p;
    const vv = (k / (nN - 1)) * uvScale;
    for (let i = 0; i <= segs; i++) {
      const ii = i % segs;
      const p = rings[k][ii];
      const pPrev = rings[k][(ii + segs - 1) % segs];
      const pNext = rings[k][(ii + 1) % segs];
      const tCirc = sub3(pNext, pPrev);
      const tAxis = k === 0 ? sub3(rings[1][ii], p)
        : (k === nN - 1 ? sub3(p, rings[nN - 2][ii]) : sub3(rings[k + 1][ii], rings[k - 1][ii]));
      let n = norm3(...cross3(tCirc, tAxis));
      if (dot3(n, sub3(p, c)) < 0) n = [-n[0], -n[1], -n[2]];
      v.push(p[0], p[1], p[2], n[0], n[1], n[2], (i / segs) * uvScale * 0.65, vv);
    }
  }
  for (let k = 0; k < nN - 1; k++) {
    for (let i = 0; i < segs; i++) {
      const a = base + k * stride + i, bI = a + 1, c = a + stride, d = c + 1;
      const pA = [v[a * 8], v[a * 8 + 1], v[a * 8 + 2]];
      const pB = [v[bI * 8], v[bI * 8 + 1], v[bI * 8 + 2]];
      const pC = [v[c * 8], v[c * 8 + 1], v[c * 8 + 2]];
      const nA = [v[a * 8 + 3], v[a * 8 + 4], v[a * 8 + 5]];
      if (dot3(cross3(sub3(pB, pA), sub3(pC, pA)), nA) >= 0) idx.push(a, bI, c, bI, d, c);
      else idx.push(a, c, bI, bI, c, d);
    }
  }
  const emitCap = (ring, center, outDir) => {
    const n = norm3(...outDir);
    const ci = v.length / 8;
    v.push(center[0], center[1], center[2], n[0], n[1], n[2], 0.5, 0.5);
    const rIdxs = [];
    for (let i = 0; i < segs; i++) {
      const p = ring[i];
      rIdxs.push(v.length / 8);
      v.push(p[0], p[1], p[2], n[0], n[1], n[2], 0.5, 0.5);
    }
    for (let i = 0; i < segs; i++) {
      const ni = (i + 1) % segs;
      if (dot3(cross3(sub3(ring[i], center), sub3(ring[ni], center)), n) >= 0) idx.push(ci, rIdxs[i], rIdxs[ni]);
      else idx.push(ci, rIdxs[ni], rIdxs[i]);
    }
  };
  if (capStart) emitCap(rings[0], nodes[0].p, sub3(nodes[0].p, nodes[1].p));
  if (capEnd) emitCap(rings[nN - 1], nodes[nN - 1].p, sub3(nodes[nN - 1].p, nodes[nN - 2].p));
}

// 3 指节解剖级弯曲手指（自动生成指根关节隆起、中指节微收与圆润指尖！）
function appendSculptedFinger(v, idx, p0, p1, p2, p3, baseR = 0.0095, segs = 10) {
  appendSmoothOrganicTube(v, idx, [
    { p: p0, rx: baseR * 1.06, ry: baseR * 0.96 },
    { p: p1, rx: baseR * 1.02, ry: baseR * 0.94 },
    { p: p2, rx: baseR * 0.90, ry: baseR * 0.84 },
    { p: p3, rx: baseR * 0.72, ry: baseR * 0.66 },
  ], segs, true, true, 3.0);
}

// ==============================================================================
// v1.6.2 战术工业 级纯代码手部与衣袖雕塑引擎：
//   1) 超椭圆手背/手心高度场 + 曲面贴合投影护甲（边缘沉入表皮 -2.2mm 并烘焙深 AO，彻底消灭浮块拼装感）
//   2) 关节角平分面裁切 3 指节弯曲手指（16 瓣多区着色，弯折内侧零自交穿模 + 独立虎口蹼面）
//   3) 局部高斯包络折皱 + 12 瓣罗纹松紧袖口 + 凸起压胶缝双侧深 AO（彻底消灭周期波浪水管感）
// ==============================================================================
function signedPow(x, p) {
  return Math.sign(x) * Math.pow(Math.abs(x), p);
}
function smoothstep01(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// 通用高密 2D 参数曲面贴片网格（带逐顶点颜色与 AO，用于手背硬壳指节甲、护筋条、缝线与掌根垫）
function appendParametricPatch(b, uVals, vVals, evalFn, flipWinding = false) {
  const nu = uVals.length, nv = vVals.length;
  const startV = b.v.length / 8;
  const pts = [];
  const cols = [];
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const res = evalFn(uVals[i], vVals[j]);
      pts.push(res.p);
      cols.push(res.rgba);
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const k = j * nu + i;
      const p = pts[k];
      const pL = pts[j * nu + Math.max(0, i - 1)];
      const pR = pts[j * nu + Math.min(nu - 1, i + 1)];
      const pD = pts[Math.max(0, j - 1) * nu + i];
      const pU = pts[Math.min(nv - 1, j + 1) * nu + i];
      const tu = sub3(pR, pL);
      const tv = sub3(pU, pD);
      let n = norm3(...cross3(tu, tv));
      if (flipWinding) n = [-n[0], -n[1], -n[2]];
      b.v.push(p[0], p[1], p[2], n[0], n[1], n[2], (i / (nu - 1)) * 1.4, (j / (nv - 1)) * 1.4);
      const c = cols[k];
      b.c.push(c[0], c[1], c[2], c[3]);
    }
  }
  for (let j = 0; j < nv - 1; j++) {
    for (let i = 0; i < nu - 1; i++) {
      const a = startV + j * nu + i;
      const bI = a + 1, c = a + nu, d = c + 1;
      if (!flipWinding) b.idx.push(a, bI, d, a, d, c);
      else b.idx.push(a, d, bI, a, c, d);
    }
  }
}

// 辅助：逐顶点自定义颜色/AO 的高密有机环形放样（支持任意每圈点数与独立每个顶点的颜色与凹槽 AO！）
function appendColoredRingLoft(b, rings, ringRGBAs, capStart = false, capEnd = false, uvScale = 2.8) {
  const nR = rings.length;
  const segs = rings[0].length;
  const stride = segs + 1;
  const base = b.v.length / 8;

  for (let k = 0; k < nR; k++) {
    const ring = rings[k];
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < segs; i++) { cx += ring[i][0]; cy += ring[i][1]; cz += ring[i][2]; }
    cx /= segs; cy /= segs; cz /= segs;
    const vv = (k / Math.max(1, nR - 1)) * uvScale;
    for (let i = 0; i <= segs; i++) {
      const ii = i % segs;
      const p = ring[ii];
      const pPrev = ring[(ii + segs - 1) % segs];
      const pNext = ring[(ii + 1) % segs];
      const tC = sub3(pNext, pPrev);
      const tA = k === 0 ? sub3(rings[1][ii], p)
        : (k === nR - 1 ? sub3(p, rings[nR - 2][ii]) : sub3(rings[k + 1][ii], rings[k - 1][ii]));
      let n = norm3(...cross3(tC, tA));
      if (dot3(n, [p[0] - cx, p[1] - cy, p[2] - cz]) < 0) n = [-n[0], -n[1], -n[2]];
      b.v.push(p[0], p[1], p[2], n[0], n[1], n[2], (i / segs) * uvScale * 0.72, vv);
      const col = ringRGBAs[k][ii];
      const hemi = 0.87 + 0.13 * (n[1] * 0.5 + 0.5);
      b.c.push(col[0], col[1], col[2], Math.max(0.16, Math.min(1.0, col[3] * hemi)));
    }
  }
  for (let k = 0; k < nR - 1; k++) {
    for (let i = 0; i < segs; i++) {
      const a = base + k * stride + i, bI = a + 1, c = a + stride, d = c + 1;
      const pA = [b.v[a * 8], b.v[a * 8 + 1], b.v[a * 8 + 2]];
      const pB = [b.v[bI * 8], b.v[bI * 8 + 1], b.v[bI * 8 + 2]];
      const pC = [b.v[c * 8], b.v[c * 8 + 1], b.v[c * 8 + 2]];
      const nA = [b.v[a * 8 + 3], b.v[a * 8 + 4], b.v[a * 8 + 5]];
      if (dot3(cross3(sub3(pB, pA), sub3(pC, pA)), nA) >= 0) b.idx.push(a, bI, c, bI, d, c);
      else b.idx.push(a, c, bI, bI, c, d);
    }
  }
  const emitCap = (ring, cols, outDir, capAO) => {
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < segs; i++) { cx += ring[i][0]; cy += ring[i][1]; cz += ring[i][2]; }
    const center = [cx / segs, cy / segs, cz / segs];
    const n = norm3(...outDir);
    const ci = b.v.length / 8;
    b.v.push(center[0], center[1], center[2], n[0], n[1], n[2], 0.5, 0.5);
    b.c.push(cols[0][0], cols[0][1], cols[0][2], capAO);
    const rIdxs = [];
    for (let i = 0; i < segs; i++) {
      rIdxs.push(b.v.length / 8);
      b.v.push(ring[i][0], ring[i][1], ring[i][2], n[0], n[1], n[2], 0.5, 0.5);
      b.c.push(cols[i][0], cols[i][1], cols[i][2], capAO);
    }
    for (let i = 0; i < segs; i++) {
      const ni = (i + 1) % segs;
      if (dot3(cross3(sub3(ring[i], center), sub3(ring[ni], center)), n) >= 0) b.idx.push(ci, rIdxs[i], rIdxs[ni]);
      else b.idx.push(ci, rIdxs[ni], rIdxs[i]);
    }
  };
  if (capStart) {
    let c0 = [0, 0, 0], c1 = [0, 0, 0];
    for (let i = 0; i < segs; i++) {
      c0[0] += rings[0][i][0]; c0[1] += rings[0][i][1]; c0[2] += rings[0][i][2];
      c1[0] += rings[1][i][0]; c1[1] += rings[1][i][1]; c1[2] += rings[1][i][2];
    }
    emitCap(rings[0], ringRGBAs[0], sub3(c0, c1), 0.34);
  }
  if (capEnd) {
    let cA = [0, 0, 0], cB = [0, 0, 0];
    for (let i = 0; i < segs; i++) {
      cA[0] += rings[nR - 1][i][0]; cA[1] += rings[nR - 1][i][1]; cA[2] += rings[nR - 1][i][2];
      cB[0] += rings[nR - 2][i][0]; cB[1] += rings[nR - 2][i][1]; cB[2] += rings[nR - 2][i][2];
    }
    emitCap(rings[nR - 1], ringRGBAs[nR - 1], sub3(cA, cB), 0.50);
  }
}

// 16 瓣角平分面裁切 3 指节战术手套手指（弯折内侧不挤穿 + 手背/掌心/侧幅/指背垫/指尖缝线多区着色！）
const FINGER_ANGLES = [12, 34, 44, 68, 90, 112, 136, 146, 168, 192, 220, 245, 270, 295, 320, 348].map(a => a * Math.PI / 180);

function appendMiteredGloveFinger(b, p0, p1, p2, p3, dorsalHint, rads, palette, hasPads = true) {
  const { dorsal: cDors, palm: cPalm, side: cSide, pad: cPad, edge: cEdge, stitch: cStitch } = palette;
  const pts = [p0, p1, p2, p3];
  const dirs = [
    norm3(...sub3(p1, p0)),
    norm3(...sub3(p2, p1)),
    norm3(...sub3(p3, p2)),
  ];
  const lens = [
    Math.hypot(...sub3(p1, p0)),
    Math.hypot(...sub3(p2, p1)),
    Math.hypot(...sub3(p3, p2)),
  ];
  // 构造每节局部正交基底 (uDorsal 朝手指背侧, uSide 朝手指宽侧, dir 沿指骨方向)
  const makeFrame = (dir, dHint) => {
    const sRaw = cross3(dHint, dir);
    const uSide = Math.hypot(...sRaw) > 1e-5 ? norm3(...sRaw) : [0, 0, 1];
    const uDors = norm3(...cross3(dir, uSide));
    return { dir, uDors, uSide };
  };
  const f0 = makeFrame(dirs[0], dorsalHint);
  const f1 = makeFrame(dirs[1], f0.uDors);
  const f2 = makeFrame(dirs[2], f1.uDors);
  const frames = [f0, f1, f2];

  // 相邻指骨角平分面法线（裁切弯折内侧防止自交穿模！）
  const bisectors = [
    norm3(dirs[0][0] + dirs[1][0], dirs[0][1] + dirs[1][1], dirs[0][2] + dirs[1][2]),
    norm3(dirs[1][0] + dirs[2][0], dirs[1][1] + dirs[2][1], dirs[1][2] + dirs[2][2]),
  ];

  const rings = [];
  const ringCols = [];
  const emitRing = (center, fr, rW, rH, opts = {}) => {
    const ring = [];
    const cols = [];
    const kD = opts.kD || 1.0;
    const kP = opts.kP || 1.0;
    const padBoost = opts.pad ? 0.0014 : 0.0;
    const aoBase = opts.ao !== undefined ? opts.ao : 0.96;
    const aoPalm = opts.aoP !== undefined ? opts.aoP : 1.0;

    for (let q = 0; q < FINGER_ANGLES.length; q++) {
      const a = FINGER_ANGLES[q];
      const ca = Math.cos(a), sa = Math.sin(a);
      // sa > 0 = 手指背侧 (uDors), sa < 0 = 手指掌面 (握持侧)
      const isDors = q >= 1 && q <= 7;
      const isTop  = q >= 2 && q <= 6;
      const sideX = rW * ca + (opts.pad && isTop ? ca * padBoost : 0);
      const dorsY = sa > 0
        ? (rH * 0.96 * sa * (isTop ? kD : 1 + (kD - 1) * 0.4) + (opts.pad && isTop ? sa * padBoost : 0))
        : (rH * 0.98 * sa * kP);
      let vx = center[0] + fr.uSide[0] * sideX + fr.uDors[0] * dorsY;
      let vy = center[1] + fr.uSide[1] * sideX + fr.uDors[1] * dorsY;
      let vz = center[2] + fr.uSide[2] * sideX + fr.uDors[2] * dorsY;

      // 角平分面裁切（杜绝指节弯曲内侧折叠穿透！）
      if (opts.clipNext !== undefined) {
        const j = opts.clipNext;
        const g = bisectors[j];
        const vDir = dirs[j];
        const dist = (vx - pts[j + 1][0]) * g[0] + (vy - pts[j + 1][1]) * g[1] + (vz - pts[j + 1][2]) * g[2];
        const denom = dot3(vDir, g);
        if (dist > 0 && Math.abs(denom) > 0.15) {
          const s = dist / denom;
          vx -= vDir[0] * s; vy -= vDir[1] * s; vz -= vDir[2] * s;
        }
      }
      if (opts.clipPrev !== undefined) {
        const j = opts.clipPrev;
        const g = bisectors[j];
        const vDir = dirs[j + 1];
        const dist = (vx - pts[j + 1][0]) * g[0] + (vy - pts[j + 1][1]) * g[1] + (vz - pts[j + 1][2]) * g[2];
        const denom = dot3(vDir, g);
        if (dist < 0 && Math.abs(denom) > 0.15) {
          const s = dist / denom;
          vx -= vDir[0] * s; vy -= vDir[1] * s; vz -= vDir[2] * s;
        }
      }
      ring.push([vx, vy, vz]);

      // 多区色彩与缝隙 AO
      let rgb = isDors ? cDors : (q >= 10 && q <= 14 ? cPalm : cSide);
      let ao = aoBase;
      if (opts.pad && isTop) rgb = cPad;
      else if (opts.patch && isTop) { rgb = cSide; ao *= 0.88; }
      if ((opts.pad && isDors && !isTop) || (opts.edge && isDors)) rgb = cEdge;
      if (opts.stitch && isDors) { rgb = cStitch; ao *= 0.80; }
      if (q === 0 || q === 8 || q === 9 || q === 15) ao *= 0.72; // 两侧指缝压暗
      if (q >= 9) ao *= aoPalm;
      cols.push([rgb[0], rgb[1], rgb[2], ao]);
    }
    rings.push(ring);
    ringCols.push(cols);
  };

  const lerp3 = (a, c, t) => [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t, a[2] + (c[2] - a[2]) * t];
  // 指根延伸进掌骨内部避免脱节（根部压暗 AO=0.48）
  const rootPos = [p0[0] - dirs[0][0] * 0.008, p0[1] - dirs[0][1] * 0.008, p0[2] - dirs[0][2] * 0.008];
  emitRing(rootPos, f0, rads[0] * 1.04, rads[0] * 0.96, { clipNext: 0, ao: 0.48 });

  // 逐节生成（近节、中节、末节 + 关节过渡环）
  const segStops = [0.16, 0.28, 0.72, 0.84];
  for (let m = 0; m < 3; m++) {
    const fr = frames[m];
    const rA = rads[m], rB = rads[m + 1];
    if (m > 0) {
      // 关节背侧微隆 + 内弯暗折痕（aoP = 0.54）
      const midDors = norm3(frames[m - 1].uDors[0] + fr.uDors[0], frames[m - 1].uDors[1] + fr.uDors[1], frames[m - 1].uDors[2] + fr.uDors[2]);
      const jFr = makeFrame(bisectors[m - 1], midDors);
      emitRing(pts[m], jFr, rA * 1.05, rA * 1.02, { kD: 1.15, ao: 0.92, aoP: 0.52, patch: m === 1 });
    }
    if (m < 2) {
      for (let e = 0; e < segStops.length; e++) {
        const w = segStops[e];
        const r = (rA + (rB - rA) * w) * (1.0 - 0.05 * Math.sin(Math.PI * w));
        emitRing(lerp3(pts[m], pts[m + 1], w), fr, r, r * 0.94, {
          clipNext: m,
          clipPrev: m > 0 ? m - 1 : undefined,
          pad: hasPads && (e === 1 || e === 2),
          edge: hasPads && (e === 0 || e === 3),
          ao: m === 0 ? 0.84 + 0.14 * w : 0.96,
        });
      }
    } else {
      // 末节指肚与圆润压平指尖 + 指背缝线
      emitRing(lerp3(p2, p3, 0.25), fr, rA * 0.97, rA * 0.92, { clipPrev: 1, stitch: true, ao: 0.95 });
      emitRing(lerp3(p2, p3, 0.55), fr, (rA + rB) * 0.50, (rA + rB) * 0.45, { clipPrev: 1, kP: 1.06, ao: 0.94 });
      for (const ang of [0.2, 0.72, 1.18]) {
        const tipDist = Math.max(0.002, lens[2] - rB * 0.95) + rB * 0.98 * Math.sin(ang);
        const rr = rB * Math.cos(ang);
        emitRing([p2[0] + dirs[2][0] * tipDist, p2[1] + dirs[2][1] * tipDist, p2[2] + dirs[2][2] * tipDist], fr, rr * 1.04, rr * 0.88, { kP: 1.05, ao: 0.90 });
      }
    }
  }
  appendColoredRingLoft(b, rings, ringCols, true, true, 3.0);
}

// 局部高斯包络真实折皱 + 12 瓣罗纹松紧袖口 + 双侧凸起压胶缝（彻底告别光滑水管与周期波浪！）
function appendTacticalSleeve(b, axisLen, zStart, palette, baseRx = 0.041, baseRy = 0.035) {
  const { jacket: cJak, bandA: cBandA, bandB: cBandB, cuffRib: cRib, shadow: cShad } = palette;
  // 28 点周向角度，在 75°（外上缝）和 255°（内下缝）两侧各插入紧密夹缝点以拉出压胶布缝阴影！
  const degs = [];
  for (let i = 0; i < 24; i++) {
    degs.push(i * 15);
    if (i === 4 || i === 16) degs.push(i * 15 + 11.5);
    if (i === 5 || i === 17) degs.push(i * 15 + 3.5);
  }
  degs.sort((a, c) => a - c);
  const nV = degs.length;
  const seamA = degs.indexOf(75);
  const seamB = degs.indexOf(255);

  const zEnd = zStart + axisLen;
  // 袖口内套暗圈 -> 翻折沿 -> 12 瓣罗纹松紧口 -> 紧致束口 -> 局部高斯折皱主袖筒
  const zSpecs = [
    [zStart - 0.006, 0], // 内套极暗阴影圈
    [zStart,         1], // 翻折厚袖沿外缘
    [zStart + 0.004, 2],
    [zStart + 0.010, 3], // 12 瓣罗纹松紧口
    [zStart + 0.016, 3],
    [zStart + 0.022, 3],
    [zStart + 0.026, 4], // 罗纹收口凹槽
    [zStart + 0.030, 5], // 主面料起鼓
  ];
  const steps = Math.ceil((zEnd - (zStart + 0.036)) / 0.009);
  for (let s = 0; s <= steps; s++) {
    zSpecs.push([zStart + 0.036 + (zEnd - (zStart + 0.036)) * (s / steps), 6]);
  }

  const rings = [];
  const ringCols = [];
  let vSeed = 11;
  const vNoise = () => { vSeed = (vSeed * 16807) % 2147483647; return (vSeed / 2147483647) - 0.5; };

  for (const [z, kind] of zSpecs) {
    const ring = [];
    const cols = [];
    for (let o = 0; o < nV; o++) {
      const q = degs[o] * Math.PI / 180;
      let U = baseRx, ao = 0.96, col = cJak;
      if (kind === 0) { U = baseRx * 0.72; ao = 0.24; col = cShad; }
      else if (kind === 1) { U = baseRx * 0.92; ao = 1.0; col = cRib; }
      else if (kind === 2) { U = baseRx * 0.94; ao = 0.96; col = cRib; }
      else if (kind === 3) {
        // 12 瓣弹性罗纹针织袖口
        const rib = Math.cos(q * 12);
        U = baseRx * 0.90 + 0.0014 * rib;
        ao = 0.64 + 0.28 * rib;
        col = cRib;
      } else if (kind === 4) { U = baseRx * 0.87; ao = 0.52; col = cRib; }
      else if (kind === 5) { U = baseRx * 0.95; ao = 0.88; }
      else {
        const C = (z - (zStart + 0.030)) / Math.max(0.05, zEnd - (zStart + 0.030));
        // 局部高斯包络：仅在手腕堆叠区 (C~0.14) 和手肘弯曲区 (C>0.58) 产生自然布料压皱！
        const gWrist = 0.0052 * Math.exp(-Math.pow((C - 0.14) / 0.11, 2));
        const gElbow = 0.0050 * smoothstep01(0.58, 0.84, C);
        // 尖折痕 + 宽布鼓波形（完全打破机械正弦螺纹）
        const w1 = Math.pow(Math.abs(Math.sin(Math.PI * z / 0.030 + 1.7 * Math.sin(q + 0.5) + 0.8 * Math.sin(2 * q + 1.3))), 0.60) * 2.0 - 1.25;
        const w2 = Math.pow(Math.abs(Math.sin(Math.PI * z / 0.038 + 1.9 * Math.sin(q - 0.8) + 0.7 * Math.sin(2 * q))), 0.60) * 2.0 - 1.25;
        const micro = Math.sin(z * 38 + 2.0 * Math.sin(q * 2 + 1)) + 0.55 * Math.sin(3 * q + z * 24);
        const foldDisp = gWrist * w1 + gElbow * w2;
        U = baseRx + 0.015 * Math.pow(C, 0.85) + 0.0026 * Math.exp(-Math.pow((z - (zStart + 0.044)) / 0.013, 2)) + foldDisp + 0.0014 * micro;
        ao = 0.78 + 0.26 * smoothstep01(-1.1, 0.5, foldDisp / (gWrist + gElbow + 0.0008)) + 0.035 * micro;

        // 小臂中段低调战术后勤袖标色带（增添真实海港制服视觉层次）
        const nJit = vNoise();
        if (z > zStart + 0.112 && z < zStart + 0.123) {
          col = cBandB; ao *= 0.86 + 0.16 * nJit;
        } else if (z > zStart + 0.096 && z < zStart + 0.138) {
          col = cBandA; ao *= 0.80 + 0.18 * nJit;
        }
      }
      // 两条纵向缝合凸筋 + 两侧紧贴暗槽（极具近景布料真实感）
      if (kind > 0) {
        if (o === seamA || o === seamB) { U += 0.0019; ao = Math.min(1.0, ao * 1.18); }
        else if (Math.abs(o - seamA) === 1 || Math.abs(o - seamB) === 1) { ao *= 0.52; }
      }
      const ca = Math.cos(q), sa = Math.sin(q);
      // 略带重力垂坠的微扁椭圆形袖截面
      const yScale = (baseRy / baseRx) * (sa < 0 ? 1.07 : 0.96);
      ring.push([ca * U, sa * U * yScale, z]);
      cols.push([col[0], col[1], col[2], Math.max(0.20, Math.min(1.0, ao))]);
    }
    rings.push(ring);
    ringCols.push(cols);
  }
  appendColoredRingLoft(b, rings, ringCols, false, true, 2.8);
}

// ==============================================================================
// 1. M41-APEIRON Mk.II 超越级第一人称战术脉冲步枪 + 解剖级双臂双战术手套 + 实体抛壳弹壳
//    - buildTacticalRifleMesh      : 精雕隐身上/下机匣 + 抛壳偏转块 + 辅助推机柄 + 侧斜 OLED 弹量仓 + SureFire 战术枪灯 + FDE NGAL
//    - buildTacticalRifleAccentMesh: 24 瓣通气消音器 + 槽纹重枪管 + 18 齿导轨 + 6 组紫铜加速线圈 + 烧蓝热环
//    - buildTacticalRifleBoltMesh  : 亮银 CNC 减重槽往复枪机 + 折弯安全橙拉机柄
//    - buildTacticalRifleMagMesh   : 碳纤微弯电池弹匣 + 顶部紫铜触点 + 侧视窗 + FDE 快拔底板
//    - buildTacticalRifleRightArmMesh : 解剖级平滑右前臂雨衣褶皱袖 + 魔术贴腕带 + 碳纤指节战术右手（精准扣在扳机上！）
//    - buildTacticalRifleLeftArmMesh  : 独立解剖级左前臂雨衣褶皱袖 + 军规计时战术腕表（运行时 2 点实时瞄准肘部绝不穿模！）
//    - buildTacticalRifleLeftHandMesh : 独立解剖级 3 指节弯曲战术左手 + 碳纤指节甲（C-Clamp 握持 / 拔插弹匣 / 拉栓腕部独立旋转！）
//    - buildTacticalRifleGlassMesh : 真半透明增透光学全息反射镜片（ADS 精准对齐 65 MOA 环点准星！）
//    - buildTacticalRifleGlowMesh  : 侧斜 OLED 5 段弹量条 + 尾部数显条 + 电磁导光丝 + SureFire 枪灯透镜
//    - buildShellCasingMesh        : 车削金黄抛壳弹壳（每次射击从右侧抛壳窗旋转飞出！）
// ==============================================================================
export function buildTacticalRifleMesh() {
  const b = new CADBuilder();
  // 写实军工炭黑阳极铝配色（彻底去蓝化，质感稳重厚实！）
  const C_UPPER  = [0.16, 0.17, 0.18]; // 阳极氧化深炭灰上机匣
  const C_LOWER  = [0.11, 0.12, 0.13]; // 哑光黑钢下机匣与弹匣井
  const C_GUARD  = [0.13, 0.14, 0.15]; // 军规 M-LOK 铝合金镂空护木
  const C_RUBBER = [0.08, 0.09, 0.10]; // 防滑橡胶握把与贴腮垫
  const C_CAVITY = [0.025, 0.028, 0.032]; // 极深内腔与 45° 散热孔槽（高对比微 AO！）
  const C_FDE    = [0.44, 0.37, 0.27]; // 哑光战术沙色 NGAL 模块
  const C_OPTIC  = [0.14, 0.15, 0.16]; // 方正倒角 UH-1 / EOTech 全息罩
  const C_ACCENT = [0.76, 0.34, 0.08]; // 低饱和暗战术橙安全标识

  // 1) 精雕多截面阳极炭黑上机匣 + 抛壳偏转楔块 + 辅助推机柄 + 左侧低矮斜置状态屏壳
  b.part(C_UPPER, 0.98, (v, idx) => {
    const upperRings = [
      makeOctRing( 0.175, 0,  0.018, 0.056, 0.054, 0.012, 0.008, 0.008, 0.004),
      makeOctRing( 0.125, 0,  0.025, 0.072, 0.068, 0.015, 0.010, 0.010, 0.004),
      makeOctRing( 0.030, 0,  0.027, 0.082, 0.072, 0.016, 0.010, 0.011, 0.004),
      makeOctRing(-0.140, 0,  0.026, 0.084, 0.072, 0.016, 0.010, 0.011, 0.004),
      makeOctRing(-0.205, 0,  0.027, 0.078, 0.066, 0.015, 0.010, 0.010, 0.004),
      makeOctRing(-0.238, 0,  0.028, 0.070, 0.058, 0.014, 0.009, 0.009, 0.004),
    ];
    appendLoftedShell(v, idx, upperRings, true, true, 2.4);
    appendOrientedStrut(v, idx, [0.039, 0.028, -0.022], [0.053, 0.026, -0.008], 0.018, 0.022, 2.4);
    appendOrientedStrut(v, idx, [0.037, 0.016,  0.045], [0.057, 0.012,  0.092], 0.018, 0.018, 2.4);
    // 左侧紧凑斜置微 OLED 弹量指示窗外壳（不突兀、贴合机匣斜角）
    appendOrientedStrut(v, idx, [-0.042, 0.040, 0.018], [-0.048, 0.048, -0.026], 0.010, 0.018, 2.4);
  });

  // 2) 哑光黑钢下机匣 + 外扩弧形快插弹匣井 + 空仓挂机拍锁拨片
  b.part(C_LOWER, 0.94, (v, idx) => {
    const lowerRings = [
      makeOctRing( 0.130, 0, -0.022, 0.058, 0.044, 0.008, 0.012, 0.004, 0.008),
      makeOctRing( 0.010, 0, -0.024, 0.070, 0.048, 0.008, 0.013, 0.004, 0.009),
      makeOctRing(-0.145, 0, -0.028, 0.072, 0.052, 0.008, 0.014, 0.004, 0.009),
      makeOctRing(-0.212, 0, -0.020, 0.062, 0.040, 0.008, 0.011, 0.004, 0.008),
    ];
    appendLoftedShell(v, idx, lowerRings, true, true, 2.4);
    const magFlange = [
      makeOctRing(-0.084, 0, -0.048, 0.066, 0.044, 0.008, 0.010, 0.004, 0.006),
      makeOctRing(-0.138, 0, -0.055, 0.072, 0.052, 0.008, 0.010, 0.004, 0.008),
      makeOctRing(-0.192, 0, -0.046, 0.064, 0.042, 0.008, 0.010, 0.004, 0.006),
    ];
    appendLoftedShell(v, idx, magFlange, true, true, 2.4);
    appendBeveledBox(v, idx, -0.042, -0.004, -0.118, 0.008, 0.024, 0.022, 0.002);
  });

  // 3) 极深暗抛壳窗槽腔 + 护木内热套筒 + 8 组 45° 斜角高对比暗色散热孔槽（直接对标并超越现代军规护木层次！）
  b.part(C_CAVITY, 0.22, (v, idx) => {
    appendBeveledBox(v, idx, 0.035, 0.032, -0.095, 0.018, 0.026, 0.118, 0.002);
    appendAxisCylinder(v, idx, 0.0, 0.017, -0.390, 0.022, 0.021, 0.34, 16, 0.003, "z");
    appendBeveledBox(v, idx, 0.0, 0.046, 0.150, 0.040, 0.015, 0.012, 0.002);
    appendOrientedStrut(v, idx, [-0.046, 0.044, 0.014], [-0.050, 0.050, -0.022], 0.006, 0.014, 2.4);
    // 左右上 45° 斜面各 8 组高对比深暗散热气孔
    for (const sx of [-1, 1]) {
      for (let k = 0; k < 8; k++) {
        const zk = -0.255 - k * 0.034;
        appendBeveledBox(v, idx, sx * 0.027, 0.038, zk, 0.008, 0.009, 0.018, 0.0015);
      }
    }
  });

  // 4) 军规 M-LOK 八角镂空铝合金护木 + 伸缩双管枪托框架
  b.part(C_GUARD, 0.95, (v, idx) => {
    const topBridge = [
      makeOctRing(-0.225, 0, 0.048, 0.054, 0.022, 0.008, 0.004, 0.008, 0.002),
      makeOctRing(-0.545, 0, 0.048, 0.048, 0.020, 0.007, 0.004, 0.007, 0.002),
    ];
    appendLoftedShell(v, idx, topBridge, true, true, 2.8);
    const botBridge = [
      makeOctRing(-0.225, 0, -0.018, 0.054, 0.022, 0.004, 0.008, 0.002, 0.008),
      makeOctRing(-0.540, 0, -0.016, 0.046, 0.020, 0.004, 0.007, 0.002, 0.007),
    ];
    appendLoftedShell(v, idx, botBridge, true, true, 2.8);
    const muzzleRing = [
      makeOctRing(-0.522, 0, 0.016, 0.060, 0.072, 0.015, 0.014, 0.008, 0.008),
      makeOctRing(-0.556, 0, 0.016, 0.052, 0.064, 0.013, 0.012, 0.007, 0.007),
    ];
    appendLoftedShell(v, idx, muzzleRing, true, true, 2.8);
    for (const sx of [-1, 1]) {
      appendOrientedStrut(v, idx, [sx * 0.032,  0.036, -0.23], [sx * 0.030,  0.036, -0.53], 0.012, 0.014, 2.8);
      appendOrientedStrut(v, idx, [sx * 0.032, -0.008, -0.23], [sx * 0.029, -0.006, -0.53], 0.012, 0.014, 2.8);
      for (let k = 0; k < 7; k++) {
        const z0 = -0.245 - k * 0.041;
        appendOrientedStrut(v, idx, [sx * 0.033, -0.006, z0], [sx * 0.032, 0.034, z0 - 0.016], 0.008, 0.011, 2.8);
      }
    }
    for (const sx of [-0.019, 0.019]) {
      appendTubePath(v, idx, [
        [sx,  0.026, 0.14], [sx,  0.026, 0.345],
        [sx, -0.070, 0.345], [sx, -0.056, 0.145],
      ], 0.0088, 8);
    }
    const cheekRings = [
      makeOctRing(0.165, 0, 0.042, 0.048, 0.028, 0.010, 0.004, 0.010, 0.002),
      makeOctRing(0.245, 0, 0.048, 0.058, 0.032, 0.012, 0.004, 0.012, 0.002),
      makeOctRing(0.325, 0, 0.042, 0.048, 0.028, 0.010, 0.004, 0.010, 0.002),
    ];
    appendLoftedShell(v, idx, cheekRings, true, true, 2.6);
  });

  // 5) 人体工学橡胶握把 + 紧凑 M-LOK 止手块 + 扳机护圈 + 托底垫
  b.part(C_RUBBER, 0.88, (v, idx) => {
    const gripRings = [
      makeOctRing(0.052, 0, -0.036, 0.042, 0.054, 0.008, 0.008, 0.004, 0.004),
      makeOctRing(0.068, 0, -0.080, 0.040, 0.052, 0.008, 0.008, 0.004, 0.004),
      makeOctRing(0.084, 0, -0.125, 0.042, 0.056, 0.008, 0.008, 0.004, 0.004),
      makeOctRing(0.100, 0, -0.172, 0.046, 0.062, 0.009, 0.009, 0.004, 0.004),
    ];
    appendLoftedShell(v, idx, gripRings, true, true, 3.0);
    // 低矮紧凑 M-LOK 战术止手块
    appendBeveledBox(v, idx, 0.0, -0.029, -0.365, 0.022, 0.014, 0.072, 0.004);
    appendOrientedStrut(v, idx, [0, -0.026, -0.392], [0, -0.044, -0.402], 0.020, 0.012, 2.6);
    appendTubePath(v, idx, [
      [0, -0.046, -0.076], [0, -0.086, -0.062], [0, -0.086, 0.024], [0, -0.058, 0.054],
    ], 0.0068, 6);
    appendBeveledBox(v, idx, 0.0, -0.024, 0.352, 0.048, 0.132, 0.028, 0.008);
  });

  // 6) 顶部全长皮卡汀尼导轨 + 军规方正倒角 Vortex UH-1 / EOTech 全息反射瞄具护罩 + 折叠 BUIS！
  b.part(C_OPTIC, 0.96, (v, idx) => {
    appendBeveledBox(v, idx, 0.0, 0.064, -0.21, 0.036, 0.011, 0.67, 0.003);
    // 瞄具快拆底座（QD Riser）
    const holoBase = [
      makeOctRing( 0.005, 0, 0.080, 0.046, 0.020, 0.005, 0.003, 0.004, 0.002),
      makeOctRing(-0.032, 0, 0.084, 0.054, 0.024, 0.006, 0.004, 0.005, 0.002),
      makeOctRing(-0.116, 0, 0.084, 0.054, 0.024, 0.006, 0.004, 0.005, 0.002),
      makeOctRing(-0.145, 0, 0.079, 0.042, 0.018, 0.005, 0.003, 0.004, 0.002),
    ];
    appendLoftedShell(v, idx, holoBase, true, true, 2.6);
    // 方正硬朗军规全息框（左右厚壁立柱 + 顶盖 + 后斜檐，清晰矩形大窗对齐 y=0.124！）
    for (const sx of [-1, 1]) {
      appendBeveledBox(v, idx, sx * 0.0285, 0.122, -0.074, 0.0085, 0.056, 0.082, 0.0025);
      // 侧方亮度微调按钮凸块
      appendBeveledBox(v, idx, sx * 0.0335, 0.105, -0.058, 0.004, 0.014, 0.020, 0.001);
    }
    appendBeveledBox(v, idx, 0.0, 0.151, -0.074, 0.064, 0.009, 0.084, 0.003);
    appendBeveledBox(v, idx, 0.0, 0.095, -0.074, 0.062, 0.008, 0.082, 0.002);
    // 后置/前置紧凑折叠机械照门（BUIS）
    appendBeveledBox(v, idx, 0.0, 0.079,  0.078, 0.032, 0.016, 0.038, 0.003);
    appendBeveledBox(v, idx, 0.0, 0.082, -0.525, 0.026, 0.020, 0.030, 0.003);
    for (const sx of [-0.011, 0.011]) {
      appendOrientedStrut(v, idx, [sx, 0.088, -0.525], [sx * 0.85, 0.112, -0.528], 0.004, 0.009, 2.4);
    }
  });

  // 7) 左侧哑光 FDE NGAL 激光盒 + 右侧 SureFire 战术枪灯主体
  b.part(C_FDE, 0.96, (v, idx) => {
    const peqRings = [
      makeOctRing(-0.425, -0.044, 0.026, 0.024, 0.024, 0.005, 0.005, 0.003, 0.003),
      makeOctRing(-0.485, -0.046, 0.026, 0.028, 0.028, 0.006, 0.006, 0.003, 0.003),
      makeOctRing(-0.535, -0.044, 0.026, 0.024, 0.024, 0.005, 0.005, 0.003, 0.003),
    ];
    appendLoftedShell(v, idx, peqRings, true, true, 2.6);
    appendAxisCylinder(v, idx, -0.050, 0.036, -0.478, 0.007, 0.007, 0.012, 10, 0.002, "y");
  });
  b.part([0.14, 0.15, 0.17], 0.96, (v, idx) => {
    appendOrientedStrut(v, idx, [0.032, 0.024, -0.44], [0.050, 0.032, -0.45], 0.011, 0.013, 2.4);
    const lightProf = [
      [0, -0.075], [0.011, -0.075], [0.012, -0.045], [0.012, 0.02],
      [0.016, 0.03], [0.016, 0.066], [0.013, 0.070], [0, 0.062],
    ];
    appendLathe(v, idx, 0.052, 0.034, -0.475, lightProf, 16, "z", false, 2.4);
  });

  // 8) 低调战术安全标识（双侧快慢机、竞赛平扳机）
  b.part(C_ACCENT, 1.0, (v, idx) => {
    for (const sx of [-0.041, 0.041]) {
      appendOrientedStrut(v, idx, [sx, -0.010, 0.015], [sx, 0.002, -0.006], 0.006, 0.008, 2.0);
    }
    appendOrientedStrut(v, idx, [0, -0.042, -0.012], [0, -0.074, 0.002], 0.007, 0.010, 2.0);
  });

  return b.finish("tactical_rifle");
}

export function buildTacticalRifleAccentMesh() {
  const b = new CADBuilder();
  const C_TI     = [0.40, 0.42, 0.45]; // 深枪钢拉丝钛消音器（厚重不发白！）
  const C_HEAT   = [0.36, 0.34, 0.44]; // 微妙高温退火紫钢环
  const C_COPPER = [0.76, 0.44, 0.22]; // 军工哑光紫铜散热套环
  const C_RAIL   = [0.22, 0.24, 0.26]; // 清晰高对比铣削皮卡汀尼导轨齿
  const C_CHROME = [0.68, 0.70, 0.74]; // 精密不锈钢销轴与旋钮

  // 24 瓣通气消音器 + 重枪管 + 导气箍
  b.part(C_TI, 0.98, (v, idx) => {
    const supProf = [
      [0, -0.185], [0.016, -0.185], [0.016, -0.112], [0.023, -0.104], [0.027, -0.094],
      [0.027, -0.058], [0.022, -0.053], [0.022, -0.036], [0.027, -0.032],
      [0.027,  0.004], [0.022,  0.008], [0.022,  0.024], [0.027,  0.028],
      [0.027,  0.064], [0.022,  0.068], [0.022,  0.084], [0.027,  0.088],
      [0.027,  0.130], [0.023,  0.142], [0.017,  0.162], [0.011,  0.162], [0, 0.142],
    ];
    appendLathe(v, idx, 0.0, 0.018, -0.695, supProf, 24, "z", false, 2.4);
    appendAxisCylinder(v, idx, 0.0, 0.044, -0.45, 0.008, 0.008, 0.32, 12, 0.002, "z");
    appendAxisCylinder(v, idx, 0.0, 0.030, -0.56, 0.018, 0.016, 0.036, 14, 0.003, "z");
  });

  b.part(C_HEAT, 1.0, (v, idx) => {
    for (const dz of [-0.044, 0.016, 0.076]) {
      appendAxisCylinder(v, idx, 0.0, 0.018, -0.695 + dz, 0.0235, 0.0235, 0.014, 20, 0.002, "z");
    }
  });

  // 护木内置紫铜加速线圈 + 导轨锁环
  b.part(C_COPPER, 0.95, (v, idx) => {
    const coilProf = [[0, -0.007], [0.011, -0.007], [0.014, -0.002], [0.014, 0.002], [0.011, 0.007], [0, 0.007]];
    for (const sx of [-1, 1]) {
      for (let k = 0; k < 5; k++) {
        appendLathe(v, idx, sx * 0.031, 0.013, -0.255 - k * 0.042, coilProf, 12, "x", false, 2.0);
      }
    }
    appendAxisCylinder(v, idx, 0.0, 0.086, -0.138, 0.011, 0.010, 0.016, 12, 0.002, "z");
  });

  // 22 齿超锐利全长铣削皮卡汀尼战术导轨齿（俯视/斜视军工细节直追照片级！）
  b.part(C_RAIL, 0.94, (v, idx) => {
    for (let k = 0; k < 22; k++) {
      appendBeveledBox(v, idx, 0.0, 0.073, 0.115 - k * 0.030, 0.034, 0.0065, 0.015, 0.0014);
    }
  });

  // 精密销轴、风偏咔哒旋钮、辅助推机柄头、SureFire 银圈、NGAL 镜头圈
  b.part(C_CHROME, 1.0, (v, idx) => {
    for (const [py, pz] of [[-0.018, 0.015], [-0.018, -0.185], [0.032, 0.095], [0.018, -0.225]]) {
      appendAxisCylinder(v, idx, 0.0, py, pz, 0.0068, 0.0068, 0.088, 10, 0.0015, "x");
    }
    appendAxisCylinder(v, idx,  0.033, 0.085, -0.068, 0.010, 0.010, 0.012, 14, 0.002, "x");
    appendAxisCylinder(v, idx, -0.033, 0.085, -0.068, 0.009, 0.009, 0.012, 14, 0.002, "x");
    appendAxisCylinder(v, idx,  0.059, 0.012,  0.098, 0.010, 0.011, 0.012, 12, 0.002, "z");
    appendAxisCylinder(v, idx, -0.047, 0.026, -0.540, 0.009, 0.008, 0.014, 14, 0.002, "z");
    appendAxisCylinder(v, idx,  0.052, 0.034, -0.542, 0.0165, 0.0155, 0.014, 16, 0.002, "z");
  });

  return b.finish("tactical_rifle_accent");
}

export function buildTacticalRifleBoltMesh() {
  const b = new CADBuilder();
  b.part([0.66, 0.69, 0.72], 1.0, (v, idx) => {
    const carrierRings = [
      makeOctRing(-0.042, 0.018, 0.034, 0.038, 0.026, 0.005, 0.004, 0.003, 0.003),
      makeOctRing(-0.158, 0.018, 0.034, 0.038, 0.026, 0.005, 0.004, 0.003, 0.003),
    ];
    appendLoftedShell(v, idx, carrierRings, true, true, 2.4);
    appendBeveledBox(v, idx, 0.042, 0.031, -0.098, 0.006, 0.020, 0.092, 0.0015);
  });
  b.part([0.16, 0.17, 0.19], 0.96, (v, idx) => {
    appendOrientedStrut(v, idx, [-0.032, 0.036, -0.172], [-0.072, 0.038, -0.162], 0.012, 0.010, 2.4);
    appendAxisCylinder(v, idx, -0.072, 0.038, -0.156, 0.0095, 0.009, 0.024, 14, 0.002, "x");
  });
  b.part([0.82, 0.36, 0.08], 1.0, (v, idx) => {
    appendBeveledBox(v, idx, -0.084, 0.038, -0.156, 0.0045, 0.011, 0.011, 0.0015);
  });
  return b.finish("tactical_rifle_bolt");
}

export function buildTacticalRifleMagMesh() {
  const b = new CADBuilder();
  b.part([0.15, 0.16, 0.18], 0.94, (v, idx) => {
    const magRings = [
      makeOctRing(-0.132, 0, -0.045, 0.036, 0.066, 0.006, 0.006, 0.003, 0.003),
      makeOctRing(-0.140, 0, -0.102, 0.038, 0.068, 0.006, 0.006, 0.003, 0.003),
      makeOctRing(-0.154, 0, -0.160, 0.038, 0.070, 0.006, 0.006, 0.003, 0.003),
      makeOctRing(-0.172, 0, -0.218, 0.040, 0.074, 0.007, 0.007, 0.003, 0.003),
    ];
    appendLoftedShell(v, idx, magRings, true, true, 2.6);
    for (const sx of [-0.020, 0.020]) {
      for (let k = 0; k < 3; k++) {
        appendOrientedStrut(v, idx, [sx, -0.075 - k * 0.042, -0.128 - k * 0.012], [sx, -0.095 - k * 0.042, -0.154 - k * 0.012], 0.005, 0.007, 2.4);
      }
    }
  });
  b.part([0.82, 0.48, 0.20], 1.0, (v, idx) => {
    for (const sx of [-0.010, 0.010]) {
      appendBeveledBox(v, idx, sx, -0.038, -0.132, 0.007, 0.016, 0.044, 0.0015);
    }
    for (const sx of [-0.021, 0.021]) {
      appendBeveledBox(v, idx, sx, -0.155, -0.154, 0.004, 0.078, 0.016, 0.001);
    }
  });
  b.part([0.42, 0.36, 0.27], 0.94, (v, idx) => {
    appendBeveledBox(v, idx, 0.0, -0.232, -0.176, 0.048, 0.022, 0.084, 0.005);
    appendTubePath(v, idx, [
      [0, -0.242, -0.152], [0, -0.264, -0.172], [0, -0.262, -0.200], [0, -0.242, -0.202],
    ], 0.0045, 6);
  });
  return b.finish("tactical_rifle_mag");
}


// ==============================================================================
// v1.6.2 独立左前臂（局部高斯折皱 Ripstop 软壳袖 + 12 瓣罗纹松紧口 + 贴腕军表 + 魔术贴腕带）
// 枢轴 = 左腕 W = (-0.050, -0.026, -0.246)，沿 +Z 指向左肘 E = (-0.315, -0.205, +0.255)
// ==============================================================================
export function buildTacticalRifleLeftArmMesh() {
  const b = new CADBuilder();
  const C_JACKET  = [0.19, 0.22, 0.24]; // 北海深岩灰哑光 Ripstop 防雨软壳
  const C_RIB     = [0.11, 0.13, 0.14]; // 12 瓣弹性针织罗纹袖口（深一阶拉开层次）
  const C_BAND_A  = [0.13, 0.15, 0.16]; // 小臂暗炭拼接耐磨布带
  const C_BAND_B  = [0.40, 0.36, 0.28]; // 低调风化沙褐制服细标识条
  const C_SHADOW  = [0.04, 0.05, 0.06]; // 袖口内套极暗阴影槽
  const C_CUFF    = [0.14, 0.15, 0.16]; // 氯丁橡胶手套腕套
  const C_VELCRO  = [0.44, 0.39, 0.31]; // 清晰哑光沙褐魔术贴腕带
  const C_BUCKLE  = [0.08, 0.09, 0.10]; // 哑光黑尼龙拉片与表带
  const C_WATCH   = [0.34, 0.37, 0.40]; // 喷砂哑光枪钢野战表壳（拉出表圈轮廓）
  const C_DIAL    = [0.02, 0.03, 0.04]; // 深邃战术表盘
  const C_TICK    = [0.74, 0.92, 0.68]; // 细腻清晰夜光刻度

  // 1) 超椭圆紧致氯丁橡胶手套腕套（从腕关节平滑延伸进罗纹袖口内部）
  const cuffZ = [
    [-0.016, 0.0275, 0.0215, C_CUFF,   0.86],
    [ 0.004, 0.0290, 0.0228, C_CUFF,   0.95],
    [ 0.011, 0.0315, 0.0246, C_VELCRO, 0.96], // 魔术贴腕带隆起
    [ 0.026, 0.0318, 0.0248, C_VELCRO, 0.96],
    [ 0.029, 0.0296, 0.0232, C_CUFF,   0.72], // 魔术贴后缘阴影槽
    [ 0.044, 0.0306, 0.0242, C_CUFF,   0.62],
    [ 0.056, 0.0310, 0.0246, C_SHADOW, 0.26], // 深入罗纹袖口阴影
  ];
  const cRings = [], cCols = [];
  for (const [cz, rx, ry, col, ao] of cuffZ) {
    const r = [], rc = [];
    for (let i = 0; i < 24; i++) {
      const a = ((i + 0.5) / 24) * Math.PI * 2;
      r.push([rx * signedPow(Math.cos(a), 0.82), ry * signedPow(Math.sin(a), 0.82), cz]);
      rc.push([col[0], col[1], col[2], ao]);
    }
    cRings.push(r); cCols.push(rc);
  }
  appendColoredRingLoft(b, cRings, cCols, true, false, 2.8);

  // 2) 腕带 TPR 橡胶拉扣 + 八角哑光野战腕表（贴合左腕上外侧）
  b.part(C_BUCKLE, 0.88, (v, idx) => {
    appendBeveledBox(v, idx, -0.031, 0.004, 0.018, 0.006, 0.015, 0.020, 0.002);
    appendBeveledBox(v, idx,  0.001, 0.025, 0.018, 0.020, 0.004, 0.015, 0.0015);
    appendSmoothOrganicTube(v, idx, [
      { p: [0.0, 0.0, 0.030], rx: 0.0308, ry: 0.0248 },
      { p: [0.0, 0.0, 0.043], rx: 0.0312, ry: 0.0252 },
    ], 18, true, true, 2.8);
  });
  b.part(C_WATCH, 0.94, (v, idx) => {
    appendAxisCylinder(v, idx, -0.006, 0.024, 0.036, 0.0150, 0.0138, 0.0062, 8, 0.0018, "y");
    appendAxisCylinder(v, idx,  0.009, 0.024, 0.036, 0.0030, 0.0030, 0.0052, 8, 0.0008, "x");
  });
  b.part(C_DIAL, 0.24, (v, idx) => {
    appendAxisCylinder(v, idx, -0.006, 0.0273, 0.036, 0.0112, 0.0112, 0.0012, 16, 0.0003, "y");
  });
  b.part(C_TICK, 0.96, (v, idx) => {
    appendBeveledBox(v, idx, -0.006, 0.0281, 0.0278, 0.0013, 0.0005, 0.0030, 0.0002);
    appendBeveledBox(v, idx, -0.006, 0.0281, 0.0442, 0.0013, 0.0005, 0.0030, 0.0002);
    appendBeveledBox(v, idx, -0.0142, 0.0281, 0.036, 0.0030, 0.0005, 0.0013, 0.0002);
    appendBeveledBox(v, idx,  0.0022, 0.0281, 0.036, 0.0030, 0.0005, 0.0013, 0.0002);
    appendOrientedStrut(v, idx, [-0.006, 0.0283, 0.036], [-0.001, 0.0283, 0.0298], 0.0013, 0.0006, 1.0);
    appendOrientedStrut(v, idx, [-0.006, 0.0283, 0.036], [-0.012, 0.0283, 0.0342], 0.0015, 0.0006, 1.0);
  });

  // 3) 战术工业 级局部高斯折皱 + 12 瓣罗纹松紧口 + 双压胶缝防雨软壳主袖筒
  appendTacticalSleeve(b, 0.68, 0.050, {
    jacket: C_JACKET, bandA: C_BAND_A, bandB: C_BAND_B, cuffRib: C_RIB, shadow: C_SHADOW,
  }, 0.0415, 0.0360);

  return b.finish("tactical_rifle_larm");
}

// ==============================================================================
// v1.6.2 战术工业 级曲面贴合雕塑战术左手（超椭圆饱满手掌 + 贴面缝合 4 穹顶指节甲 +
// 3 道手背筋条 + 16 瓣角平分面裁切 4 指 + 独立虎口蹼面 + 饱满控枪大拇指！）
// 枢轴 = 左腕 W = (-0.050, -0.026, -0.246)
// ==============================================================================
export function buildTacticalRifleLeftHandMesh() {
  const b = new CADBuilder();
  const C_DORSAL  = [0.25, 0.27, 0.26]; // 北海岩灰橄榄军规手套主背布（暗部层次清晰）
  const C_PALM    = [0.11, 0.12, 0.13]; // 深哑光防滑山羊皮掌心
  const C_SIDE    = [0.16, 0.17, 0.18]; // 弹性指缝布面
  const C_PAD     = [0.42, 0.37, 0.30]; // 风化军规狼棕沙褐耐磨皮护筋与指节垫
  const C_GUARD   = [0.10, 0.11, 0.12]; // 深邃哑光热塑硬壳一体指节保护甲（与浅背布拉开轮廓反差）
  const C_EDGE    = [0.06, 0.07, 0.08]; // 护甲边缘暗压边
  const C_STITCH  = [0.34, 0.31, 0.26]; // 清晰缝线与掌背加强筋

  // 定义左手饱满解剖手掌的参数化高度场（手背朝 -X 外侧面对镜头，手心朝 +X 紧贴护木！）
  // s in [0..1] 沿手腕 z=+0.016 -> 指根 z=-0.096；垂直宽度半高 halfY(s) 从腕部 0.024 扩到掌宽 0.041！
  const palmCenter = (s) => [-0.004 + 0.017 * s, -0.002 + 0.011 * s, 0.016 - 0.112 * s];
  const palmHalfY  = (s) => 0.024 + 0.0175 * smoothstep01(0.05, 0.85, s);
  const palmDorsX  = (s) => 0.0225 - 0.0052 * smoothstep01(0.10, 1.0, s); // 饱满手背厚度
  const palmPalmX  = (s) => 0.0205 + 0.0032 * Math.sin(Math.PI * Math.min(1, s * 1.45)) - 0.0048 * smoothstep01(0.32, 1.0, s);

  // 手背外表面精确 X 坐标函数（输入归一化纵向 s in [0..1] 和横向 v in [-1..1]，直接供护甲贴面投影！）
  const dorsalSurfPos = (s, vNorm, lift = 0.0) => {
    const c = palmCenter(s);
    const hy = palmHalfY(s);
    const dx = palmDorsX(s);
    const clampedV = Math.max(-0.995, Math.min(0.995, vNorm));
    const prof = Math.pow(1.0 - Math.pow(Math.abs(clampedV), 2.5), 0.40);
    // -X 为手背朝外法向方向
    return [c[0] - (dx * prof + lift), c[1] + clampedV * hy, c[2]];
  };

  // 1) 24 瓣超椭圆解剖饱满手掌本体（带大鱼际隆起与多区背/掌/侧配色）
  const palmStops = [
    [0.00, 0.000, 1.00, 0.88], [0.10, 0.000, 1.00, 0.94], [0.22, 0.000, 1.00, 0.98],
    [0.36, 0.000, 1.00, 0.98], [0.50, 0.000, 1.00, 0.98], [0.64, 0.000, 1.00, 0.98],
    [0.77, 0.000, 1.00, 0.98], [0.89, 0.000, 1.00, 0.96], [1.00, 0.000, 1.00, 0.92],
    [1.00, -0.005, 0.78, 0.82], [1.00, -0.009, 0.42, 0.70], [1.00, -0.011, 0.06, 0.62],
  ];
  const pRings = [], pCols = [];
  for (const [s, zExt, rScale, baseAO] of palmStops) {
    const c = palmCenter(s);
    const hy = palmHalfY(s) * (zExt < 0 ? 0.98 : 1.0);
    const dx = palmDorsX(s) * rScale;
    const px = palmPalmX(s) * rScale;
    const ring = [], rc = [];
    for (let i = 0; i < 24; i++) {
      const a = ((i + 0.5) / 24) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      // ca < 0 = 手背外侧 (-X), ca > 0 = 手心内侧 (+X), sa > 0 = 拇指侧 (+Y)
      const yOff = hy * signedPow(sa, 0.80);
      const thenar = (ca > 0 && sa > 0) ? (1.0 + 0.16 * sa * Math.sin(Math.PI * s)) : 1.0;
      const xOff = ca < 0
        ? (dx * signedPow(ca, 0.80))
        : (px * signedPow(ca, 0.80) * thenar);
      ring.push([c[0] + xOff, c[1] + yOff, c[2] + zExt]);

      let col = ca < -0.28 ? C_DORSAL : (ca > 0.28 ? C_PALM : C_SIDE);
      let ao = baseAO;
      if (s === 0.10 && ca < -0.28) { col = C_STITCH; ao *= 0.76; }
      if (zExt < 0) { col = C_SIDE; ao *= 0.72 + zExt * 25; }
      if (ca > 0.28) ao *= 0.82 + 0.16 * Math.abs(sa);
      rc.push([col[0], col[1], col[2], ao]);
    }
    pRings.push(ring); pCols.push(rc);
  }
  appendColoredRingLoft(b, pRings, pCols, true, true, 3.0);

  // 2) 战术工业 级曲面贴合硬壳 4 穹顶指节护甲（直接沿手背高度场生成，外圈压入表皮 -2.4mm + 深缝 AO！）
  const patchEdge = (t) => Math.abs(t) > 0.94 ? -1.0 : (Math.abs(t) > 0.78 ? 0.80 : 1.0);
  const uGuard = [];
  for (let i = 0; i <= 26; i++) uGuard.push(-1 + (2 * i) / 26);
  const vGuard = [-1, -0.90, -0.50, 0.0, 0.50, 0.90, 1.0];
  const knuckV = [0.64, 0.22, -0.20, -0.60]; // 4 颗指节穹顶分布位置（食指->小指）
  appendParametricPatch(b, uGuard, vGuard, (u, v) => {
    const s = 0.76 - v * 0.14;
    const vNorm = u * 0.86;
    const m = Math.min(patchEdge(u), patchEdge(v));
    let dome = 0;
    for (let k = 0; k < 4; k++) {
      const dv = (vNorm - knuckV[k]) / 0.16;
      dome += (k === 3 ? 0.82 : 1.0) * Math.exp(-dv * dv);
    }
    dome = Math.min(1.0, dome) * (1.0 - 0.52 * v * v);
    const lift = m < 0 ? -0.0024 : (0.0018 + 0.0056 * dome) * m;
    const ao = m < 0 ? 0.40 : (0.82 + 0.18 * dome);
    const domeLift = m < 0 ? 1.0 : (1.0 + 0.85 * dome);
    const col = m < 0 ? C_EDGE : [C_GUARD[0] * domeLift, C_GUARD[1] * domeLift, C_GUARD[2] * domeLift];
    return { p: dorsalSurfPos(s, vNorm, lift), rgba: [col[0], col[1], col[2], ao] };
  }, false);

  // 3) 3 道手背沙褐耐磨加强筋条 + 中央缝线压条（全部曲面贴合投影 + 边缘沉入表皮缝合阴影！）
  const uBar = [-1, -0.90, -0.50, 0.0, 0.50, 0.90, 1.0];
  for (let d = 0; d < 3; d++) {
    const sCenter = 0.30 + d * 0.135;
    const halfV = 0.56 + d * 0.07;
    appendParametricPatch(b, uBar, uBar, (u, v) => {
      const m = Math.min(patchEdge(u), patchEdge(v));
      const s = sCenter + v * 0.044;
      const vNorm = u * halfV;
      const lift = m < 0 ? -0.0020 : 0.0020 * m;
      const ao = m < 0 ? 0.46 : (m < 1 ? 0.80 : 0.98);
      return { p: dorsalSurfPos(s, vNorm, lift), rgba: [C_PAD[0], C_PAD[1], C_PAD[2], ao] };
    }, false);
  }
  // 腕背中央防滑缝线片
  appendParametricPatch(b, uBar, uBar, (u, v) => {
    const m = Math.min(patchEdge(u), patchEdge(v));
    const s = 0.14 + v * 0.055;
    const vNorm = u * 0.58;
    const lift = m < 0 ? -0.0018 : 0.0016 * m;
    const ao = m < 0 ? 0.45 : 0.92;
    return { p: dorsalSurfPos(s, vNorm, lift), rgba: [C_STITCH[0], C_STITCH[1], C_STITCH[2], ao] };
  }, false);

  // 4) 4 根 16 瓣角平分面裁切弯曲手指（包裹护木底面与右侧面，严格外扩零穿模！）
  const fingerPal = {
    dorsal: C_DORSAL, palm: C_PALM, side: C_SIDE, pad: C_PAD, edge: C_EDGE, stitch: C_STITCH,
  };
  const fSpecs = [
    [-0.090, [0.0094, 0.0088, 0.0082, 0.0074],  0.002], // 食指
    [-0.071, [0.0096, 0.0090, 0.0083, 0.0075],  0.001], // 中指
    [-0.053, [0.0092, 0.0086, 0.0079, 0.0072], -0.001], // 无名指
    [-0.036, [0.0083, 0.0077, 0.0071, 0.0064], -0.004], // 小指
  ];
  for (const [fz, rads, yOff] of fSpecs) {
    appendMiteredGloveFinger(b,
      [0.013, -0.008 + yOff, fz],
      [0.049, -0.013 + yOff, fz - 0.002],
      [0.086,  0.004 + yOff, fz - 0.003],
      [0.090,  0.029 + yOff, fz - 0.004],
      [-0.5, -1.0, 0.0], rads, fingerPal, true
    );
  }

  // 5) 饱满立体控枪大拇指（16 瓣角平分面裁切 + 沙褐指背垫 + 全段外距护木 +6~13mm 零穿模！）
  appendMiteredGloveFinger(b,
    [0.002, 0.012, -0.020],
    [0.001, 0.030, -0.056],
    [0.004, 0.048, -0.094],
    [0.008, 0.058, -0.128],
    [-0.85, 0.52, 0.0], [0.0132, 0.0114, 0.0104, 0.0094], fingerPal, true
  );

  // 6) 战术工业 同款独立虎口蹼面（无缝连接大拇指第一掌骨与食指指根，消除拇指与手掌间的生硬接缝！）
  const webT = [0.0, 0.22, 0.45, 0.68, 0.88, 1.0];
  const wRings = [], wCols = [];
  for (let d = 0; d < webT.length; d++) {
    const t = webT[d];
    const isEnd = (d === 0 || d === webT.length - 1);
    const pThumb = [0.002 - 0.001 * t, 0.012 + 0.024 * t, -0.020 - 0.042 * t];
    const pIndex = [0.006 + 0.008 * t, 0.006 + 0.008 * t, -0.030 - 0.062 * t];
    const mid = [(pThumb[0] + pIndex[0]) * 0.5, (pThumb[1] + pIndex[1]) * 0.5, (pThumb[2] + pIndex[2]) * 0.5];
    const span = sub3(pThumb, pIndex);
    const halfL = Math.hypot(...span) * 0.5 + 0.004;
    const rAxis = norm3(...span);
    const nAxis = norm3(...cross3(rAxis, [0.0, 0.1, -1.0]));
    const th = isEnd ? 0.001 : 0.0092 * (1.0 - 0.48 * t);
    const wd = isEnd ? 0.001 : halfL * (1.0 - 0.24 * t * t);
    const ring = [], rc = [];
    for (let i = 0; i < 12; i++) {
      const a = ((i + 0.5) / 12) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      ring.push([
        mid[0] + rAxis[0] * ca * wd + nAxis[0] * sa * th,
        mid[1] + rAxis[1] * ca * wd + nAxis[1] * sa * th,
        mid[2] + rAxis[2] * ca * wd + nAxis[2] * sa * th,
      ]);
      const isPalmSide = nAxis[0] * sa > 0;
      const col = isPalmSide ? C_PALM : C_DORSAL;
      rc.push([col[0], col[1], col[2], isPalmSide ? 0.78 : 0.90]);
    }
    wRings.push(ring); wCols.push(rc);
  }
  appendColoredRingLoft(b, wRings, wCols, true, true, 2.8);

  return b.finish("tactical_rifle_lhand");
}

// ==============================================================================
// v1.6.2 升级版右臂 + 战术右手（局部高斯折皱罗纹袖 + 16 瓣角平分面裁切扳机手指）
// ==============================================================================
export function buildTacticalRifleRightArmMesh() {
  const b = new CADBuilder();
  const C_JACKET  = [0.19, 0.22, 0.24];
  const C_RIB     = [0.11, 0.13, 0.14];
  const C_DORSAL  = [0.25, 0.27, 0.26];
  const C_PALM    = [0.11, 0.12, 0.13];
  const C_SIDE    = [0.16, 0.17, 0.18];
  const C_PAD     = [0.42, 0.37, 0.30];
  const C_GUARD   = [0.10, 0.11, 0.12];
  const C_EDGE    = [0.06, 0.07, 0.08];
  const C_STITCH  = [0.34, 0.31, 0.26];

  // 右袖 24 瓣局部堆皱
  const rNodes = [
    [0.032, -0.098, 0.162, 0.031, 0.027, C_RIB,    0.72],
    [0.039, -0.106, 0.186, 0.038, 0.034, C_RIB,    0.92],
    [0.058, -0.126, 0.242, 0.042, 0.038, C_JACKET, 0.96],
    [0.094, -0.162, 0.324, 0.045, 0.041, C_JACKET, 0.95],
    [0.142, -0.210, 0.430, 0.049, 0.045, C_JACKET, 0.94],
    [0.198, -0.264, 0.550, 0.053, 0.049, C_JACKET, 0.90],
  ];
  const sRings = [], sCols = [];
  for (let k = 0; k < rNodes.length; k++) {
    const [cx, cy, cz, rx, ry, col, ao] = rNodes[k];
    const ring = [], rc = [];
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const rib = k <= 1 ? (1 + 0.03 * Math.cos(a * 12)) : (1 + 0.03 * Math.sin(a * 2 + k * 1.4));
      ring.push([cx + Math.cos(a) * rx * rib, cy + Math.sin(a) * ry * rib, cz]);
      rc.push([col[0], col[1], col[2], ao]);
    }
    sRings.push(ring); sCols.push(rc);
  }
  appendColoredRingLoft(b, sRings, sCols, true, true, 2.4);

  // 右手掌（手背朝 +X 外侧，手心紧握握把）
  const pNodes = [
    [0.026, -0.090, 0.142, 0.024, 0.020, 0.86],
    [0.024, -0.086, 0.114, 0.020, 0.032, 0.96],
    [0.022, -0.089, 0.082, 0.018, 0.037, 0.98],
    [0.019, -0.092, 0.056, 0.014, 0.031, 0.88],
  ];
  const pRings = [], pCols = [];
  for (const [cx, cy, cz, rx, ry, ao] of pNodes) {
    const ring = [], rc = [];
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      ring.push([cx + rx * signedPow(ca, 0.80), cy + ry * signedPow(sa, 0.80), cz]);
      const col = ca > 0.25 ? C_DORSAL : (ca < -0.25 ? C_PALM : C_SIDE);
      rc.push([col[0], col[1], col[2], ao]);
    }
    pRings.push(ring); pCols.push(rc);
  }
  appendColoredRingLoft(b, pRings, pCols, true, true, 2.8);

  b.part(C_GUARD, 0.92, (v, idx) => {
    appendBeveledBox(v, idx, 0.037, -0.088, 0.075, 0.006, 0.048, 0.016, 0.003);
  });

  const fingerPal = {
    dorsal: C_DORSAL, palm: C_PALM, side: C_SIDE, pad: C_PAD, edge: C_EDGE, stitch: C_STITCH,
  };
  appendMiteredGloveFinger(b,
    [0.024, -0.064, 0.058], [0.022, -0.060, 0.024], [0.013, -0.059, 0.000], [0.001, -0.060, -0.007],
    [0.8, 0.5, 0.0], [0.0086, 0.0082, 0.0076, 0.0068], fingerPal, false
  );
  for (const [fy, fz, r] of [[-0.082, 0.060, 0.0086], [-0.099, 0.066, 0.0084], [-0.115, 0.072, 0.0078]]) {
    appendMiteredGloveFinger(b,
      [0.022, fy, fz + 0.016], [0.018, fy - 0.003, fz - 0.012], [0.000, fy - 0.004, fz - 0.022], [-0.017, fy - 0.002, fz - 0.010],
      [0.3, -0.2, -0.9], [r, r * 0.94, r * 0.88, r * 0.80], fingerPal, false
    );
  }
  appendMiteredGloveFinger(b,
    [0.008, -0.058, 0.105], [-0.016, -0.048, 0.086], [-0.028, -0.038, 0.058], [-0.031, -0.025, 0.032],
    [-0.5, 0.8, 0.0], [0.0100, 0.0094, 0.0088, 0.0080], fingerPal, false
  );

  return b.finish("tactical_rifle_rhand");
}

// ==============================================================================
// v1.6.2 枪身 1024x512 军工铭文与掉漆刮痕贴花网格（严格贴合机匣斜角外扩 +0.8mm，零悬浮零闪烁！）
// ==============================================================================
export function buildTacticalRifleStencilMesh() {
  const v = [], c = [], idx = [];
  const W = 1024, H = 512;

  const pushStencilQuad = (key, pBL, pBR, pTR, pTL, n) => {
    const [ax, ay, aw, ah] = WEAPON_STENCIL_UV[key];
    const u0 = ax / W, u1 = (ax + aw) / W;
    const v0 = ay / H, v1 = (ay + ah) / H;
    const base = v.length / 8;
    const pts = [pBL, pBR, pTR, pTL];
    const uvs = [[u0, v1], [u1, v1], [u1, v0], [u0, v0]];
    for (let i = 0; i < 4; i++) {
      v.push(pts[i][0], pts[i][1], pts[i][2], n[0], n[1], n[2], uvs[i][0], uvs[i][1]);
      c.push(1.0, 1.0, 1.0, 1.0);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  // 上机匣左侧壁（朝 -X）：从左外侧正向阅读时，左=前(-Z)，右=后(+Z)，上=+Y -> cross(+Z, +Y) = -X！
  const upperLeft = (y, z) => {
    const tz = Math.max(0, Math.min(1, (0.030 - z) / 0.170));
    const ty = Math.max(0, Math.min(1, y / 0.046));
    return [-0.0408 - 0.0010 * tz + 0.0028 * ty, y, z];
  };
  const nL = [-0.998, 0.060, 0.0];

  // 1) 机匣左侧大号型号 M41-AE + 厂商铭文 + 口径序列号 + 港务财产印记（左到右正向阅读，零镜像！）
  pushStencilQuad("model",
    upperLeft(0.023, -0.118), upperLeft(0.023, -0.038), upperLeft(0.043, -0.038), upperLeft(0.043, -0.118), nL
  );
  pushStencilQuad("maker",
    upperLeft(0.015, -0.135), upperLeft(0.015, -0.025), upperLeft(0.0225, -0.025), upperLeft(0.0225, -0.135), nL
  );
  pushStencilQuad("cal",
    upperLeft(0.007, -0.132), upperLeft(0.007, -0.028), upperLeft(0.0145, -0.028), upperLeft(0.0145, -0.132), nL
  );
  pushStencilQuad("prop",
    upperLeft(0.0015, -0.145), upperLeft(0.0015, -0.020), upperLeft(0.0070, -0.020), upperLeft(0.0070, -0.145), nL
  );

  // 2) 机匣后侧壁沉头梅花螺丝检修板刻线
  pushStencilQuad("panel",
    [-0.0412, 0.003, 0.030], [-0.0385, 0.003, 0.095], [-0.0358, 0.043, 0.095], [-0.0384, 0.043, 0.030], nL
  );

  // 3) 下机匣快慢机 S / 1 / A 刻度与红白指示点
  const lX = -0.0354;
  pushStencilQuad("safe", [lX, -0.022,  0.010], [lX, -0.022,  0.026], [lX, -0.011,  0.026], [lX, -0.011,  0.010], [-1, 0, 0]);
  pushStencilQuad("semi", [lX, -0.012, -0.006], [lX, -0.012,  0.010], [lX, -0.001,  0.010], [lX, -0.001, -0.006], [-1, 0, 0]);
  pushStencilQuad("auto", [lX, -0.022, -0.022], [lX, -0.022, -0.006], [lX, -0.011, -0.006], [lX, -0.011, -0.022], [-1, 0, 0]);
  pushStencilQuad("dots", [lX, -0.029, -0.014], [lX, -0.029,  0.006], [lX, -0.021,  0.006], [lX, -0.021, -0.014], [-1, 0, 0]);

  // 4) 弹匣井左侧风化沙褐枪架编号 B4-07
  const mX = -0.0362;
  pushStencilQuad("rack", [mX, -0.068, -0.172], [mX, -0.068, -0.104], [mX, -0.041, -0.104], [mX, -0.041, -0.172], [-1, 0, 0]);

  // 5) 全息瞄具左侧 HX-2 HOLO 铭文
  const hX = -0.0336;
  pushStencilQuad("optic", [hX, 0.126, -0.106], [hX, 0.126, -0.044], [hX, 0.141, -0.044], [hX, 0.141, -0.106], [-1, 0, 0]);

  // 6) 顶部导轨 T2 / T4 / T6 / T8 / T10 / T12 槽位刻字
  const rY = 0.0770;
  const railKeys = ["r2", "r4", "r6", "r8", "r10", "r12"];
  for (let k = 0; k < railKeys.length; k++) {
    const rz = -0.225 - k * 0.058;
    pushStencilQuad(railKeys[k],
      [-0.011, rY, rz + 0.007], [0.011, rY, rz + 0.007], [0.011, rY, rz - 0.007], [-0.011, rY, rz - 0.007], [0, 1, 0]
    );
  }

  // 7) 左侧 NGAL 模块 900 LM IPX8 战术标识
  pushStencilQuad("light",
    [-0.0598, 0.020, -0.518], [-0.0598, 0.020, -0.452], [-0.0598, 0.032, -0.452], [-0.0598, 0.032, -0.518], [-1, 0, 0]
  );

  // 8) 右侧机匣警示标语与枪架号（朝 +X：从右外侧正向阅读时，左=后(+Z)，右=前(-Z)，上=+Y -> cross(-Z, +Y) = +X！）
  const upperRight = (y, z) => {
    const tz = Math.max(0, Math.min(1, (0.030 - z) / 0.170));
    const ty = Math.max(0, Math.min(1, y / 0.046));
    return [0.0408 + 0.0010 * tz - 0.0028 * ty, y, z];
  };
  const nR = [0.998, 0.060, 0.0];
  pushStencilQuad("warn",
    upperRight(0.005, -0.032), upperRight(0.005, -0.130), upperRight(0.024, -0.130), upperRight(0.024, -0.032), nR
  );
  pushStencilQuad("rack",
    [0.0362, -0.068, -0.104], [0.0362, -0.068, -0.172], [0.0362, -0.041, -0.172], [0.0362, -0.041, -0.104], [1, 0, 0]
  );

  return {
    name: "tactical_rifle_stencil",
    vertices: new Float32Array(v),
    colors: new Float32Array(c),
    indices: new Uint32Array(idx),
    radius: computeRadius(v),
  };
}

export function buildTacticalRifleGlassMesh() {
  const b = new CADBuilder();
  // 精准嵌入方正 UH-1 / EOTech 军规全息框内部（中心 y=0.123, z=-0.074）
  b.part([1.0, 0.24, 0.16], 0.0, (v, idx) => {
    appendCurvedLensQuad(v, idx, 0.0, 0.123, -0.074, 0.0245, 0.0225, 0.002, 10, 6);
  });
  return b.finish("tactical_rifle_glass");
}

export function buildTacticalRifleGlowMesh() {
  const b = new CADBuilder();
  b.part([1.0, 1.0, 1.0], 1.0, (v, idx) => {
    // 1) 机匣尾部低调节制 4 段数显 LED 条
    for (let k = 0; k < 4; k++) {
      appendBeveledBox(v, idx, -0.0105 + k * 0.007, 0.046, 0.151, 0.0042, 0.0075, 0.003, 0.001);
    }
    // 2) 左侧斜置微 OLED 弹量指示条（精致小巧，不再像塑料荧光块！）
    for (let k = 0; k < 3; k++) {
      appendBeveledBox(v, idx, -0.049, 0.047, 0.006 - k * 0.009, 0.0028, 0.0065, 0.0045, 0.0008);
    }
    // 3) NGAL 微红外指示灯 + SureFire 枪灯透镜
    appendBeveledBox(v, idx, -0.052, 0.031, -0.470, 0.0035, 0.0035, 0.009, 0.0008);
    appendAxisCylinder(v, idx, 0.052, 0.034, -0.548, 0.011, 0.011, 0.003, 12, 0.001, "z");
  });
  return b.finish("tactical_rifle_glow");
}

export function buildShellCasingMesh() {
  const b = new CADBuilder();
  b.part([0.96, 0.74, 0.26], 1.0, (v, idx) => {
    const prof = [
      [0, -0.022], [0.0052, -0.022], [0.0052, -0.019], [0.0044, -0.018],
      [0.0050, -0.016], [0.0048,  0.008], [0.0034,  0.014], [0.0034, 0.022], [0.0026, 0.022], [0, 0.019],
    ];
    appendLathe(v, idx, 0, 0, 0, prof, 10, "z", false, 2.0);
  });
  return b.finish("shell_casing");
}

// ==============================================================================
// 2. DRN-07 Hero 级空中涵道巡逻无人机（主壳 + 紫铜/钛细节层 + 4 组独立高速旋翼）
//    全部按 -Z 为机头前方建模，与 harbor_combat.js 坐标严格一致
// ==============================================================================
export const DRONE_ROTOR_OFFSETS = [
  [ 0.45, 0.05, -0.41], // FL
  [-0.45, 0.05, -0.41], // FR
  [ 0.45, 0.05,  0.41], // RL
  [-0.45, 0.05,  0.41], // RR
];

export function buildPatrolDroneMesh() {
  const v = [], idx = [];
  // 6 截面放样隐身气动机壳（机头沿 -Z 尖收）
  const hullRings = [
    makeOctRing( 0.44, 0, 0.020, 0.24, 0.11, 0.035, 0.025, 0.04, 0.02),
    makeOctRing( 0.30, 0, 0.045, 0.38, 0.17, 0.055, 0.035, 0.06, 0.02),
    makeOctRing( 0.08, 0, 0.060, 0.44, 0.19, 0.065, 0.040, 0.075,0.02),
    makeOctRing(-0.16, 0, 0.052, 0.42, 0.17, 0.055, 0.035, 0.065,0.02),
    makeOctRing(-0.34, 0, 0.032, 0.32, 0.12, 0.040, 0.025, 0.05, 0.02),
    makeOctRing(-0.46, 0, 0.016, 0.19, 0.065,0.020, 0.015, 0.03, 0.01),
  ];
  appendLoftedShell(v, idx, hullRings, true, true, 1.3);
  // 下部航电核心与电池模块
  appendBeveledBox(v, idx, 0, -0.055, 0.02, 0.32, 0.10, 0.56, 0.020);
  appendBeveledBox(v, idx, 0, -0.075, 0.22, 0.22, 0.09, 0.24, 0.014);
  // 4 组碳纤维机臂 + 12 段真翼型车削弧面进气涵道 + 导流静叶
  const shroudProf = [
    [0.218, -0.050], [0.228, -0.056], [0.244, -0.054], [0.258, -0.036],
    [0.264, -0.005], [0.262,  0.026], [0.252,  0.050], [0.236,  0.058],
    [0.220,  0.050], [0.213,  0.028], [0.212,  0.000], [0.214, -0.028],
  ];
  for (const [rx, ry, rz] of DRONE_ROTOR_OFFSETS) {
    const sx = rx > 0 ? 1 : -1;
    const sz = rz > 0 ? 1 : -1;
    appendOrientedStrut(v, idx, [sx * 0.14, 0.032, sz * 0.15], [rx * 0.66, ry + 0.008, rz * 0.66], 0.062, 0.036);
    appendLathe(v, idx, rx, ry, rz, shroudProf, 22, "y", true, 1.8);
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI * 0.5 + 0.38;
      appendOrientedStrut(v, idx, [rx, ry - 0.036, rz], [rx + Math.cos(a) * 0.22, ry - 0.036, rz + Math.sin(a) * 0.22], 0.018, 0.010);
    }
    appendAxisCylinder(v, idx, rx, ry - 0.032, rz, 0.062, 0.058, 0.052, 14, 0.008, "y");
  }
  // 弯曲碳纤维管状起落架
  for (const sx of [-1, 1]) {
    appendTubePath(v, idx, [
      [sx * 0.24, -0.25, -0.39], [sx * 0.24, -0.295, -0.34], [sx * 0.24, -0.31, -0.22],
      [sx * 0.24, -0.31,  0.22], [sx * 0.24, -0.295,  0.34], [sx * 0.24, -0.26,  0.38],
    ], 0.014, 7);
    for (const sz of [-0.21, 0.21]) {
      appendOrientedStrut(v, idx, [sx * 0.14, -0.08, sz * 0.9], [sx * 0.24, -0.30, sz], 0.020, 0.020);
    }
  }
  // 前置 FLIR 军规球形光电吊舱（位于 -Z 机鼻下方）
  const gimbalProf = [
    [0, -0.074], [0.044, -0.070], [0.068, -0.046], [0.076, -0.014],
    [0.076, 0.014], [0.068, 0.046], [0.044, 0.070], [0, 0.074],
  ];
  appendLathe(v, idx, 0, -0.14, -0.38, gimbalProf, 16, "y", false, 1.5);
  appendBeveledBox(v, idx, 0, -0.075, -0.35, 0.16, 0.024, 0.075, 0.006);
  // 下挂脉冲炮塔基座
  appendAxisCylinder(v, idx, 0, -0.14, 0.03, 0.095, 0.085, 0.048, 14, 0.008, "y");
  appendBeveledBox(v, idx, 0, -0.22, -0.01, 0.125, 0.082, 0.22, 0.014);
  // 尾部双鞭状天线
  for (const sx of [-0.075, 0.075]) {
    appendTubePath(v, idx, [[sx, 0.12, 0.35], [sx * 1.12, 0.24, 0.38], [sx * 1.24, 0.37, 0.43]], 0.0065, 6);
  }
  return { name: "patrol_drone", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// DRN-07 金属细节分层（紫铜定子圈 + 钛合金斜撑 + 散热百叶 + 双管脉冲炮管 + 尾部喷口）
export function buildPatrolDroneDetailMesh() {
  const v = [], idx = [];
  for (const [rx, ry, rz] of DRONE_ROTOR_OFFSETS) {
    const sx = rx > 0 ? 1 : -1;
    const sz = rz > 0 ? 1 : -1;
    appendOrientedStrut(v, idx, [sx * 0.13, -0.055, sz * 0.14], [rx * 0.72, ry - 0.038, rz * 0.72], 0.026, 0.026);
    appendAxisCylinder(v, idx, rx, ry - 0.004, rz, 0.058, 0.058, 0.024, 16, 0.003, "y");
  }
  // 背部 6 片实体冷却散热百叶
  for (let k = 0; k < 6; k++) {
    appendBeveledBox(v, idx, 0, 0.153, -0.01 - k * 0.032, 0.16, 0.010, 0.018, 0.002);
  }
  // 尾部双喷口
  for (const sx of [-0.075, 0.075]) {
    appendAxisCylinder(v, idx, sx, 0.025, 0.445, 0.036, 0.032, 0.045, 12, 0.005, "z");
  }
  // 下挂双管阶梯车削脉冲炮管（朝 -Z）
  for (const sx of [-0.032, 0.032]) {
    appendAxisCylinder(v, idx, sx, -0.22, -0.22, 0.017, 0.015, 0.24, 10, 0.003, "z");
    appendAxisCylinder(v, idx, sx, -0.22, -0.34, 0.022, 0.020, 0.036, 10, 0.003, "z");
  }
  // 光电吊舱主镜头铝圈
  appendAxisCylinder(v, idx, 0.020, -0.14, -0.455, 0.033, 0.028, 0.026, 14, 0.004, "z");
  return { name: "patrol_drone_detail", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// DRN-07 独立高速旋翼（居中于原点，供每帧 ±26 rad/s 旋转：子弹头桨毂 + 3 叶翼型桨 + 外警示环）
export function buildPatrolDroneRotorMesh() {
  const v = [], idx = [];
  const spinProf = [[0, -0.01], [0.044, -0.01], [0.044, 0.018], [0.034, 0.038], [0.016, 0.052], [0, 0.056]];
  appendLathe(v, idx, 0, 0.010, 0, spinProf, 12, "y", false, 1.5);
  for (let k = 0; k < 3; k++) {
    appendPropBlade(v, idx, 0, 0.022, 0, k * (Math.PI * 2 / 3), 0.034, 0.202, 0.038, 0.008);
  }
  // 轻薄叶尖高速运动警示环
  const tipRing = [[0.186, 0.018], [0.204, 0.018], [0.204, 0.026], [0.186, 0.026]];
  appendLathe(v, idx, 0, 0, 0, tipRing, 24, "y", true, 1.0);
  return { name: "patrol_drone_rotor", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// ==============================================================================
// 3. K9-04 Hero 级四足战术机器狗（主装甲壳 + 钛灰高对比分色层 + 独立炮塔 + 4 条活动弹簧腿）
//    地面基准 y = 0.000，骨盆中心 y = 0.64，头部朝向 -Z
// ==============================================================================
export const DOG_HIP_OFFSETS = [
  [ 0.27, 0.62, -0.34], // FL
  [-0.27, 0.62, -0.34], // FR
  [ 0.27, 0.62,  0.34], // RL
  [-0.27, 0.62,  0.34], // RR
];

export function buildRobodogMesh() {
  const v = [], idx = [];
  const py = 0.64;
  // 7 截面放样隐身装甲主壳体（沿 -Z 朝前）
  const carapaceRings = [
    makeOctRing( 0.47, 0, py + 0.045, 0.30, 0.13, 0.04,  0.03, 0.04, 0.02),
    makeOctRing( 0.36, 0, py + 0.065, 0.42, 0.19, 0.055, 0.04, 0.05, 0.02),
    makeOctRing( 0.18, 0, py + 0.075, 0.44, 0.21, 0.06,  0.04, 0.055,0.02),
    makeOctRing( 0.00, 0, py + 0.072, 0.40, 0.20, 0.055, 0.04, 0.05, 0.02),
    makeOctRing(-0.20, 0, py + 0.078, 0.45, 0.21, 0.06,  0.04, 0.055,0.02),
    makeOctRing(-0.37, 0, py + 0.065, 0.41, 0.19, 0.055, 0.04, 0.05, 0.02),
    makeOctRing(-0.47, 0, py + 0.038, 0.29, 0.12, 0.035, 0.03, 0.04, 0.02),
  ];
  appendLoftedShell(v, idx, carapaceRings, true, true, 1.3);
  // 腹部暗钢下底盘与散热片
  const bellyRings = [
    makeOctRing( 0.43, 0, py - 0.055, 0.26, 0.09, 0.02, 0.03,  0.01, 0.04),
    makeOctRing( 0.24, 0, py - 0.068, 0.34, 0.12, 0.02, 0.035, 0.01, 0.05),
    makeOctRing(-0.24, 0, py - 0.068, 0.34, 0.12, 0.02, 0.035, 0.01, 0.05),
    makeOctRing(-0.43, 0, py - 0.055, 0.26, 0.09, 0.02, 0.03,  0.01, 0.04),
  ];
  appendLoftedShell(v, idx, bellyRings, true, true, 1.5);
  for (let iz = 0; iz < 7; iz++) {
    appendBeveledBox(v, idx, 0, py - 0.132, -0.18 + iz * 0.06, 0.20, 0.018, 0.016, 0.004);
  }
  // 4 组车削谐波减速器髋鼓 + 防滚架扶手
  const drumProf = [
    [0, -0.062], [0.095, -0.062], [0.102, -0.052], [0.102, -0.022],
    [0.092, -0.018], [0.092, 0.015], [0.100, 0.022], [0.100, 0.052],
    [0.088, 0.062], [0, 0.062],
  ];
  for (const sx of [-1, 1]) {
    appendTubePath(v, idx, [
      [sx * 0.145, py + 0.145, -0.34], [sx * 0.155, py + 0.195, -0.30],
      [sx * 0.155, py + 0.200,  0.22], [sx * 0.155, py + 0.195,  0.32], [sx * 0.145, py + 0.145, 0.36],
    ], 0.012, 7);
    for (const sz of [-0.34, 0.34]) {
      appendLathe(v, idx, sx * 0.205, 0.62, sz, drumProf, 16, "x", false, 1.6);
    }
  }
  // 前置三目 EO/IR 传感器头部（朝向 -Z）
  const headRings = [
    makeOctRing(-0.48, 0, py + 0.048, 0.20, 0.13, 0.035, 0.03, 0.02, 0.02),
    makeOctRing(-0.58, 0, py + 0.054, 0.27, 0.165,0.045, 0.035,0.03, 0.02),
    makeOctRing(-0.68, 0, py + 0.050, 0.25, 0.15, 0.040, 0.030,0.03, 0.02),
    makeOctRing(-0.73, 0, py + 0.040, 0.21, 0.115,0.030, 0.025,0.02, 0.01),
  ];
  appendLoftedShell(v, idx, headRings, true, true, 1.4);
  appendAxisCylinder(v, idx,  0.044, py + 0.034, -0.742, 0.040, 0.034, 0.032, 14, 0.004, "z");
  appendAxisCylinder(v, idx, -0.048, py + 0.044, -0.742, 0.026, 0.024, 0.026, 12, 0.004, "z");
  // 后置通信电池仓与双柔性天线
  appendBeveledBox(v, idx, 0, py + 0.05, 0.50, 0.24, 0.11, 0.10, 0.018);
  for (const sx of [-0.08, 0.08]) {
    appendTubePath(v, idx, [[sx, py + 0.10, 0.49], [sx * 1.1, py + 0.22, 0.52], [sx * 1.18, py + 0.36, 0.56]], 0.007, 6);
  }
  return { name: "patrol_robodog", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// K9-04 高对比浅钛灰/紫铜轮廓分色层（提亮头罩、肩甲、侧铭牌与髋定子圈，中景剪影极清晰）
export function buildRobodogAccentMesh() {
  const v = [], idx = [];
  const py = 0.64;
  // 头部顶冠高对比钛灰护罩（让头部轮廓立刻与肩部拉开层次）
  appendBeveledBox(v, idx, 0, py + 0.134, -0.60, 0.20, 0.026, 0.19, 0.008);
  appendBeveledBox(v, idx, 0, py + 0.175, -0.23, 0.22, 0.018, 0.18, 0.005);
  // 双侧装甲警示铭牌板 + 髋鼓紫铜定子圈
  for (const sx of [-1, 1]) {
    appendBeveledBox(v, idx, sx * 0.224, py + 0.045, -0.01, 0.018, 0.105, 0.25, 0.004);
    for (const sz of [-0.34, 0.34]) {
      appendAxisCylinder(v, idx, sx * 0.205, 0.62, sz, 0.098, 0.098, 0.026, 16, 0.003, "x");
      appendAxisCylinder(v, idx, sx * 0.268, 0.62, sz, 0.036, 0.032, 0.024, 12, 0.004, "x");
    }
  }
  return { name: "patrol_robodog_accent", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// K9-04 背部独立追踪旋转双管脉冲炮塔（枢轴原点 0,0,0，朝向 -Z）
export function buildRobodogTurretMesh() {
  const v = [], idx = [];
  appendAxisCylinder(v, idx, 0, 0.02, 0, 0.165, 0.140, 0.072, 18, 0.010, "y");
  appendBeveledBox(v, idx, 0, 0.072, 0.02, 0.24, 0.055, 0.24, 0.012);
  for (const sx of [-0.115, 0.115]) {
    appendBeveledBox(v, idx, sx, 0.115, -0.02, 0.042, 0.105, 0.12, 0.010);
    appendAxisCylinder(v, idx, sx, 0.125, 0.04, 0.054, 0.050, 0.070, 14, 0.008, "x");
  }
  const breechRings = [
    makeOctRing( 0.18, 0, 0.13, 0.17, 0.11, 0.025, 0.02, 0.02, 0.01),
    makeOctRing( 0.02, 0, 0.135,0.20, 0.135,0.030, 0.025,0.025,0.01),
    makeOctRing(-0.17, 0, 0.13, 0.16, 0.115,0.025, 0.02, 0.02, 0.01),
  ];
  appendLoftedShell(v, idx, breechRings, true, true, 1.5);
  for (const sx of [-0.042, 0.042]) {
    appendAxisCylinder(v, idx, sx, 0.130, -0.32, 0.024, 0.019, 0.32, 12, 0.004, "z");
    appendAxisCylinder(v, idx, sx, 0.130, -0.49, 0.026, 0.025, 0.048, 12, 0.004, "z");
  }
  appendBeveledBox(v, idx, 0, 0.168, -0.24, 0.065, 0.022, 0.22, 0.005);
  appendBeveledBox(v, idx, 0, 0.215, -0.02, 0.082, 0.056, 0.15, 0.010);
  return { name: "patrol_robodog_turret", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// K9-04 单条高精度活动机械腿（髋枢轴 0,0,0 -> 爪底 y = -0.62，含 3D 螺旋避震弹簧、膝鼓与分体爪垫）
export function buildRobodogLegMesh() {
  const v = [], idx = [];
  // 髋部连接轭
  appendBeveledBox(v, idx, 0, -0.01, 0, 0.072, 0.11, 0.115, 0.014);
  // 大腿双平行结构桁架（略向后微折出工业仿生反曲感）
  for (const sz of [-0.030, 0.030]) {
    appendOrientedStrut(v, idx, [0, -0.02, sz], [0, -0.30, 0.06 + sz * 0.8], 0.026, 0.026);
  }
  // 大腿装甲侧护板
  appendBeveledBox(v, idx, 0, -0.15, 0.03, 0.078, 0.21, 0.078, 0.016);
  // 实体 3D 螺旋避震弹簧 + 液压筒（位于大腿前侧）
  const sh0 = [0, -0.04, -0.052], sh1 = [0, -0.27, 0.012];
  appendOrientedStrut(v, idx, sh0, sh1, 0.014, 0.014);
  appendHelicalSpring(v, idx, sh0, sh1, 0.022, 0.0048, 5.5, 9, 5);
  // 膝关节行星齿轮鼓
  appendAxisCylinder(v, idx, 0, -0.30, 0.06, 0.058, 0.058, 0.092, 14, 0.008, "x");
  // 小腿双桁架 + 护胫板
  appendOrientedStrut(v, idx, [0, -0.31, 0.042], [0, -0.57, -0.012], 0.030, 0.026);
  appendOrientedStrut(v, idx, [0, -0.31, 0.082], [0, -0.57,  0.016], 0.022, 0.022);
  appendBeveledBox(v, idx, 0, -0.43, 0.002, 0.056, 0.18, 0.044, 0.010);
  // 踝关节球铰与分体防滑爪垫（底部准确落在 y = -0.62）
  appendAxisCylinder(v, idx, 0, -0.575, 0.0, 0.030, 0.030, 0.074, 12, 0.006, "x");
  appendBeveledBox(v, idx, 0, -0.594, -0.014, 0.086, 0.024, 0.118, 0.008);
  for (const tz of [-0.048, -0.006, 0.036]) {
    appendBeveledBox(v, idx, 0, -0.611, tz, 0.096, 0.018, 0.032, 0.005);
  }
  return { name: "patrol_robodog_leg", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// ==============================================================================
// 4. Hero 级重型信号干扰信标塔（八角防爆基座 + 4 组撑脚 + 紫铜电磁线圈 + 旋转约束环）
// ==============================================================================
export function buildJammerBeaconMesh() {
  const v = [], idx = [];
  // 阶梯车削八角防爆重型基座
  const baseProf = [
    [0, 0.0], [0.82, 0.0], [0.84, 0.10], [0.76, 0.24], [0.68, 0.30],
    [0.64, 0.44], [0.54, 0.50], [0, 0.50],
  ];
  appendLathe(v, idx, 0, 0, 0, baseProf, 8, "y", false, 1.2);
  // 4 组斜伸重型机械稳定撑脚与锚固脚板
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI * 0.5 + Math.PI * 0.25;
    const ca = Math.cos(a), sa = Math.sin(a);
    appendOrientedStrut(v, idx, [ca * 0.52, 0.48, sa * 0.52], [ca * 0.96, 0.08, sa * 0.96], 0.14, 0.16, 1.3);
    appendBeveledBox(v, idx, ca * 0.98, 0.06, sa * 0.98, 0.32, 0.12, 0.32, 0.025);
  }
  // 装甲电源主机箱（含侧面散热百叶框）
  appendBeveledBox(v, idx, 0, 0.88, 0, 0.92, 0.78, 0.92, 0.05);
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI * 0.5;
    appendBeveledBox(v, idx, Math.cos(a) * 0.47, 0.88, Math.sin(a) * 0.47, 0.42, 0.46, 0.08, 0.015);
  }
  // 3 根斜倾高强结构桁架立柱围护能量舱（向上微收形成工业发射塔剪影）
  for (let k = 0; k < 3; k++) {
    const a = k * (Math.PI * 2 / 3) - Math.PI * 0.5;
    const ca = Math.cos(a), sa = Math.sin(a);
    appendOrientedStrut(v, idx, [ca * 0.54, 1.18, sa * 0.54], [ca * 0.46, 2.66, sa * 0.46], 0.13, 0.15, 1.4);
    appendBeveledBox(v, idx, ca * 0.52, 1.92, sa * 0.52, 0.18, 0.34, 0.18, 0.025);
  }
  // 顶部八角雷达发射冠盖 + 3 层收分干扰天线阵列
  const crownProf = [
    [0, 2.58], [0.64, 2.58], [0.68, 2.68], [0.58, 2.82],
    [0.34, 2.92], [0.22, 3.06], [0, 3.06],
  ];
  appendLathe(v, idx, 0, 0, 0, crownProf, 8, "y", false, 1.3);
  // 顶部 3 片定向干扰反射翼板
  for (let k = 0; k < 3; k++) {
    const a = k * (Math.PI * 2 / 3) + Math.PI / 6;
    const ca = Math.cos(a), sa = Math.sin(a);
    appendOrientedStrut(v, idx, [ca * 0.12, 3.12, sa * 0.12], [ca * 0.42, 3.55, sa * 0.42], 0.06, 0.22, 1.4);
  }
  return { name: "jammer_beacon", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildJammerBeaconAccentMesh() {
  const v = [], idx = [];
  // 底部与顶部 3 圈厚重车削紫铜电磁感应线圈
  const coilProf = [[0.24, -0.04], [0.46, -0.04], [0.49, 0.0], [0.46, 0.04], [0.24, 0.04]];
  for (const cy of [1.34, 1.48, 2.48]) {
    appendLathe(v, idx, 0, cy, 0, coilProf, 20, "y", true, 1.5);
  }
  // 沿 3 根主龙骨爬升的高压输能铜管线（3D 平行标架扫掠）
  for (let k = 0; k < 3; k++) {
    const a = k * (Math.PI * 2 / 3) - Math.PI * 0.5 + 0.18;
    const ca = Math.cos(a), sa = Math.sin(a);
    appendTubePath(v, idx, [
      [ca * 0.56, 0.55, sa * 0.56], [ca * 0.62, 1.15, sa * 0.62],
      [ca * 0.55, 1.92, sa * 0.55], [ca * 0.48, 2.60, sa * 0.48],
    ], 0.024, 8);
  }
  // 顶部阶梯车削高频发射针 + 顶部谐振环
  const mastProf = [
    [0, 3.04], [0.095, 3.04], [0.085, 3.42], [0.125, 3.46], [0.125, 3.52],
    [0.062, 3.56], [0.048, 3.92], [0.022, 4.18], [0, 4.22],
  ];
  appendLathe(v, idx, 0, 0, 0, mastProf, 14, "y", false, 1.6);
  return { name: "jammer_beacon_accent", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildJammerBeaconRingMesh() {
  const v = [], idx = [];
  // 围绕能量核心旋转的陀螺仪双交叉约束环（原点位于核心中心）
  const ringProf = [[0.34, -0.032], [0.42, -0.022], [0.42, 0.022], [0.34, 0.032]];
  appendLathe(v, idx, 0, 0, 0, ringProf, 22, "y", true, 1.5);
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI * 0.5;
    appendBeveledBox(v, idx, Math.cos(a) * 0.42, 0, Math.sin(a) * 0.42, 0.08, 0.09, 0.08, 0.015);
  }
  return { name: "jammer_beacon_ring", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

// ==============================================================================
// 5. AEG-09 极限程序化 CAD 重型双足安保机甲（9 层独立骨骼 + 实时伸缩液压油缸 + 多色陶瓷装甲 + 光学扫描护目镜）
// ==============================================================================
export const MECH_IK_PARAMS = {
  hipX: 0.50,
  hipYBase: 1.40,
  thighLen: 0.72,
  shinLen: 0.74,
  ankleH: 0.14,
  torsoOffsetY: 0.24,
  cannonOffX: 0.92,
  cannonOffY: 0.44,
  cannonOffZ: -0.10,
};

export function buildHeavyMechPelvisMesh() {
  const b = new CADBuilder();
  const C_ARMOR  = [0.24, 0.28, 0.32];
  const C_FRAME  = [0.12, 0.14, 0.17];
  const C_OCHRE  = [0.54, 0.35, 0.12];
  const C_COPPER = [0.62, 0.35, 0.17];
  const C_STEEL  = [0.68, 0.72, 0.76];

  b.part(C_ARMOR, 0.96, (v, idx) => {
    const pelvRings = [
      makeOctRing( 0.44, 0,  0.02, 0.56, 0.26, 0.06, 0.06, 0.06, 0.06),
      makeOctRing( 0.24, 0,  0.04, 0.78, 0.38, 0.08, 0.08, 0.08, 0.08),
      makeOctRing( 0.00, 0,  0.05, 0.86, 0.42, 0.09, 0.08, 0.08, 0.09),
      makeOctRing(-0.24, 0,  0.03, 0.74, 0.38, 0.08, 0.08, 0.08, 0.08),
      makeOctRing(-0.42, 0, -0.02, 0.50, 0.28, 0.06, 0.06, 0.05, 0.06),
    ];
    appendLoftedShell(v, idx, pelvRings, true, true, 1.4);
    const groinRings = [
      makeOctRing(-0.18, 0, -0.08, 0.38, 0.22, 0.05, 0.06, 0.04, 0.06),
      makeOctRing(-0.34, 0, -0.22, 0.32, 0.26, 0.05, 0.07, 0.04, 0.07),
      makeOctRing(-0.43, 0, -0.36, 0.22, 0.16, 0.04, 0.05, 0.03, 0.05),
    ];
    appendLoftedShell(v, idx, groinRings, true, true, 1.5);
  });

  b.part(C_FRAME, 0.52, (v, idx) => {
    const waistProf = [
      [0, 0.14], [0.40, 0.14], [0.44, 0.17], [0.44, 0.22],
      [0.35, 0.25], [0.37, 0.32], [0.30, 0.36], [0, 0.36],
    ];
    appendLathe(v, idx, 0, 0, 0, waistProf, 22, "y", false, 1.6);
    const hipProf = [
      [0, -0.11], [0.19, -0.11], [0.225, -0.085], [0.225, -0.025],
      [0.19, -0.015], [0.19, 0.035], [0.22, 0.055], [0.19, 0.105], [0, 0.11],
    ];
    for (const sx of [-1, 1]) {
      appendLathe(v, idx, sx * 0.42, 0.0, 0.0, hipProf, 22, "x", false, 1.6);
    }
    appendBeveledBox(v, idx, 0, 0.05, 0.44, 0.44, 0.22, 0.18, 0.03);
  });

  b.part(C_OCHRE, 0.98, (v, idx) => {
    appendBeveledBox(v, idx, 0, -0.16, -0.35, 0.24, 0.08, 0.08, 0.015);
    for (const sx of [-0.34, 0.34]) {
      appendBeveledBox(v, idx, sx, 0.18, -0.18, 0.14, 0.06, 0.24, 0.012);
    }
  });
  b.part(C_COPPER, 0.96, (v, idx) => {
    for (const sx of [-1, 1]) {
      appendAxisCylinder(v, idx, sx * 0.42, 0.0, 0.0, 0.205, 0.205, 0.038, 20, 0.005, "x");
      appendTubePath(v, idx, [
        [sx * 0.32, 0.18, 0.18], [sx * 0.44, 0.14, 0.25], [sx * 0.46, 0.02, 0.16],
      ], 0.024, 8);
      appendTubePath(v, idx, [
        [sx * 0.30, 0.18, -0.16], [sx * 0.43, 0.12, -0.22], [sx * 0.44, -0.02, -0.14],
      ], 0.020, 8);
    }
  });
  b.part(C_STEEL, 1.0, (v, idx) => {
    for (const sx of [-1, 1]) {
      appendAxisCylinder(v, idx, sx * 0.50, 0.08, 0.28, 0.052, 0.052, 0.10, 12, 0.01, "x");
    }
  });
  return b.finish("heavy_mech_pelvis");
}

export function buildHeavyMechTorsoMesh() {
  const b = new CADBuilder();
  const C_MAIN   = [0.25, 0.30, 0.33];
  const C_LIGHT  = [0.38, 0.41, 0.43];
  const C_CAVITY = [0.06, 0.07, 0.09];
  const C_FRAME  = [0.15, 0.17, 0.20];
  const C_COPPER = [0.64, 0.36, 0.18];
  const C_OCHRE  = [0.54, 0.35, 0.12];

  b.part(C_MAIN, 0.96, (v, idx) => {
    const chestRings = [
      makeOctRing( 0.64, 0, 0.42, 0.70, 0.54, 0.12, 0.10, 0.10, 0.08),
      makeOctRing( 0.38, 0, 0.48, 1.00, 0.74, 0.16, 0.12, 0.12, 0.10),
      makeOctRing( 0.08, 0, 0.52, 1.22, 0.88, 0.18, 0.14, 0.14, 0.12),
      makeOctRing(-0.24, 0, 0.54, 1.28, 0.92, 0.20, 0.14, 0.16, 0.12),
      makeOctRing(-0.52, 0, 0.50, 1.08, 0.78, 0.18, 0.12, 0.15, 0.10),
      makeOctRing(-0.74, 0, 0.42, 0.76, 0.54, 0.12, 0.10, 0.10, 0.08),
      makeOctRing(-0.86, 0, 0.36, 0.54, 0.34, 0.07, 0.07, 0.06, 0.06),
    ];
    appendLoftedShell(v, idx, chestRings, true, true, 1.3);
    const packRings = [
      makeOctRing(0.56, 0, 0.50, 0.84, 0.76, 0.10, 0.10, 0.08, 0.08),
      makeOctRing(0.78, 0, 0.50, 0.88, 0.78, 0.12, 0.12, 0.10, 0.10),
      makeOctRing(0.95, 0, 0.48, 0.68, 0.60, 0.10, 0.10, 0.08, 0.08),
    ];
    appendLoftedShell(v, idx, packRings, true, true, 1.4);
  });

  b.part(C_LIGHT, 0.98, (v, idx) => {
    const headRings = [
      makeOctRing( 0.26, 0, 1.02, 0.56, 0.24, 0.07, 0.04, 0.08, 0.02),
      makeOctRing( 0.00, 0, 1.06, 0.70, 0.32, 0.09, 0.04, 0.10, 0.02),
      makeOctRing(-0.28, 0, 1.04, 0.66, 0.28, 0.08, 0.04, 0.09, 0.02),
      makeOctRing(-0.50, 0, 0.98, 0.46, 0.18, 0.05, 0.04, 0.06, 0.02),
    ];
    appendLoftedShell(v, idx, headRings, true, true, 1.4);
    const glacis = [
      makeOctRing(-0.54, 0, 0.70, 0.78, 0.12, 0.03, 0.02, 0.06, 0.02),
      makeOctRing(-0.82, 0, 0.56, 0.64, 0.10, 0.03, 0.02, 0.05, 0.02),
    ];
    appendLoftedShell(v, idx, glacis, true, true, 1.5);
  });

  b.part(C_CAVITY, 0.28, (v, idx) => {
    appendBeveledBox(v, idx, 0, 0.44, -0.82, 0.52, 0.14, 0.08, 0.015);
    for (const sx of [-0.36, 0.36]) {
      for (let k = 0; k < 4; k++) {
        appendBeveledBox(v, idx, sx, 0.22 + k * 0.085, -0.74 + k * 0.03, 0.20, 0.038, 0.06, 0.006);
      }
    }
    for (let k = 0; k < 8; k++) {
      appendBeveledBox(v, idx, 0, 0.20 + k * 0.082, 0.94, 0.52, 0.028, 0.09, 0.005);
    }
  });

  b.part(C_FRAME, 0.92, (v, idx) => {
    const nozzleProf = [
      [0, -0.15], [0.115, -0.15], [0.14, -0.06], [0.105, 0.06], [0.145, 0.15], [0.11, 0.15], [0, 0.08],
    ];
    for (const sx of [-0.26, 0.26]) {
      appendLathe(v, idx, sx, 0.92, 0.74, nozzleProf, 18, "y", false, 1.5);
      appendTubePath(v, idx, [[sx * 1.15, 1.00, 0.70], [sx * 1.25, 1.35, 0.76], [sx * 1.38, 1.72, 0.85]], 0.013, 6);
    }
    for (const sx of [-1, 1]) {
      appendAxisCylinder(v, idx, sx * 0.31, 1.02, -0.35, 0.058, 0.050, 0.15, 14, 0.01, "z");
      appendTubePath(v, idx, [
        [sx * 0.36, 0.12, -0.64], [sx * 0.46, 0.36, -0.90],
        [sx * 0.44, 0.78, -0.78], [sx * 0.32, 0.98, -0.46],
      ], 0.026, 8);
      const mountProf = [[0, -0.14], [0.17, -0.14], [0.19, -0.08], [0.16, 0.04], [0.18, 0.14], [0, 0.14]];
      appendLathe(v, idx, sx * 0.67, 0.46, -0.08, mountProf, 18, "x", false, 1.5);
    }
  });

  b.part(C_COPPER, 0.98, (v, idx) => {
    for (const sx of [-0.26, 0.26]) {
      appendAxisCylinder(v, idx, sx, 0.96, 0.74, 0.145, 0.145, 0.045, 18, 0.006, "y");
    }
  });
  b.part(C_OCHRE, 1.0, (v, idx) => {
    for (const sx of [-0.26, 0.26]) {
      appendBeveledBox(v, idx, sx, 0.24, -0.84, 0.10, 0.14, 0.06, 0.012);
    }
  });

  return b.finish("heavy_mech_torso");
}

export function buildHeavyMechAccentMesh() {
  const b = new CADBuilder();
  const C_OCHRE  = [0.54, 0.35, 0.12];
  const C_DARK   = [0.20, 0.23, 0.27];
  const C_WHITE  = [0.48, 0.50, 0.49];
  const C_COPPER = [0.64, 0.36, 0.18];

  b.part(C_OCHRE, 0.98, (v, idx) => {
    for (const sx of [-1, 1]) {
      const shRings = [
        makeOctRing( 0.40, sx * 0.78, 0.88, 0.48, 0.17, 0.04, 0.03, 0.08, 0.02),
        makeOctRing( 0.12, sx * 0.84, 0.92, 0.58, 0.21, 0.05, 0.03, 0.10, 0.02),
        makeOctRing(-0.22, sx * 0.84, 0.90, 0.58, 0.21, 0.05, 0.03, 0.10, 0.02),
        makeOctRing(-0.48, sx * 0.78, 0.84, 0.46, 0.16, 0.04, 0.03, 0.08, 0.02),
      ];
      appendLoftedShell(v, idx, shRings, true, true, 1.5);
      const sideShield = [
        makeOctRing( 0.30, sx * 1.09, 0.64, 0.13, 0.44, 0.03, 0.04, 0.02, 0.03),
        makeOctRing(-0.06, sx * 1.12, 0.62, 0.15, 0.48, 0.03, 0.04, 0.02, 0.03),
        makeOctRing(-0.40, sx * 1.08, 0.60, 0.13, 0.40, 0.03, 0.04, 0.02, 0.03),
      ];
      appendLoftedShell(v, idx, sideShield, true, true, 1.5);
    }
  });

  b.part(C_WHITE, 1.0, (v, idx) => {
    for (const sx of [-1, 1]) {
      appendBeveledBox(v, idx, sx * 0.84, 1.01, -0.06, 0.14, 0.04, 0.62, 0.008);
      appendBeveledBox(v, idx, sx * 1.18, 0.62, -0.06, 0.04, 0.14, 0.52, 0.008);
    }
  });

  b.part(C_DARK, 0.90, (v, idx) => {
    const browRings = [
      makeOctRing(-0.56, 0, 0.80, 0.68, 0.10, 0.03, 0.02, 0.04, 0.02),
      makeOctRing(-0.82, 0, 0.74, 0.58, 0.08, 0.02, 0.02, 0.04, 0.02),
    ];
    appendLoftedShell(v, idx, browRings, true, true, 1.5);
    for (let k = 0; k < 7; k++) {
      appendBeveledBox(v, idx, 0, 1.21, 0.16 - k * 0.072, 0.46, 0.024, 0.038, 0.004);
    }
  });

  b.part(C_COPPER, 0.98, (v, idx) => {
    for (const sx of [-1, 1]) {
      appendTubePath(v, idx, [
        [sx * 0.46, 0.78, 0.52], [sx * 0.60, 0.66, 0.80], [sx * 0.46, 0.32, 0.88], [sx * 0.36, 0.26, 0.68],
      ], 0.029, 8);
    }
  });

  return b.finish("heavy_mech_accent");
}

export function buildHeavyMechCannonMesh() {
  const b = new CADBuilder();
  const C_POD    = [0.26, 0.30, 0.35];
  const C_BARREL = [0.52, 0.56, 0.62];
  const C_COPPER = [0.64, 0.36, 0.18];
  const C_DRUM   = [0.18, 0.21, 0.24];
  const C_OCHRE  = [0.54, 0.35, 0.12];

  b.part(C_POD, 0.96, (v, idx) => {
    const podRings = [
      makeOctRing( 0.42, 0, 0.00, 0.25, 0.27, 0.05, 0.05, 0.03, 0.03),
      makeOctRing( 0.18, 0, 0.02, 0.33, 0.35, 0.06, 0.06, 0.04, 0.04),
      makeOctRing(-0.18, 0, 0.02, 0.33, 0.35, 0.06, 0.06, 0.04, 0.04),
      makeOctRing(-0.44, 0, 0.00, 0.27, 0.29, 0.05, 0.05, 0.03, 0.03),
      makeOctRing(-0.56, 0, 0.00, 0.20, 0.22, 0.04, 0.04, 0.02, 0.02),
    ];
    appendLoftedShell(v, idx, podRings, true, true, 1.5);
  });

  b.part(C_DRUM, 0.88, (v, idx) => {
    const drumProf = [[0, -0.10], [0.15, -0.10], [0.168, -0.07], [0.168, 0.07], [0.15, 0.10], [0, 0.10]];
    appendLathe(v, idx, 0.0, -0.19, 0.12, drumProf, 18, "x", false, 1.6);
    appendTubePath(v, idx, [[0.10, -0.19, 0.06], [0.16, -0.06, -0.04], [0.12, 0.02, -0.10]], 0.027, 8);
  });

  b.part(C_BARREL, 0.98, (v, idx) => {
    const barrelProf = [
      [0, -0.35], [0.046, -0.35], [0.046, -0.16], [0.038, -0.14],
      [0.035,  0.22], [0.050,  0.24], [0.054,  0.29], [0.046,  0.36], [0.033, 0.36], [0, 0.32],
    ];
    for (const dy of [-0.070, 0.070]) {
      appendLathe(v, idx, 0.0, dy, -0.88, barrelProf, 16, "z", false, 1.8);
    }
    appendAxisCylinder(v, idx, 0.0, -0.15, -0.68, 0.027, 0.025, 0.44, 12, 0.005, "z");
  });

  b.part(C_COPPER, 0.98, (v, idx) => {
    for (const dy of [-0.070, 0.070]) {
      appendAxisCylinder(v, idx, 0.0, dy, -0.78, 0.046, 0.046, 0.12, 14, 0.006, "z");
    }
  });
  b.part(C_OCHRE, 1.0, (v, idx) => {
    appendBeveledBox(v, idx, 0.0, 0.0, -0.78, 0.12, 0.23, 0.08, 0.015);
    appendBeveledBox(v, idx, 0.0, 0.19, -0.05, 0.14, 0.04, 0.42, 0.008);
  });

  return b.finish("heavy_mech_cannon");
}

export function buildHeavyMechThighMesh() {
  const b = new CADBuilder();
  const L1 = MECH_IK_PARAMS.thighLen;
  const C_FRAME  = [0.14, 0.16, 0.19];
  const C_ARMOR  = [0.32, 0.37, 0.40];
  const C_OCHRE  = [0.54, 0.35, 0.12];
  const C_COPPER = [0.64, 0.36, 0.18];
  const C_STEEL  = [0.54, 0.58, 0.62];

  b.part(C_FRAME, 0.84, (v, idx) => {
    appendAxisCylinder(v, idx, 0, 0, 0, 0.145, 0.145, 0.24, 18, 0.02, "x");
    for (const sz of [-0.074, 0.074]) {
      appendOrientedStrut(v, idx, [0, -0.02, sz], [0, -L1 + 0.02, sz * 0.85], 0.076, 0.068, 1.4);
    }
  });

  b.part(C_ARMOR, 0.98, (v, idx) => {
    const armorRings = [
      makeOctRing(-0.02, 0, -0.10, 0.29, 0.25, 0.04, 0.04, 0.03, 0.03),
      makeOctRing(-0.08, 0, -0.26, 0.31, 0.31, 0.05, 0.05, 0.04, 0.04),
      makeOctRing(-0.09, 0, -0.46, 0.29, 0.29, 0.05, 0.05, 0.04, 0.04),
      makeOctRing(-0.04, 0, -0.62, 0.25, 0.23, 0.04, 0.04, 0.03, 0.03),
    ];
    appendLoftedShell(v, idx, armorRings, true, true, 1.5);
  });

  b.part(C_OCHRE, 1.0, (v, idx) => {
    for (const sx of [-0.155, 0.155]) {
      appendBeveledBox(v, idx, sx, -0.34, -0.06, 0.03, 0.32, 0.10, 0.008);
    }
  });
  b.part(C_STEEL, 1.0, (v, idx) => {
    const sp0 = [0, -0.10, 0.135], sp1 = [0, -L1 + 0.10, 0.115];
    appendOrientedStrut(v, idx, sp0, sp1, 0.038, 0.038, 1.5);
    appendAxisCylinder(v, idx, 0, -L1, 0, 0.095, 0.085, 0.31, 16, 0.012, "x");
  });
  b.part(C_COPPER, 0.98, (v, idx) => {
    const sp0 = [0, -0.10, 0.135], sp1 = [0, -L1 + 0.10, 0.115];
    appendHelicalSpring(v, idx, sp0, sp1, 0.058, 0.013, 6.0, 9, 5);
  });
  b.part([0.24, 0.27, 0.31], 0.90, (v, idx) => {
    const kneeProf = [
      [0, -0.14], [0.16, -0.14], [0.18, -0.10], [0.18, -0.04],
      [0.152, -0.025], [0.152, 0.025], [0.18, 0.04], [0.18, 0.10], [0.16, 0.14], [0, 0.14],
    ];
    appendLathe(v, idx, 0, -L1, 0, kneeProf, 22, "x", false, 1.6);
  });
  return b.finish("heavy_mech_thigh");
}

export function buildHeavyMechShinMesh() {
  const b = new CADBuilder();
  const L2 = MECH_IK_PARAMS.shinLen;
  const C_FRAME  = [0.16, 0.18, 0.21];
  const C_GREAVE = [0.42, 0.45, 0.48];
  const C_OCHRE  = [0.54, 0.35, 0.12];
  const C_COPPER = [0.62, 0.35, 0.17];

  b.part(C_FRAME, 0.86, (v, idx) => {
    appendOrientedStrut(v, idx, [0, -0.02, -0.02], [0, -L2 + 0.02, 0.0], 0.108, 0.098, 1.4);
    appendOrientedStrut(v, idx, [0, -0.06,  0.12], [0, -L2 + 0.08, 0.11], 0.054, 0.054, 1.5);
    const ankleProf = [[0, -0.12], [0.118, -0.12], [0.135, -0.08], [0.135, 0.08], [0.118, 0.12], [0, 0.12]];
    appendLathe(v, idx, 0, -L2, 0, ankleProf, 18, "x", false, 1.6);
  });

  b.part(C_GREAVE, 0.98, (v, idx) => {
    const shinRings = [
      makeOctRing(-0.15, 0, -0.02, 0.25, 0.16, 0.04, 0.04, 0.04, 0.02),
      makeOctRing(-0.20, 0, -0.18, 0.29, 0.25, 0.05, 0.05, 0.05, 0.03),
      makeOctRing(-0.17, 0, -0.44, 0.26, 0.25, 0.05, 0.05, 0.04, 0.03),
      makeOctRing(-0.11, 0, -0.64, 0.21, 0.16, 0.03, 0.03, 0.03, 0.02),
    ];
    appendLoftedShell(v, idx, shinRings, true, true, 1.5);
  });

  b.part(C_OCHRE, 1.0, (v, idx) => {
    appendBeveledBox(v, idx, 0, -0.05, -0.22, 0.20, 0.14, 0.08, 0.018);
  });

  b.part(C_COPPER, 0.96, (v, idx) => {
    for (const sx of [-0.125, 0.125]) {
      appendTubePath(v, idx, [
        [sx, -0.06, 0.06], [sx * 1.18, -0.34, 0.11], [sx * 0.96, -L2 + 0.06, 0.04],
      ], 0.019, 7);
    }
  });
  return b.finish("heavy_mech_shin");
}

export function buildHeavyMechFootMesh() {
  const b = new CADBuilder();
  const ah = MECH_IK_PARAMS.ankleH;
  const C_SOLE  = [0.14, 0.15, 0.18];
  const C_ARMOR = [0.42, 0.46, 0.50];
  const C_OCHRE = [0.54, 0.35, 0.12];

  b.part(C_ARMOR, 0.96, (v, idx) => {
    const archRings = [
      makeOctRing( 0.18, 0, -0.075, 0.28, 0.11, 0.03, 0.02, 0.04, 0.01),
      makeOctRing( 0.00, 0, -0.070, 0.34, 0.13, 0.03, 0.02, 0.05, 0.01),
      makeOctRing(-0.18, 0, -0.080, 0.30, 0.11, 0.03, 0.02, 0.04, 0.01),
    ];
    appendLoftedShell(v, idx, archRings, true, true, 1.5);
    for (const tx of [-0.145, 0.145]) {
      const toeRings = [
        makeOctRing(-0.12, tx, -0.085, 0.13, 0.10, 0.025, 0.015, 0.02, 0.01),
        makeOctRing(-0.30, tx * 1.12, -0.100, 0.14, 0.08, 0.025, 0.015, 0.02, 0.01),
        makeOctRing(-0.44, tx * 1.15, -0.112, 0.11, 0.056, 0.018, 0.012, 0.015, 0.01),
      ];
      appendLoftedShell(v, idx, toeRings, true, true, 1.6);
    }
    const heelRings = [
      makeOctRing(0.14, 0, -0.085, 0.22, 0.10, 0.025, 0.015, 0.03, 0.01),
      makeOctRing(0.32, 0, -0.105, 0.20, 0.07, 0.020, 0.012, 0.03, 0.01),
    ];
    appendLoftedShell(v, idx, heelRings, true, true, 1.6);
  });

  b.part(C_SOLE, 0.80, (v, idx) => {
    for (const tx of [-0.145, 0.145]) {
      appendBeveledBox(v, idx, tx * 1.12, -ah + 0.018, -0.28, 0.145, 0.036, 0.29, 0.008);
    }
    appendBeveledBox(v, idx, 0, -ah + 0.018, 0.22, 0.23, 0.036, 0.23, 0.008);
  });

  b.part(C_OCHRE, 1.0, (v, idx) => {
    for (const tx of [-0.145, 0.145]) {
      appendBeveledBox(v, idx, tx * 1.14, -0.092, -0.43, 0.115, 0.044, 0.05, 0.008);
    }
  });
  return b.finish("heavy_mech_foot");
}

export function buildHeavyMechPistonMesh() {
  const b = new CADBuilder();
  b.part([0.16, 0.18, 0.22], 0.92, (v, idx) => {
    appendAxisCylinder(v, idx, 0, -0.26, 0, 0.052, 0.052, 0.52, 14, 0.008, "y");
  });
  b.part([0.86, 0.50, 0.22], 1.0, (v, idx) => {
    appendAxisCylinder(v, idx, 0, -0.52, 0, 0.058, 0.058, 0.05, 14, 0.006, "y");
    appendAxisCylinder(v, idx, 0, -0.02, 0, 0.044, 0.044, 0.08, 12, 0.008, "x");
  });
  b.part([0.88, 0.91, 0.95], 1.0, (v, idx) => {
    appendAxisCylinder(v, idx, 0, -0.75, 0, 0.030, 0.030, 0.50, 14, 0.005, "y");
    appendAxisCylinder(v, idx, 0, -0.98, 0, 0.040, 0.040, 0.08, 12, 0.008, "x");
  });
  return b.finish("heavy_mech_piston");
}

export function buildHeavyMechGlassMesh() {
  const b = new CADBuilder();
  b.part([1.0, 0.48, 0.08], 1.0, (v, idx) => {
    appendCurvedLensQuad(v, idx, 0.0, 0.44, -0.865, 0.25, 0.062, -0.022, 12, 4);
  });
  return b.finish("heavy_mech_glass");
}

// ==============================================================================
// 5. 高亮自发光能量弹道 / 枪口火光 / 命中火花核心块
// ==============================================================================
export function buildPlasmaBoltMesh() {
  const v = [], idx = [];
  appendBeveledBox(v, idx, 0, 0, 0, 1.0, 1.0, 1.0, 0.22);
  return { name: "plasma_bolt", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}
