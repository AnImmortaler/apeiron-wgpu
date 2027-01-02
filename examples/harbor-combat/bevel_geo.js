// Step 4A 通用倒角与工业几何体生成器（彻底告别直角生硬积木块）
// 输出标准 8-float 顶点格式 [px, py, pz, nx, ny, nz, u, v]，可直接注册进 UberGeometryRegistry

function computeRadius(verts) {
  let maxR2 = 0;
  for (let i = 0; i < verts.length; i += 8) {
    const r2 = verts[i] * verts[i] + verts[i + 1] * verts[i + 1] + verts[i + 2] * verts[i + 2];
    if (r2 > maxR2) maxR2 = r2;
  }
  return Math.sqrt(maxR2);
}

export function appendBeveledBox(verts, indices, cx, cy, cz, sx, sy, sz, bevel = 0.04) {
  const b = Math.min(bevel, sx * 0.25, sy * 0.25, sz * 0.25);
  const ix = sx * 0.5 - b;
  const iy = sy * 0.5 - b;
  const iz = sz * 0.5 - b;

  const coords = (half, inner) => [-half, -inner, inner, half];
  const xs = coords(sx * 0.5, ix);
  const ys = coords(sy * 0.5, iy);
  const zs = coords(sz * 0.5, iz);

  const projectCorner = (px, py, pz) => {
    const clx = Math.max(-ix, Math.min(ix, px));
    const cly = Math.max(-iy, Math.min(iy, py));
    const clz = Math.max(-iz, Math.min(iz, pz));
    let dx = px - clx, dy = py - cly, dz = pz - clz;
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-6 && b > 1e-6) {
      dx /= len; dy /= len; dz /= len;
      return [clx + dx * b, cly + dy * b, clz + dz * b, dx, dy, dz];
    }
    return [px, py, pz, 0, 0, 0];
  };

  const emitFace = (axis, sign) => {
    const base = verts.length / 8;
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4; i++) {
        let px, py, pz, fnx = 0, fny = 0, fnz = 0, u = 0, v = 0;
        if (axis === 2) {
          px = sign > 0 ? xs[i] : xs[3 - i];
          py = ys[j];
          pz = sign > 0 ? zs[3] : zs[0];
          fnz = sign;
          u = (px + sx * 0.5) / Math.max(sx, 0.01);
          v = (py + sy * 0.5) / Math.max(sy, 0.01);
        } else if (axis === 0) {
          px = sign > 0 ? xs[3] : xs[0];
          py = ys[j];
          pz = sign > 0 ? zs[3 - i] : zs[i];
          fnx = sign;
          u = (pz + sz * 0.5) / Math.max(sz, 0.01);
          v = (py + sy * 0.5) / Math.max(sy, 0.01);
        } else {
          px = xs[i];
          py = sign > 0 ? ys[3] : ys[0];
          pz = sign > 0 ? zs[3 - j] : zs[j];
          fny = sign;
          u = (px + sx * 0.5) / Math.max(sx, 0.01);
          v = (pz + sz * 0.5) / Math.max(sz, 0.01);
        }

        const isEdge = i === 0 || i === 3 || j === 0 || j === 3;
        let rx = px, ry = py, rz = pz, nx = fnx, ny = fny, nz = fnz;
        if (isEdge && b > 1e-6) {
          const [qx, qy, qz, bx, by, bz] = projectCorner(px, py, pz);
          rx = qx; ry = qy; rz = qz;
          nx = bx * 0.72 + fnx * 0.28;
          ny = by * 0.72 + fny * 0.28;
          nz = bz * 0.72 + fnz * 0.28;
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
        }
        verts.push(cx + rx, cy + ry, cz + rz, nx, ny, nz, u, v);
      }
    }
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 3; i++) {
        const a = base + j * 4 + i;
        const bIdx = a + 1;
        const c = a + 4;
        const d = c + 1;
        indices.push(a, bIdx, d, a, d, c);
      }
    }
  };

  emitFace(2,  1);
  emitFace(2, -1);
  emitFace(0,  1);
  emitFace(0, -1);
  emitFace(1,  1);
  emitFace(1, -1);
}

