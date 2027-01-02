export function perspectiveReverseZ(out, fovY, aspect, near, far) {
  const f = 1.0 / Math.tan(fovY * 0.5);
  const invRange = 1.0 / (far - near);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = near * invRange;
  out[11] = -1.0;
  out[14] = (near * far) * invRange;
  return out;
}

// 标准 WebGPU [0, 1] 正交投影（用于 CSM 阴影图）
export function orthoZO(out, left, right, bottom, top, near, far) {
  const lr = 1.0 / (left - right);
  const bt = 1.0 / (bottom - top);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = -2.0 * lr;
  out[5] = -2.0 * bt;
  out[10] = nf;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = near * nf;
  out[15] = 1.0;
  return out;
}

export function lookAt(out, eye, target, up) {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

export function multiplyMat4(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  for (let i = 0; i < 4; i++) {
    const o = i * 4;
    const b0 = b[o], b1 = b[o + 1], b2 = b[o + 2], b3 = b[o + 3];
    out[o]     = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    out[o + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    out[o + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    out[o + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }
  return out;
}

export function invertMat4(out, m) {
  const a00 = m[0],  a01 = m[1],  a02 = m[2],  a03 = m[3];
  const a10 = m[4],  a11 = m[5],  a12 = m[6],  a13 = m[7];
  const a20 = m[8],  a21 = m[9],  a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return out;
  det = 1.0 / det;

  out[0]  = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1]  = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2]  = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3]  = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4]  = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5]  = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6]  = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7]  = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8]  = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9]  = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

function setPlane(out, offset, a, b, c, d) {
  const invLen = 1.0 / (Math.hypot(a, b, c) || 1);
  out[offset]     = a * invLen;
  out[offset + 1] = b * invLen;
  out[offset + 2] = c * invLen;
  out[offset + 3] = d * invLen;
}

// 适配 WebGPU Reverse-Z (NDC z in [0, 1], 1=近裁剪面, 0=远裁剪面)
export function extractFrustumPlanesReverseZ(out24, m) {
  setPlane(out24, 0,  m[3] + m[0], m[7] + m[4], m[11] + m[8],  m[15] + m[12]); // Left
  setPlane(out24, 4,  m[3] - m[0], m[7] - m[4], m[11] - m[8],  m[15] - m[12]); // Right
  setPlane(out24, 8,  m[3] + m[1], m[7] + m[5], m[11] + m[9],  m[15] + m[13]); // Bottom
  setPlane(out24, 12, m[3] - m[1], m[7] - m[5], m[11] - m[9],  m[15] - m[13]); // Top
  setPlane(out24, 16, m[2],        m[6],        m[10],         m[14]);         // Far
  setPlane(out24, 20, m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]); // Near
  return out24;
}

// 适配标准 WebGPU [0, 1] 投影（正交 CSM 阴影视锥剔除专用：z=0 近面, z=1 远面）
export function extractFrustumPlanesZO(out24, m) {
  setPlane(out24, 0,  m[3] + m[0], m[7] + m[4], m[11] + m[8],  m[15] + m[12]); // Left
  setPlane(out24, 4,  m[3] - m[0], m[7] - m[4], m[11] - m[8],  m[15] - m[12]); // Right
  setPlane(out24, 8,  m[3] + m[1], m[7] + m[5], m[11] + m[9],  m[15] + m[13]); // Bottom
  setPlane(out24, 12, m[3] - m[1], m[7] - m[5], m[11] - m[9],  m[15] - m[13]); // Top
  setPlane(out24, 16, m[2],        m[6],        m[10],         m[14]);         // Near
  setPlane(out24, 20, m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]); // Far
  return out24;
}

// 零 GC 计算带纹素对齐防抖的 CSM 级联光照矩阵
const _tmpEye = new Float32Array(3);
const _tmpCenter = new Float32Array(3);
const _tmpUp = new Float32Array(3);
const _tmpLightView = new Float32Array(16);
const _tmpLightProj = new Float32Array(16);
const _tmpCorner = new Float32Array(3);

