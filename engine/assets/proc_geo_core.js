// APEIRON-WGPU Core Procedural Geometry Primitives (proc_geo_core.js)
// Lightweight subset imported directly by bridge/minimal projects; full utilities live in proc_geo.js.
// APEIRON-WGPU v2.2 通用程序化几何库 (proc_geo.js)
// 零外部依赖，直出 APEIRON Uber-Buffer 顶点数组格式:
//   { name, vertices: Float32Array (stride 8: pos3, norm3, uv2), colors: Float32Array (stride 4: rgb, ao), indices: Uint32Array, radius }
// 覆盖：Box / BeveledBox / Plane / Cylinder / Sphere / Capsule / Torus / Lathe (车削) /
//      Extrude2D (任意凹凸2D轮廓+内孔+倒角拉伸) / CatmullRomTube (无翻转Parallel-Transport样条管) /
//      世界空间UV投影 / 空间哈希焊接与二面角平滑法线 / 仿射变换 / 多网格高效合并 / 层级组装器 ProcGeoGroup

const TAU = Math.PI * 2;
const DEG2RAD = Math.PI / 180;

function _norm3(x, y, z) {
  const l = Math.hypot(x, y, z);
  return l > 1e-8 ? [x / l, y / l, z / l] : [0, 1, 0];
}