export function appendChamferCylinder(verts, indices, cx, cy, cz, rBot, rTop, h, segs = 16, chamfer = 0.025) {
  const ch = Math.min(chamfer, h * 0.2, Math.min(rBot, rTop) * 0.35);
  const y0 = -h * 0.5;
  const y1 =  h * 0.5;
  const rings = [
    [y0, Math.max(0.005, rBot - ch)],
    [y0 + ch, rBot],
    [y1 - ch, rTop],
    [y1, Math.max(0.005, rTop - ch)],
  ];

  const base = verts.length / 8;
  const stride = segs + 1;
  for (let r = 0; r < rings.length; r++) {
    const [ry, rad] = rings[r];
    const vCoord = (ry - y0) / Math.max(h, 0.01);
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      let ny = 0;
      if (r === 0) ny = -0.7;
      else if (r === rings.length - 1) ny = 0.7;
      const nx = ca, nz = sa;
      const nl = Math.hypot(nx, ny, nz) || 1;
      verts.push(cx + ca * rad, cy + ry, cz + sa * rad, nx / nl, ny / nl, nz / nl, u, vCoord);
    }
  }
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < segs; i++) {
      const a = base + r * stride + i;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const topC = verts.length / 8;
  const topR = rings[rings.length - 1][1];
  verts.push(cx, cy + y1, cz, 0, 1, 0, 0.5, 0.5);
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    verts.push(cx + Math.cos(a) * topR, cy + y1, cz + Math.sin(a) * topR, 0, 1, 0, 0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
  }
  for (let i = 0; i < segs; i++) {
    indices.push(topC, topC + 2 + i, topC + 1 + i);
  }

  const botC = verts.length / 8;
  const botR = rings[0][1];
  verts.push(cx, cy + y0, cz, 0, -1, 0, 0.5, 0.5);
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    verts.push(cx + Math.cos(a) * botR, cy + y0, cz + Math.sin(a) * botR, 0, -1, 0, 0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
  }
  for (let i = 0; i < segs; i++) {
    indices.push(botC, botC + 1 + i, botC + 2 + i);
  }
}