export function buildCSMCascadeMatrix(
  outMat16,
  camInvView,
  fovY,
  aspect,
  nearDist,
  farDist,
  sunDir,
  shadowMapSize,
  outMeta = null
) {
  const tanHalfFov = Math.tan(fovY * 0.5);
  const nh = nearDist * tanHalfFov;
  const nw = nh * aspect;
  const fh = farDist * tanHalfFov;
  const fw = fh * aspect;

  // 在视图空间下构建子视锥中心与最小包围球半径（球体法彻底消除相机旋转引起的阴影边缘游泳）
  const midZ = -0.5 * (nearDist + farDist);
  const dx = fw;
  const dy = fh;
  const dz = farDist + midZ;
  let radius = Math.hypot(dx, dy, dz);
  radius = Math.ceil(radius * 4.0) / 4.0;

  // 将子视锥中心从视图空间变换到世界空间
  const cx = camInvView[8] * midZ + camInvView[12];
  const cy = camInvView[9] * midZ + camInvView[13];
  const cz = camInvView[10] * midZ + camInvView[14];

  const lx = sunDir[0], ly = sunDir[1], lz = sunDir[2];
  const lLen = Math.hypot(lx, ly, lz) || 1;
  const sdx = lx / lLen, sdy = ly / lLen, sdz = lz / lLen;

  if (Math.abs(sdy) > 0.98) {
    _tmpUp[0] = 0; _tmpUp[1] = 0; _tmpUp[2] = 1;
  } else {
    _tmpUp[0] = 0; _tmpUp[1] = 1; _tmpUp[2] = 0;
  }

  const backDist = radius + 160.0;
  _tmpCenter[0] = cx; _tmpCenter[1] = cy; _tmpCenter[2] = cz;
  _tmpEye[0] = cx + sdx * backDist;
  _tmpEye[1] = cy + sdy * backDist;
  _tmpEye[2] = cz + sdz * backDist;

  lookAt(_tmpLightView, _tmpEye, _tmpCenter, _tmpUp);

  // 纹素对齐（Texel Snapping）：锁死世界原点在阴影空间中的像素偏移
  const worldUnitsPerTexel = (radius * 2.0) / shadowMapSize;
  const ox = _tmpLightView[12];
  const oy = _tmpLightView[13];
  _tmpLightView[12] = Math.floor(ox / worldUnitsPerTexel) * worldUnitsPerTexel;
  _tmpLightView[13] = Math.floor(oy / worldUnitsPerTexel) * worldUnitsPerTexel;

  orthoZO(_tmpLightProj, -radius, radius, -radius, radius, 1.0, backDist + radius + 120.0);
  multiplyMat4(outMat16, _tmpLightProj, _tmpLightView);
  if (outMeta) {
    outMeta[0] = radius;
    outMeta[1] = worldUnitsPerTexel;
    outMeta[2] = cx;
    outMeta[3] = cy;
    outMeta[4] = cz;
  }
  return outMat16;
}

export function buildFixedWorldShadowMatrix(outMat16, centerXYZ, radius, sunDir, shadowMapSize, outMeta = null) {
  const cx = centerXYZ[0], cy = centerXYZ[1], cz = centerXYZ[2];
  const r = Math.max(4.0, Math.ceil(radius * 4.0) / 4.0);
  const lx = sunDir[0], ly = sunDir[1], lz = sunDir[2];
  const lLen = Math.hypot(lx, ly, lz) || 1;
  const sdx = lx / lLen, sdy = ly / lLen, sdz = lz / lLen;
  if (Math.abs(sdy) > 0.98) { _tmpUp[0] = 0; _tmpUp[1] = 0; _tmpUp[2] = 1; }
  else { _tmpUp[0] = 0; _tmpUp[1] = 1; _tmpUp[2] = 0; }
  const backDist = r + 140.0;
  _tmpCenter[0] = cx; _tmpCenter[1] = cy; _tmpCenter[2] = cz;
  _tmpEye[0] = cx + sdx * backDist;
  _tmpEye[1] = cy + sdy * backDist;
  _tmpEye[2] = cz + sdz * backDist;
  lookAt(_tmpLightView, _tmpEye, _tmpCenter, _tmpUp);
  const worldUnitsPerTexel = (r * 2.0) / shadowMapSize;
  _tmpLightView[12] = Math.floor(_tmpLightView[12] / worldUnitsPerTexel) * worldUnitsPerTexel;
  _tmpLightView[13] = Math.floor(_tmpLightView[13] / worldUnitsPerTexel) * worldUnitsPerTexel;
  orthoZO(_tmpLightProj, -r, r, -r, r, 1.0, backDist + r + 100.0);
  multiplyMat4(outMat16, _tmpLightProj, _tmpLightView);
  if (outMeta) {
    outMeta[0] = r; outMeta[1] = worldUnitsPerTexel;
    outMeta[2] = cx; outMeta[3] = cy; outMeta[4] = cz;
  }
  return outMat16;
}