function _cross3(ax, ay, az, bx, by, bz) {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

function _dot3(ax, ay, az, bx, by, bz) {
  return ax * bx + ay * by + az * bz;
}

function computeBoundingRadius(vertices) {
  let maxR2 = 0;
  for (let i = 0; i < vertices.length; i += 8) {
    const x = vertices[i], y = vertices[i + 1], z = vertices[i + 2];
    const r2 = x * x + y * y + z * z;
    if (r2 > maxR2) maxR2 = r2;
  }
  return Math.sqrt(maxR2);
}

function _makeColors(vertCount, color = [1, 1, 1], ao = 1.0) {
  const c = new Float32Array(vertCount * 4);
  const r = color[0], g = color[1], b = color[2];
  for (let i = 0; i < vertCount; i++) {
    const o = i * 4;
    c[o] = r; c[o + 1] = g; c[o + 2] = b; c[o + 3] = ao;
  }
  return c;
}

function _finalizeMesh(name, vertsArr, idxArr, opts = {}) {
  const vertices = vertsArr instanceof Float32Array ? vertsArr : new Float32Array(vertsArr);
  const indices = idxArr instanceof Uint32Array ? idxArr : new Uint32Array(idxArr);
  const vCount = vertices.length / 8;
  const colors = opts.colors && opts.colors.length === vCount * 4
    ? opts.colors
    : _makeColors(vCount, opts.color || [1, 1, 1], opts.ao !== undefined ? opts.ao : 1.0);
  const mesh = { name: name || "proc_mesh", vertices, colors, indices, radius: 0 };
  if (opts.pivot === "bottom") {
    let minY = Infinity;
    for (let i = 0; i < vertices.length; i += 8) {
      if (vertices[i + 1] < minY) minY = vertices[i + 1];
    }
    if (isFinite(minY) && Math.abs(minY) > 1e-7) {
      for (let i = 0; i < vertices.length; i += 8) vertices[i + 1] -= minY;
    }
  }
  if (opts.worldUV) applyWorldUV(mesh, opts.uvScale || 1.0, opts.uvOffset || [0, 0]);
  mesh.radius = computeBoundingRadius(mesh.vertices);
  return mesh;
}

function _pushQuadWorld(v, idx, p0, p1, p2, p3, n, uvScale = 1.0) {
  const base = v.length / 8;
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  const pts = [p0, p1, p2, p3];
  for (let i = 0; i < 4; i++) {
    const p = pts[i];
    let u, vv;
    if (ax >= ay && ax >= az) { u = p[2] * uvScale; vv = p[1] * uvScale; }
    else if (ay >= ax && ay >= az) { u = p[0] * uvScale; vv = p[2] * uvScale; }
    else { u = p[0] * uvScale; vv = p[1] * uvScale; }
    v.push(p[0], p[1], p[2], n[0], n[1], n[2], u, vv);
  }
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const wx = p2[0] - p0[0], wy = p2[1] - p0[1], wz = p2[2] - p0[2];
  const [cx, cy, cz] = _cross3(ux, uy, uz, wx, wy, wz);
  if (_dot3(cx, cy, cz, n[0], n[1], n[2]) >= 0) {
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  } else {
    idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
}

// ==================== 1. 基础几何原语 ====================

export function createBox(sx = 1, sy = 1, sz = 1, opts = {}) {
  const v = [], idx = [];
  const uvScale = opts.uvScale !== undefined ? opts.uvScale : 1.0;
  const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
  _pushQuadWorld(v, idx, [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz], [0, 0, 1], uvScale);
  _pushQuadWorld(v, idx, [hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz], [0, 0, -1], uvScale);
  _pushQuadWorld(v, idx, [hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [1, 0, 0], uvScale);
  _pushQuadWorld(v, idx, [-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-1, 0, 0], uvScale);
  _pushQuadWorld(v, idx, [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz], [0, 1, 0], uvScale);
  _pushQuadWorld(v, idx, [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz], [0, -1, 0], uvScale);
  return _finalizeMesh(opts.name || "box", v, idx, opts);
}

export function createPlane(width = 1, height = 1, segsX = 1, segsY = 1, opts = {}) {
  const v = [], idx = [];
  const axis = opts.axis || "y"; // "y" = XZ horizontal plane, "z" = XY vertical plane
  const uvScale = opts.uvScale !== undefined ? opts.uvScale : 1.0;
  const heightFn = opts.heightFn || null;
  const sx = Math.max(1, segsX | 0);
  const sy = Math.max(1, segsY | 0);
  const hw = width * 0.5, hh = height * 0.5;

  for (let j = 0; j <= sy; j++) {
    const ty = j / sy;
    for (let i = 0; i <= sx; i++) {
      const tx = i / sx;
      const a = (tx - 0.5) * width;
      const b = (ty - 0.5) * height;
      if (axis === "y") {
        const h = heightFn ? heightFn(a, b) : 0;
        let n = [0, 1, 0];
        if (heightFn) {
          const eps = Math.min(width / sx, height / sy) * 0.25;
          const hx = (heightFn(a + eps, b) - heightFn(a - eps, b)) / (2 * eps);
          const hz = (heightFn(a, b + eps) - heightFn(a, b - eps)) / (2 * eps);
          n = _norm3(-hx, 1, -hz);
        }
        v.push(a, h, b, n[0], n[1], n[2], (a + hw) * uvScale, (b + hh) * uvScale);
      } else {
        const h = heightFn ? heightFn(a, b) : 0;
        v.push(a, b, h, 0, 0, 1, (a + hw) * uvScale, (b + hh) * uvScale);
      }
    }
  }
  const row = sx + 1;
  for (let j = 0; j < sy; j++) {
    for (let i = 0; i < sx; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      if (axis === "y") idx.push(a, c, b, b, c, d);
      else idx.push(a, b, d, a, d, c);
    }
  }
  return _finalizeMesh(opts.name || "plane", v, idx, opts);
}

export function createSphere(radius = 0.5, widthSegs = 24, heightSegs = 16, opts = {}) {
  const ws = Math.max(4, widthSegs | 0);
  const hs = Math.max(3, heightSegs | 0);
  const phiStart = opts.phiStart || 0;
  const phiLength = opts.phiLength !== undefined ? opts.phiLength : TAU;
  const thetaStart = opts.thetaStart || 0;
  const thetaLength = opts.thetaLength !== undefined ? opts.thetaLength : Math.PI;
  const uvScale = opts.uvScale !== undefined ? opts.uvScale : 1.0;

  const v = [], idx = [];
  for (let iy = 0; iy <= hs; iy++) {
    const tv = iy / hs;
    const theta = thetaStart + tv * thetaLength;
    const sinT = Math.sin(theta), cosT = Math.cos(theta);
    for (let ix = 0; ix <= ws; ix++) {
      const tu = ix / ws;
      const phi = phiStart + tu * phiLength;
      const nx = -Math.cos(phi) * sinT;
      const ny = cosT;
      const nz = Math.sin(phi) * sinT;
      v.push(nx * radius, ny * radius, nz * radius, nx, ny, nz, tu * TAU * radius * uvScale, tv * Math.PI * radius * uvScale);
    }
  }
  const row = ws + 1;
  for (let iy = 0; iy < hs; iy++) {
    for (let ix = 0; ix < ws; ix++) {
      const a = iy * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      if (iy > 0 || thetaStart > 1e-4) idx.push(a, c, b);
      if (iy < hs - 1 || thetaStart + thetaLength < Math.PI - 1e-4) idx.push(b, c, d);
    }
  }
  return _finalizeMesh(opts.name || "sphere", v, idx, opts);
}

export function createCapsule(radius = 0.35, length = 1.0, capSegs = 8, radialSegs = 20, opts = {}) {
  const cs = Math.max(3, capSegs | 0);
  const rs = Math.max(6, radialSegs | 0);
  const halfL = Math.max(0, length) * 0.5;
  const profile = [];
  // Bottom hemisphere: theta from -PI/2 to 0
  for (let i = 0; i <= cs; i++) {
    const a = -Math.PI * 0.5 + (i / cs) * (Math.PI * 0.5);
    profile.push([Math.max(0, Math.cos(a) * radius), -halfL + Math.sin(a) * radius]);
  }
  // Top hemisphere: theta from 0 to +PI/2
  for (let i = 0; i <= cs; i++) {
    const a = (i / cs) * (Math.PI * 0.5);
    profile.push([Math.max(0, Math.cos(a) * radius), halfL + Math.sin(a) * radius]);
  }
  return createLathe(profile, rs, {
    name: opts.name || "capsule",
    axis: opts.axis || "y",
    uvScale: opts.uvScale !== undefined ? opts.uvScale : 1.0,
    creaseAngleDeg: 85,
    pivot: opts.pivot,
    color: opts.color,
    ao: opts.ao,
    worldUV: opts.worldUV,
  });
}

export function createTorus(majorRadius = 0.6, minorRadius = 0.18, radialSegs = 16, tubularSegs = 32, opts = {}) {
  const rs = Math.max(4, radialSegs | 0);
  const ts = Math.max(6, tubularSegs | 0);
  const arc = opts.arc !== undefined ? opts.arc : TAU;
  const axis = opts.axis || "y"; // torus normal axis: "y" lies flat on XZ, "z" faces +Z
  const uvScale = opts.uvScale !== undefined ? opts.uvScale : 1.0;

  const v = [], idx = [];
  const xfp = (x, y, z) => axis === "z" ? [x, z, y] : (axis === "x" ? [y, x, z] : [x, y, z]);
  const xfn = (x, y, z) => axis === "z" ? [x, z, y] : (axis === "x" ? [y, x, z] : [x, y, z]);

  for (let j = 0; j <= rs; j++) {
    const vAng = (j / rs) * TAU;
    const cosV = Math.cos(vAng), sinV = Math.sin(vAng);
    for (let i = 0; i <= ts; i++) {
      const uAng = (i / ts) * arc;
      const cosU = Math.cos(uAng), sinU = Math.sin(uAng);
      const r = majorRadius + minorRadius * cosV;
      const px = r * cosU;
      const py = minorRadius * sinV;
      const pz = r * sinU;
      const nx = cosV * cosU;
      const ny = sinV;
      const nz = cosV * sinU;
      const p = xfp(px, py, pz);
      const n = xfn(nx, ny, nz);
      v.push(p[0], p[1], p[2], n[0], n[1], n[2], uAng * majorRadius * uvScale, vAng * minorRadius * uvScale);
    }
  }
  const row = ts + 1;
  for (let j = 0; j < rs; j++) {
    for (let i = 0; i < ts; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      // Check winding for right-handed outward normal
      const pA = [v[a * 8], v[a * 8 + 1], v[a * 8 + 2]];
      const pB = [v[b * 8], v[b * 8 + 1], v[b * 8 + 2]];
      const pC = [v[c * 8], v[c * 8 + 1], v[c * 8 + 2]];
      const nA = [v[a * 8 + 3], v[a * 8 + 4], v[a * 8 + 5]];
      const cr = _cross3(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2], pC[0] - pA[0], pC[1] - pA[1], pC[2] - pA[2]);
      if (_dot3(cr[0], cr[1], cr[2], nA[0], nA[1], nA[2]) >= 0) {
        idx.push(a, b, c, b, d, c);
      } else {
        idx.push(a, c, b, b, c, d);
      }
    }
  }
  return _finalizeMesh(opts.name || "torus", v, idx, opts);
}

// ==================== 2. 车削旋转体 (Lathe) ====================

export function createLathe(profilePoints, segs = 24, opts = {}) {
  const nSeg = Math.max(3, segs | 0);
  const axis = opts.axis || "y";
  const phiStart = opts.phiStart || 0;
  const phiLength = opts.phiLength !== undefined ? opts.phiLength : TAU;
  const uvScale = opts.uvScale !== undefined ? opts.uvScale : 1.0;
  const creaseCos = Math.cos((opts.creaseAngleDeg !== undefined ? opts.creaseAngleDeg : 52) * DEG2RAD);

  const raw = profilePoints.map((pt) => (Array.isArray(pt) ? [pt[0], pt[1]] : [pt.x, pt.y]));
  const pts = opts.closedLoop ? [...raw, raw[0]] : raw;
  const nPts = pts.length;
  if (nPts < 2) return _finalizeMesh(opts.name || "lathe_empty", [], [], opts);

  // Per-segment outward radial/vertical normals and arc-length V coordinates
  const segCount = nPts - 1;
  const segN = new Array(segCount);
  const arcV = new Float32Array(nPts);
  let meanR = 0;
  for (let i = 0; i < nPts; i++) meanR += Math.abs(pts[i][0]);
  meanR = Math.max(0.05, meanR / nPts);

  for (let k = 0; k < segCount; k++) {
    const dr = pts[k + 1][0] - pts[k][0];
    const dy = pts[k + 1][1] - pts[k][1];
    const len = Math.hypot(dr, dy);
    arcV[k + 1] = arcV[k] + len;
    segN[k] = len > 1e-7 ? [dy / len, -dr / len] : [1, 0];
  }

  // Determine signed area orientation if closedLoop, ensuring normals face outward
  if (opts.closedLoop) {
    let area2 = 0;
    for (let k = 0; k < segCount; k++) {
      area2 += pts[k][0] * pts[k + 1][1] - pts[k + 1][0] * pts[k][1];
    }
    if (area2 < 0) {
      for (let k = 0; k < segCount; k++) { segN[k][0] = -segN[k][0]; segN[k][1] = -segN[k][1]; }
    }
  }

  const xfp = (x, y, z) => {
    if (axis === "x") return [y, -x, z];
    if (axis === "z") return [x, -z, y];
    return [x, y, z];
  };
  const xfn = (x, y, z) => {
    if (axis === "x") return _norm3(y, -x, z);
    if (axis === "z") return _norm3(x, -z, y);
    return _norm3(x, y, z);
  };

  // Compute vertex-split normals per segment end (smooth when dihedral <= creaseAngle, hard when sharp corner)
  const v = [], idx = [];
  for (let k = 0; k < segCount; k++) {
    const [r0, y0] = pts[k];
    const [r1, y1] = pts[k + 1];
    if (Math.hypot(r1 - r0, y1 - y0) < 1e-7) continue;

    let n0r = segN[k][0], n0y = segN[k][1];
    let n1r = segN[k][0], n1y = segN[k][1];

    const prevK = k > 0 ? k - 1 : (opts.closedLoop ? segCount - 1 : -1);
    if (prevK >= 0 && segN[prevK][0] * n0r + segN[prevK][1] * n0y >= creaseCos) {
      const len = Math.hypot(segN[prevK][0] + n0r, segN[prevK][1] + n0y) || 1;
      n0r = (segN[prevK][0] + n0r) / len;
      n0y = (segN[prevK][1] + n0y) / len;
    }
    const nextK = k < segCount - 1 ? k + 1 : (opts.closedLoop ? 0 : -1);
    if (nextK >= 0 && segN[nextK][0] * n1r + segN[nextK][1] * n1y >= creaseCos) {
      const len = Math.hypot(segN[nextK][0] + n1r, segN[nextK][1] + n1y) || 1;
      n1r = (segN[nextK][0] + n1r) / len;
      n1y = (segN[nextK][1] + n1y) / len;
    }

    const base = v.length / 8;
    const stride = nSeg + 1;
    const rows = [
      [r0, y0, n0r, n0y, arcV[k] * uvScale],
      [r1, y1, n1r, n1y, arcV[k + 1] * uvScale],
    ];
    for (const [rc, yc, nr, ny, vc] of rows) {
      for (let i = 0; i <= nSeg; i++) {
        const uFrac = i / nSeg;
        const ang = phiStart + uFrac * phiLength;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const p = xfp(ca * rc, yc, sa * rc);
        const n = xfn(ca * nr, ny, sa * nr);
        const uCoord = (rc < 1e-4 ? 0.5 : uFrac * phiLength * meanR) * uvScale;
        v.push(p[0], p[1], p[2], n[0], n[1], n[2], uCoord, vc);
      }
    }

    // Determine consistent outward winding for this strip
    const midA = base;
    const midB = base + 1;
    const midC = base + stride;
    const midD = base + stride + 1;
    const pickFlip = () => {
      const ia = (r0 > 1e-5 ? midA : midC) * 8;
      const ib = (r0 > 1e-5 ? midB : midD) * 8;
      const ic = (r0 > 1e-5 ? midC : midA) * 8;
      const cr = _cross3(v[ic] - v[ia], v[ic + 1] - v[ia + 1], v[ic + 2] - v[ia + 2],
                        v[ib] - v[ia], v[ib + 1] - v[ia + 1], v[ib + 2] - v[ia + 2]);
      const nrRef = [v[ia + 3], v[ia + 4], v[ia + 5]];
      return _dot3(cr[0], cr[1], cr[2], nrRef[0], nrRef[1], nrRef[2]) < 0;
    };
    const flip = pickFlip();
    for (let i = 0; i < nSeg; i++) {
      const a = base + i, bI = a + 1, c = a + stride, d = c + 1;
      if (!flip) {
        if (r0 > 1e-6) idx.push(a, c, bI);
        if (r1 > 1e-6) idx.push(bI, c, d);
      } else {
        if (r0 > 1e-6) idx.push(a, bI, c);
        if (r1 > 1e-6) idx.push(bI, d, c);
      }
    }
  }
  return _finalizeMesh(opts.name || "lathe", v, idx, opts);
}

// ==================== 3. 2D 轮廓拉伸 (Extrude2D，含凹凸 Ear-Clipping + 内孔 + 倒角) ====================

function signedArea2D(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function pointInTri2D(px, py, ax, ay, bx, by, cx, cy) {
  const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

function bridgeHolesIntoContour(outerCCW, holesCW) {
  // Sort holes by rightmost X descending (Eberly algorithm)
  const holeList = holesCW.map((h) => {
    let maxIdx = 0;
    for (let i = 1; i < h.length; i++) if (h[i][0] > h[maxIdx][0]) maxIdx = i;
    return { ring: h, maxIdx, maxX: h[maxIdx][0] };
  }).sort((a, b) => b.maxX - a.maxX);

  let poly = outerCCW.map((p) => [p[0], p[1]]);
  for (const h of holeList) {
    const M = h.ring[h.maxIdx];
    const mx = M[0], my = M[1];
    // Cast ray +X from M to find closest visible edge intersection on poly
    let bestT = Infinity;
    let bestEdge = -1;
    let bestIx = Infinity;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      if ((a[1] > my) === (b[1] > my)) continue;
      if (Math.abs(b[1] - a[1]) < 1e-10) continue;
      const t = (my - a[1]) / (b[1] - a[1]);
      if (t < -1e-8 || t > 1 + 1e-8) continue;
      const ix = a[0] + t * (b[0] - a[0]);
      if (ix >= mx - 1e-8 && ix < bestIx) {
        bestIx = ix;
        bestT = t;
        bestEdge = i;
      }
    }
    let bridgeIdx = 0;
    if (bestEdge >= 0) {
      const a = poly[bestEdge], b = poly[(bestEdge + 1) % n];
      let candIdx = a[0] >= b[0] ? bestEdge : (bestEdge + 1) % n;
      const P = poly[candIdx];
      // Check if any reflex vertex lies inside triangle (M, I, P)
      const I = [bestIx, my];
      let minAngleCos = -2;
      let chosen = candIdx;
      const triArea = (I[0] - mx) * (P[1] - my) - (I[1] - my) * (P[0] - mx);
      for (let i = 0; i < n; i++) {
        if (i === candIdx) continue;
        const q = poly[i];
        if (q[0] < mx - 1e-8) continue;
        const inTri = triArea >= 0
          ? pointInTri2D(q[0], q[1], mx, my, I[0], I[1], P[0], P[1])
          : pointInTri2D(q[0], q[1], mx, my, P[0], P[1], I[0], I[1]);
        if (inTri) {
          const dx = q[0] - mx, dy = q[1] - my;
          const dist = Math.hypot(dx, dy);
          if (dist > 1e-8) {
            const angCos = dx / dist;
            if (angCos > minAngleCos) { minAngleCos = angCos; chosen = i; }
          }
        }
      }
      bridgeIdx = chosen;
    } else {
      // Fallback: nearest vertex to M
      let bestD2 = Infinity;
      for (let i = 0; i < n; i++) {
        const d2 = (poly[i][0] - mx) ** 2 + (poly[i][1] - my) ** 2;
        if (d2 < bestD2) { bestD2 = d2; bridgeIdx = i; }
      }
    }
    const merged = [];
    for (let i = 0; i <= bridgeIdx; i++) merged.push(poly[i]);
    const hn = h.ring.length;
    for (let k = 0; k <= hn; k++) merged.push(h.ring[(h.maxIdx + k) % hn]);
    for (let i = bridgeIdx; i < n; i++) merged.push(poly[i]);
    poly = merged;
  }
  return poly;
}

function earClip2D(polyCCW) {
  const n = polyCCW.length;
  if (n < 3) return [];
  const verts = [];
  for (let i = 0; i < n; i++) verts.push(i);
  const tris = [];
  let guard = n * n + 16;

  while (verts.length > 3 && guard-- > 0) {
    let earFound = false;
    const m = verts.length;
    for (let i = 0; i < m; i++) {
      const ia = verts[(i + m - 1) % m];
      const ib = verts[i];
      const ic = verts[(i + 1) % m];
      const a = polyCCW[ia], b = polyCCW[ib], c = polyCCW[ic];
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross <= 1e-10) continue; // reflex or collinear
      let hasInside = false;
      for (let j = 0; j < m; j++) {
        const idxJ = verts[j];
        if (idxJ === ia || idxJ === ib || idxJ === ic) continue;
        const p = polyCCW[idxJ];
        if (Math.abs(p[0] - a[0]) < 1e-9 && Math.abs(p[1] - a[1]) < 1e-9) continue;
        if (Math.abs(p[0] - b[0]) < 1e-9 && Math.abs(p[1] - b[1]) < 1e-9) continue;
        if (Math.abs(p[0] - c[0]) < 1e-9 && Math.abs(p[1] - c[1]) < 1e-9) continue;
        if (pointInTri2D(p[0], p[1], a[0], a[1], b[0], b[1], c[0], c[1])) {
          hasInside = true;
          break;
        }
      }
      if (!hasInside) {
        tris.push(ia, ib, ic);
        verts.splice(i, 1);
        earFound = true;
        break;
      }
    }
    if (!earFound) {
      // Degenerate vertex fallback: clip vertex with smallest positive area
      tris.push(verts[0], verts[1], verts[2]);
      verts.splice(1, 1);
    }
  }
  if (verts.length === 3) tris.push(verts[0], verts[1], verts[2]);
  return tris;
}

function offsetRing2D(ring, delta, isCCW) {
  const n = ring.length;
  const out = new Array(n);
  const sign = isCCW ? 1 : -1;
  for (let i = 0; i < n; i++) {
    const prev = ring[(i + n - 1) % n];
    const curr = ring[i];
    const next = ring[(i + 1) % n];
    let e0x = curr[0] - prev[0], e0y = curr[1] - prev[1];
    let e1x = next[0] - curr[0], e1y = next[1] - curr[1];
    const l0 = Math.hypot(e0x, e0y) || 1;
    const l1 = Math.hypot(e1x, e1y) || 1;
    e0x /= l0; e0y /= l0;
    e1x /= l1; e1y /= l1;
    // Outward normal of CCW edge (ex, ey) is (ey, -ex)
    const n0x = e0y * sign, n0y = -e0x * sign;
    const n1x = e1y * sign, n1y = -e1x * sign;
    let bx = n0x + n1x, by = n0y + n1y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-6) {
      out[i] = [curr[0] + n0x * delta, curr[1] + n0y * delta];
    } else {
      bx /= bl; by /= bl;
      const cosHalf = Math.max(0.35, bx * n0x + by * n0y);
      const miter = Math.min(2.4, 1.0 / cosHalf);
      out[i] = [curr[0] + bx * delta * miter, curr[1] + by * delta * miter];
    }
  }
  return out;
}

export function createExtrude2D(contour2D, depth = 0.2, opts = {}) {
  const uvScale = opts.uvScale !== undefined ? opts.uvScale : 1.0;
  const centerZ = opts.centerZ !== false;
  const bevelSize = Math.max(0, opts.bevelSize || 0);
  const bevelThick = Math.max(0, opts.bevelThickness !== undefined ? opts.bevelThickness : bevelSize);
  const bevelSegs = bevelSize > 1e-5 && bevelThick > 1e-5 ? Math.max(1, (opts.bevelSegs || 2) | 0) : 0;

  let outer = contour2D.map((p) => [p[0], p[1]]);
  if (signedArea2D(outer) < 0) outer.reverse();

  const holes = (opts.holes || []).map((h) => {
    const arr = h.map((p) => [p[0], p[1]]);
    if (signedArea2D(arr) > 0) arr.reverse(); // holes must be CW
    return arr;
  });

  const z0 = centerZ ? -depth * 0.5 : 0;
  const z1 = z0 + depth;

  // Build Z slices (front/back bevels + straight body)
  // slice: { z, offset } where offset=0 is full contour, offset=-bevelSize is inset cap
  const slices = [];
  if (bevelSegs > 0) {
    for (let s = 0; s <= bevelSegs; s++) {
      const a = (s / bevelSegs) * (Math.PI * 0.5);
      slices.push({ z: z0 - bevelThick * Math.cos(a), off: -bevelSize * (1 - Math.sin(a)) });
    }
    for (let s = 0; s <= bevelSegs; s++) {
      const a = (s / bevelSegs) * (Math.PI * 0.5);
      slices.push({ z: z1 + bevelThick * Math.sin(a), off: -bevelSize * (1 - Math.cos(a)) });
    }
  } else {
    slices.push({ z: z0, off: 0 });
    slices.push({ z: z1, off: 0 });
  }

  const v = [], idx = [];

  // Emit front (+Z) and back (-Z) caps using ear-clipping on inset cap contour + holes
  const capOuter = bevelSegs > 0 ? offsetRing2D(outer, -bevelSize, true) : outer;
  const capHoles = bevelSegs > 0 ? holes.map((h) => offsetRing2D(h, bevelSize, false)) : holes;
  const bridged = capHoles.length > 0 ? bridgeHolesIntoContour(capOuter, capHoles) : capOuter;
  const capTris = earClip2D(bridged);

  const zFront = slices[slices.length - 1].z;
  const zBack = slices[0].z;
  const frontBase = v.length / 8;
  for (let i = 0; i < bridged.length; i++) {
    const p = bridged[i];
    v.push(p[0], p[1], zFront, 0, 0, 1, p[0] * uvScale, p[1] * uvScale);
  }
  for (let i = 0; i < capTris.length; i += 3) {
    idx.push(frontBase + capTris[i], frontBase + capTris[i + 1], frontBase + capTris[i + 2]);
  }

  const backBase = v.length / 8;
  for (let i = 0; i < bridged.length; i++) {
    const p = bridged[i];
    v.push(p[0], p[1], zBack, 0, 0, -1, -p[0] * uvScale, p[1] * uvScale);
  }
  for (let i = 0; i < capTris.length; i += 3) {
    idx.push(backBase + capTris[i], backBase + capTris[i + 2], backBase + capTris[i + 1]);
  }

  // Emit side walls for outer contour (CCW) and every hole (CW)
  const emitWall = (ring, isCCW) => {
    const n = ring.length;
    const perim = new Float32Array(n + 1);
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      perim[i + 1] = perim[i] + Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    const rings3D = slices.map((sl) => {
      const r2 = Math.abs(sl.off) > 1e-7 ? offsetRing2D(ring, isCCW ? sl.off : -sl.off, isCCW) : ring;
      return r2.map((p) => [p[0], p[1], sl.z]);
    });

    for (let s = 0; s < rings3D.length - 1; s++) {
      const rA = rings3D[s];
      const rB = rings3D[s + 1];
      for (let i = 0; i < n; i++) {
        const ni = (i + 1) % n;
        const p0 = rA[i], p1 = rA[ni], p2 = rB[ni], p3 = rB[i];
        const cr = _cross3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2],
                          p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]);
        const nn = _norm3(cr[0], cr[1], cr[2]);
        const base = v.length / 8;
        const u0 = perim[i] * uvScale, u1 = perim[i + 1] * uvScale;
        const v0 = p0[2] * uvScale, v1 = p3[2] * uvScale;
        v.push(p0[0], p0[1], p0[2], nn[0], nn[1], nn[2], u0, v0);
        v.push(p1[0], p1[1], p1[2], nn[0], nn[1], nn[2], u1, v0);
        v.push(p2[0], p2[1], p2[2], nn[0], nn[1], nn[2], u1, v1);
        v.push(p3[0], p3[1], p3[2], nn[0], nn[1], nn[2], u0, v1);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
  };

  emitWall(outer, true);
  for (const h of holes) emitWall(h, false);

  return _finalizeMesh(opts.name || "extrude2d", v, idx, opts);
}