export function buildBeveledBlockMesh(name = "beveled_block") {
  const v = [], idx = [];
  appendBeveledBox(v, idx, 0, 0, 0, 1.0, 1.0, 1.0, 0.045);
  return { name, vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildShippingContainerMesh() {
  const v = [], idx = [];
  appendBeveledBox(v, idx, 0, 1.30, 0, 5.84, 2.46, 2.34, 0.03);
  for (const sx of [-2.94, 2.94]) {
    for (const sz of [-1.18, 1.18]) {
      appendBeveledBox(v, idx, sx, 1.30, sz, 0.16, 2.60, 0.16, 0.025);
    }
  }
  for (const sy of [0.09, 2.51]) {
    for (const sz of [-1.17, 1.17]) {
      appendBeveledBox(v, idx, 0, sy, sz, 6.02, 0.18, 0.16, 0.02);
    }
    for (const sx of [-2.94, 2.94]) {
      appendBeveledBox(v, idx, sx, sy, 0, 0.16, 0.18, 2.46, 0.02);
    }
  }
  for (const rz of [-0.62, -0.22, 0.22, 0.62]) {
    appendChamferCylinder(v, idx, 2.96, 1.30, rz, 0.024, 0.024, 2.25, 8, 0.008);
  }
  return { name: "shipping_container", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildJerseyBarrierMesh() {
  const v = [], idx = [];
  appendBeveledBox(v, idx, 0, 0.14, 0, 2.60, 0.28, 0.62, 0.035);
  appendBeveledBox(v, idx, 0, 0.42, 0, 2.58, 0.34, 0.42, 0.045);
  appendBeveledBox(v, idx, 0, 0.76, 0, 2.56, 0.42, 0.22, 0.035);
  return { name: "jersey_barrier", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildMooringBollardMesh() {
  const v = [], idx = [];
  appendBeveledBox(v, idx, 0, 0.06, 0, 0.78, 0.12, 0.78, 0.025);
  appendChamferCylinder(v, idx, 0, 0.36, 0, 0.22, 0.19, 0.56, 14, 0.03);
  appendChamferCylinder(v, idx, 0, 0.66, 0, 0.27, 0.25, 0.14, 14, 0.03);
  appendBeveledBox(v, idx, 0, 0.52, 0, 0.58, 0.09, 0.11, 0.02);
  return { name: "mooring_bollard", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildIndustrialBarrelMesh() {
  const v = [], idx = [];
  appendChamferCylinder(v, idx, 0, 0.46, 0, 0.29, 0.29, 0.90, 16, 0.022);
  for (const ry of [0.28, 0.64, 0.89]) {
    appendChamferCylinder(v, idx, 0, ry, 0, 0.308, 0.308, 0.035, 16, 0.008);
  }
  return { name: "industrial_barrel", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildSteelGantryMesh() {
  const v = [], idx = [];
  const span = 6.2, h = 5.4;
  for (const sx of [-span * 0.5, span * 0.5]) {
    appendBeveledBox(v, idx, sx, 0.10, 0, 0.72, 0.20, 0.72, 0.025);
    appendBeveledBox(v, idx, sx, h * 0.5, -0.18, 0.36, h, 0.07, 0.012);
    appendBeveledBox(v, idx, sx, h * 0.5,  0.18, 0.36, h, 0.07, 0.012);
    appendBeveledBox(v, idx, sx, h * 0.5,  0.00, 0.09, h, 0.32, 0.010);
  }
  appendBeveledBox(v, idx, 0, h + 0.14, 0, span + 0.9, 0.26, 0.42, 0.02);
  appendBeveledBox(v, idx, 0, h - 0.55, 0, span - 0.2, 0.14, 0.28, 0.015);
  for (let i = -2; i <= 2; i++) {
    appendBeveledBox(v, idx, i * 1.15, h - 0.20, 0, 0.10, 0.60, 0.22, 0.01);
  }
  return { name: "steel_gantry", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildLightMastMesh() {
  const v = [], idx = [];
  appendBeveledBox(v, idx, 0, 0.22, 0, 0.72, 0.44, 0.72, 0.03);
  appendChamferCylinder(v, idx, 0, 4.6, 0, 0.16, 0.095, 8.6, 12, 0.02);
  appendBeveledBox(v, idx, 0, 8.85, 0.12, 1.55, 0.11, 0.14, 0.015);
  appendBeveledBox(v, idx, -0.52, 8.92, 0.28, 0.42, 0.26, 0.28, 0.02);
  appendBeveledBox(v, idx,  0.52, 8.92, 0.28, 0.42, 0.26, 0.28, 0.02);
  return { name: "light_mast", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildPalletStackMesh() {
  const v = [], idx = [];
  for (let layer = 0; layer < 3; layer++) {
    const yBase = layer * 0.18;
    for (const sz of [-0.46, 0, 0.46]) {
      appendBeveledBox(v, idx, 0, yBase + 0.055, sz, 1.24, 0.11, 0.13, 0.012);
    }
    for (const sx of [-0.46, -0.155, 0.155, 0.46]) {
      appendBeveledBox(v, idx, sx, yBase + 0.135, 0, 0.24, 0.045, 1.12, 0.008);
    }
  }
  return { name: "pallet_stack", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}

export function buildLampEmitterMesh() {
  const v = [], idx = [];
  appendBeveledBox(v, idx, 0, 0, 0, 0.36, 0.20, 0.06, 0.01);
  return { name: "lamp_emitter", vertices: new Float32Array(v), indices: new Uint32Array(idx), radius: computeRadius(v) };
}