// ==================== 4. 3D Catmull-Rom 样条管道 (Parallel Transport Frame) ====================

function evalCatmullRom(p0, p1, p2, p3, t, tension = 0.5) {
  const t2 = t * t, t3 = t2 * t;
  const s = tension;
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const m1 = s * (p2[c] - p0[c]);
    const m2 = s * (p3[c] - p1[c]);
    out[c] = (2 * t3 - 3 * t2 + 1) * p1[c]
      + (t3 - 2 * t2 + t) * m1
      + (-2 * t3 + 3 * t2) * p2[c]
      + (t3 - t2) * m2;
  }
  return out;
}

export function sampleCatmullRomCurve(controlPoints, segments = 32, opts = {}) {
  const closed = !!opts.closed;
  const tension = opts.tension !== undefined ? opts.tension : 0.5;
  const pts = controlPoints.map((p) => [p[0], p[1], p[2]]);
  const n = pts.length;
  if (n < 2) return pts;

  const spanCount = closed ? n : n - 1;
  const segs = Math.max(spanCount, segments | 0);
  const out = new Array(segs + 1);
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * spanCount;
    const segIdx = Math.min(spanCount - 1, Math.floor(u));
    const localT = u - segIdx;
    let i0, i1, i2, i3;
    if (closed) {
      i0 = (segIdx - 1 + n) % n;
      i1 = segIdx % n;
      i2 = (segIdx + 1) % n;
      i3 = (segIdx + 2) % n;
    } else {
      i0 = Math.max(0, segIdx - 1);
      i1 = segIdx;
      i2 = Math.min(n - 1, segIdx + 1);
      i3 = Math.min(n - 1, segIdx + 2);
    }
    out[i] = evalCatmullRom(pts[i0], pts[i1], pts[i2], pts[i3], localT, tension);
  }
  return out;
}

export function createCatmullRomTube(controlPoints, radius = 0.04, opts = {}) {
  const closed = !!opts.closed;
  const capEnds = opts.capEnds !== undefined ? opts.capEnds : !closed;
  const radialSegs = Math.max(4, (opts.radialSegs || 10) | 0);
  const uvScale = opts.uvScale !== undefined ? opts.uvScale : 1.0;
  const radiusFn = typeof radius === "function" ? radius : () => radius;

  // Estimate curve length for automatic tubular segmentation if not provided
  let estLen = 0;
  for (let i = 0; i < controlPoints.length - 1; i++) {
    const a = controlPoints[i], b = controlPoints[i + 1];
    estLen += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  const baseR = Math.max(0.01, radiusFn(0.5));
  const autoSegs = Math.max(8, Math.min(256, Math.ceil(estLen / Math.max(0.06, baseR * 2.2))));
  const tubularSegs = Math.max(4, (opts.tubularSegs || autoSegs) | 0);

  const spine = sampleCatmullRomCurve(controlPoints, tubularSegs, { closed, tension: opts.tension });
  const nPts = spine.length;
  if (nPts < 2) return _finalizeMesh(opts.name || "tube_empty", [], [], opts);

  // Arc-length table & tangents
  const arcLen = new Float32Array(nPts);
  const tangents = new Array(nPts);
  for (let k = 0; k < nPts; k++) {
    if (k > 0) {
      arcLen[k] = arcLen[k - 1] + Math.hypot(
        spine[k][0] - spine[k - 1][0],
        spine[k][1] - spine[k - 1][1],
        spine[k][2] - spine[k - 1][2]
      );
    }
    let tx, ty, tz;
    if (closed) {
      const prev = spine[(k - 1 + (nPts - 1)) % (nPts - 1)];
      const next = spine[(k + 1) % (nPts - 1)];
      tx = next[0] - prev[0]; ty = next[1] - prev[1]; tz = next[2] - prev[2];
    } else if (k === 0) {
      tx = spine[1][0] - spine[0][0]; ty = spine[1][1] - spine[0][1]; tz = spine[1][2] - spine[0][2];
    } else if (k === nPts - 1) {
      tx = spine[nPts - 1][0] - spine[nPts - 2][0]; ty = spine[nPts - 1][1] - spine[nPts - 2][1]; tz = spine[nPts - 1][2] - spine[nPts - 2][2];
    } else {
      tx = spine[k + 1][0] - spine[k - 1][0]; ty = spine[k + 1][1] - spine[k - 1][1]; tz = spine[k + 1][2] - spine[k - 1][2];
    }
    tangents[k] = _norm3(tx, ty, tz);
  }

  // Parallel Transport Frame (Bishop frame) — rotation-minimizing along spline
  const normals = new Array(nPts);
  const binormals = new Array(nPts);
  const t0 = tangents[0];
  const ref = Math.abs(t0[1]) > 0.92 ? [1, 0, 0] : [0, 1, 0];
  let nVec = _norm3(..._cross3(ref[0], ref[1], ref[2], t0[0], t0[1], t0[2]));
  let bVec = _norm3(..._cross3(t0[0], t0[1], t0[2], nVec[0], nVec[1], nVec[2]));
  normals[0] = nVec;
  binormals[0] = bVec;

  for (let k = 1; k < nPts; k++) {
    const prevT = tangents[k - 1];
    const currT = tangents[k];
    const rotAxis = _cross3(prevT[0], prevT[1], prevT[2], currT[0], currT[1], currT[2]);
    const sinA = Math.hypot(rotAxis[0], rotAxis[1], rotAxis[2]);
    if (sinA > 1e-6) {
      const ax = rotAxis[0] / sinA, ay = rotAxis[1] / sinA, az = rotAxis[2] / sinA;
      const cosA = Math.max(-1, Math.min(1, _dot3(prevT[0], prevT[1], prevT[2], currT[0], currT[1], currT[2])));
      const ang = Math.acos(cosA);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const kDotN = _dot3(ax, ay, az, nVec[0], nVec[1], nVec[2]);
      const kCrN = _cross3(ax, ay, az, nVec[0], nVec[1], nVec[2]);
      nVec = _norm3(
        nVec[0] * ca + kCrN[0] * sa + ax * kDotN * (1 - ca),
        nVec[1] * ca + kCrN[1] * sa + ay * kDotN * (1 - ca),
        nVec[2] * ca + kCrN[2] * sa + az * kDotN * (1 - ca)
      );
    }
    // Re-orthogonalize against currT
    const dTN = _dot3(nVec[0], nVec[1], nVec[2], currT[0], currT[1], currT[2]);
    nVec = _norm3(nVec[0] - currT[0] * dTN, nVec[1] - currT[1] * dTN, nVec[2] - currT[2] * dTN);
    bVec = _norm3(..._cross3(currT[0], currT[1], currT[2], nVec[0], nVec[1], nVec[2]));
    normals[k] = nVec;
    binormals[k] = bVec;
  }

  // Twist closure correction for closed loops
  if (closed) {
    const nStart = normals[0], nEnd = normals[nPts - 1];
    const cosTwist = Math.max(-1, Math.min(1, _dot3(nStart[0], nStart[1], nStart[2], nEnd[0], nEnd[1], nEnd[2])));
    let twistAng = Math.acos(cosTwist);
    const twistCr = _cross3(nEnd[0], nEnd[1], nEnd[2], nStart[0], nStart[1], nStart[2]);
    if (_dot3(twistCr[0], twistCr[1], twistCr[2], tangents[0][0], tangents[0][1], tangents[0][2]) < 0) twistAng = -twistAng;
    for (let k = 1; k < nPts; k++) {
      const a = (k / (nPts - 1)) * twistAng;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nk = normals[k], bk = binormals[k];
      normals[k] = [nk[0] * ca + bk[0] * sa, nk[1] * ca + bk[1] * sa, nk[2] * ca + bk[2] * sa];
      binormals[k] = [bk[0] * ca - nk[0] * sa, bk[1] * ca - nk[1] * sa, bk[2] * ca - nk[2] * sa];
    }
  }

  const v = [], idx = [];
  const stride = radialSegs + 1;
  for (let k = 0; k < nPts; k++) {
    const t = k / (nPts - 1);
    const r = Math.max(0.001, radiusFn(t));
    const c = spine[k];
    const nk = normals[k], bk = binormals[k];
    const vCoord = arcLen[k] * uvScale;
    const circum = TAU * r * uvScale;
    for (let i = 0; i <= radialSegs; i++) {
      const uFrac = i / radialSegs;
      const ang = uFrac * TAU;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const nx = nk[0] * ca + bk[0] * sa;
      const ny = nk[1] * ca + bk[1] * sa;
      const nz = nk[2] * ca + bk[2] * sa;
      v.push(c[0] + nx * r, c[1] + ny * r, c[2] + nz * r, nx, ny, nz, uFrac * circum, vCoord);
    }
  }

  // Verify outward winding once using first quad
  const pA = [v[0], v[1], v[2]], pB = [v[8], v[9], v[10]], pC = [v[stride * 8], v[stride * 8 + 1], v[stride * 8 + 2]];
  const nA = [v[3], v[4], v[5]];
  const cr0 = _cross3(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2], pC[0] - pA[0], pC[1] - pA[1], pC[2] - pA[2]);
  const flip = _dot3(cr0[0], cr0[1], cr0[2], nA[0], nA[1], nA[2]) < 0;

  for (let k = 0; k < nPts - 1; k++) {
    for (let i = 0; i < radialSegs; i++) {
      const a = k * stride + i, bI = a + 1, c = a + stride, d = c + 1;
      if (!flip) idx.push(a, bI, c, bI, d, c);
      else idx.push(a, c, bI, bI, c, d);
    }
  }

  if (capEnds && !closed) {
    const emitCap = (kIdx, outSign) => {
      const c = spine[kIdx];
      const r = Math.max(0.001, radiusFn(kIdx / (nPts - 1)));
      const nk = normals[kIdx], bk = binormals[kIdx];
      const tn = [tangents[kIdx][0] * outSign, tangents[kIdx][1] * outSign, tangents[kIdx][2] * outSign];
      const ci = v.length / 8;
      v.push(c[0], c[1], c[2], tn[0], tn[1], tn[2], 0.5, 0.5);
      const ringBase = v.length / 8;
      for (let i = 0; i < radialSegs; i++) {
        const ang = (i / radialSegs) * TAU;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const px = c[0] + (nk[0] * ca + bk[0] * sa) * r;
        const py = c[1] + (nk[1] * ca + bk[1] * sa) * r;
        const pz = c[2] + (nk[2] * ca + bk[2] * sa) * r;
        v.push(px, py, pz, tn[0], tn[1], tn[2], 0.5 + ca * 0.5, 0.5 + sa * 0.5);
      }
      for (let i = 0; i < radialSegs; i++) {
        const ni = (i + 1) % radialSegs;
        const i1 = ringBase + i, i2 = ringBase + ni;
        const e1 = [v[i1 * 8] - c[0], v[i1 * 8 + 1] - c[1], v[i1 * 8 + 2] - c[2]];
        const e2 = [v[i2 * 8] - c[0], v[i2 * 8 + 1] - c[1], v[i2 * 8 + 2] - c[2]];
        const cr = _cross3(e1[0], e1[1], e1[2], e2[0], e2[1], e2[2]);
        if (_dot3(cr[0], cr[1], cr[2], tn[0], tn[1], tn[2]) >= 0) idx.push(ci, i1, i2);
        else idx.push(ci, i2, i1);
      }
    };
    emitCap(0, -1);
    emitCap(nPts - 1, 1);
  }

  return _finalizeMesh(opts.name || "catmull_tube", v, idx, opts);
}

// ==================== 5. 网格算子（变换 / 世界UV / 顶点色 / 焊接平滑法线 / 合并） ====================

function applyWorldUV(mesh, uvScale = 1.0, offset = [0, 0]) {
  const v = mesh.vertices;
  const ox = offset[0] || 0, oy = offset[1] || 0;
  for (let i = 0; i < v.length; i += 8) {
    const x = v[i], y = v[i + 1], z = v[i + 2];
    const ax = Math.abs(v[i + 3]), ay = Math.abs(v[i + 4]), az = Math.abs(v[i + 5]);
    if (ax >= ay && ax >= az) {
      v[i + 6] = z * uvScale + ox;
      v[i + 7] = y * uvScale + oy;
    } else if (ay >= ax && ay >= az) {
      v[i + 6] = x * uvScale + ox;
      v[i + 7] = z * uvScale + oy;
    } else {
      v[i + 6] = x * uvScale + ox;
      v[i + 7] = y * uvScale + oy;
    }
  }
  return mesh;
}
