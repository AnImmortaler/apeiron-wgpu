// Step 4B-2 通用第一人称控制器（Pointer Lock、平滑加减速、跳跃下蹲、墙面滑动碰撞与脚步触发）

export class FPSController {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.deckY = options.groundY ?? options.deckY ?? 0.0;
    this.bounds = options.bounds !== undefined ? options.bounds : null;
    this.colliders = options.colliders ?? [];
    this.surfaceZones = options.surfaceZones ?? [];
    this.defaultSurface = options.defaultSurface ?? "default";
    this.onFootstep = options.onFootstep ?? null;
    this.onLockChange = options.onLockChange ?? null;

    this.pos = new Float32Array(options.startPos ?? [0.0, this.deckY, 0.0]);
    this.vel = new Float32Array([0, 0, 0]);
    this.yaw = options.startYaw ?? 0.0;
    this.pitch = options.startPitch ?? 0.0;

    this.radius = 0.42;
    this.standEyeHeight = 1.68;
    this.crouchEyeHeight = 1.08;
    this.currentEyeHeight = this.standEyeHeight;
    this.grounded = true;
    this.active = false;
    this.pointerLocked = false;

    this.walkSpeed = 4.6;
    this.sprintSpeed = 7.4;
    this.crouchSpeed = 2.4;
    this.gravity = 21.0;
    this.jumpSpeed = 6.8;

    this._bobPhase = 0;
    this._bobAmp = 0;
    this._stepAccum = 0;
    this._landingDip = 0;
    this._keys = new Set();
    this._dragging = false;
    this._lx = 0;
    this._ly = 0;
    this.sensitivity = 0.0022;
    this.adsSensScale = 1.0;
    this.isSprinting = false;
    this.isCrouching = false;
    this.isMoving = false;
    this.landingDip = 0;
    this.touchMoveF = 0;
    this.touchMoveR = 0;
    this.touchSprint = false;
    this.touchCrouch = false;

    this._bindEvents();
  }

  _bindEvents() {
    this._onKeyDown = (e) => {
      this._keys.add(e.code);
      if (this.active && e.code === "Space" && this.grounded) {
        this.vel[1] = this.jumpSpeed;
        this.grounded = false;
      }
    };
    this._onKeyUp = (e) => this._keys.delete(e.code);

    this._onPointerLockChange = () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      if (this.onLockChange) this.onLockChange(this.pointerLocked);
    };

    this._onMouseDown = (e) => {
      if (!this.active || e.button !== 0) return;
      if (!this.pointerLocked && this.canvas.requestPointerLock) {
        try {
          const res = this.canvas.requestPointerLock();
          if (res && typeof res.catch === "function") res.catch(() => {});
        } catch (_) {}
      }
      this._dragging = true;
      this._lx = e.clientX;
      this._ly = e.clientY;
    };

    this._onMouseUp = () => { this._dragging = false; };

    this._onMouseMove = (e) => {
      if (!this.active) return;
      let dx = 0, dy = 0;
      if (this.pointerLocked) {
        dx = e.movementX || 0;
        dy = e.movementY || 0;
      } else if (this._dragging) {
        dx = (e.clientX - this._lx) * 1.4;
        dy = (e.clientY - this._ly) * 1.4;
        this._lx = e.clientX;
        this._ly = e.clientY;
      } else {
        return;
      }
      // 限制极端鼠标脉冲防止瞬移甩头
      dx = Math.max(-120, Math.min(120, dx));
      dy = Math.max(-120, Math.min(120, dy));
      const effS = this.sensitivity * this.adsSensScale;
      this.yaw -= dx * effS;
      this.pitch = Math.max(-1.42, Math.min(1.42, this.pitch - dy * effS));
    };

    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
    document.addEventListener("pointerlockchange", this._onPointerLockChange);
    this.canvas.addEventListener("mousedown", this._onMouseDown);
    window.addEventListener("mouseup", this._onMouseUp);
    window.addEventListener("mousemove", this._onMouseMove);
  }

  setActive(flag) {
    this.active = flag;
    if (!flag && this.pointerLocked && document.exitPointerLock) {
      document.exitPointerLock();
    }
    this._dragging = false;
  }

  jump() {
    if (this.active && this.grounded) {
      this.vel[1] = this.jumpSpeed;
      this.grounded = false;
    }
  }

  addLookDelta(dx, dy) {
    if (!this.active) return;
    const cdx = Math.max(-120, Math.min(120, dx));
    const cdy = Math.max(-120, Math.min(120, dy));
    const effS = this.sensitivity * this.adsSensScale;
    this.yaw -= cdx * effS;
    this.pitch = Math.max(-1.42, Math.min(1.42, this.pitch - cdy * effS));
  }

  teleport(x, z, yaw = this.yaw, pitch = this.pitch) {
    this.pos[0] = x;
    this.pos[1] = this.deckY;
    this.pos[2] = z;
    this.vel[0] = 0; this.vel[1] = 0; this.vel[2] = 0;
    this.yaw = yaw;
    this.pitch = pitch;
    this.grounded = true;
  }

  _getSurfaceType(x, z) {
    for (let i = 0; i < this.surfaceZones.length; i++) {
      const zne = this.surfaceZones[i];
      if (x >= zne.minX && x <= zne.maxX && z >= zne.minZ && z <= zne.maxZ) {
        return zne.type;
      }
    }
    return this.defaultSurface;
  }

  // 圆-矩形（支持旋转 OBB 近似或轴对齐 AABB）滑动碰撞分离
  _resolveCollisions() {
    const r = this.radius;
    const footY = this.pos[1];
    const headY = footY + this.currentEyeHeight + 0.15;

    for (let iter = 0; iter < 2; iter++) {
      for (let i = 0; i < this.colliders.length; i++) {
        const c = this.colliders[i];
        if (headY < c.minY || footY > c.maxY - 0.05) continue;

        let px = this.pos[0] - c.cx;
        let pz = this.pos[2] - c.cz;
        const cosR = c.cosR, sinR = c.sinR;
        // 旋转到碰撞体局部坐标（支持斜放集装箱精准贴边滑行！）
        const lx =  px * cosR - pz * sinR;
        const lz =  px * sinR + pz * cosR;

        const clx = Math.max(-c.hx, Math.min(c.hx, lx));
        const clz = Math.max(-c.hz, Math.min(c.hz, lz));
        const dx = lx - clx;
        const dz = lz - clz;
        const dist2 = dx * dx + dz * dz;

        if (dist2 < r * r) {
          let pushX = 0, pushZ = 0;
          if (dist2 > 1e-8) {
            const dist = Math.sqrt(dist2);
            const pen = r - dist;
            pushX = (dx / dist) * pen;
            pushZ = (dz / dist) * pen;
          } else {
            // 中心在盒内时沿最近面推出
            const penX = c.hx - Math.abs(lx);
            const penZ = c.hz - Math.abs(lz);
            if (penX < penZ) pushX = (lx >= 0 ? 1 : -1) * (penX + r);
            else pushZ = (lz >= 0 ? 1 : -1) * (penZ + r);
          }
          // 转回世界坐标推离
          this.pos[0] +=  pushX * cosR + pushZ * sinR;
          this.pos[2] += -pushX * sinR + pushZ * cosR;
        }
      }

      // 可选场景边界围界
      if (this.bounds) {
        this.pos[0] = Math.max(this.bounds.minX + r, Math.min(this.bounds.maxX - r, this.pos[0]));
        this.pos[2] = Math.max(this.bounds.minZ + r, Math.min(this.bounds.maxZ - r, this.pos[2]));
      }
    }
  }

  update(dt, outEye, outTarget, time) {
    const crouching = this._keys.has("KeyC") || this._keys.has("ControlLeft") || this.touchCrouch;
    const sprinting = !crouching && (this._keys.has("ShiftLeft") || this._keys.has("ShiftRight") || this.touchSprint);
    const targetEyeH = crouching ? this.crouchEyeHeight : this.standEyeHeight;
    this.currentEyeHeight += (targetEyeH - this.currentEyeHeight) * Math.min(1, dt * 11.0);

    // 合并键鼠与虚拟摇杆水平移动意图（支持模拟速度）
    let moveF = this.touchMoveF;
    let moveR = this.touchMoveR;
    if (this._keys.has("KeyW") || this._keys.has("ArrowUp")) moveF += 1;
    if (this._keys.has("KeyS") || this._keys.has("ArrowDown")) moveF -= 1;
    if (this._keys.has("KeyD") || this._keys.has("ArrowRight")) moveR += 1;
    if (this._keys.has("KeyA") || this._keys.has("ArrowLeft")) moveR -= 1;

    const inputLen = Math.hypot(moveF, moveR);
    let wishX = 0, wishZ = 0;
    if (inputLen > 0.01) {
      const mag = Math.min(1.0, inputLen);
      moveF = (moveF / inputLen) * mag;
      moveR = (moveR / inputLen) * mag;
      const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
      const rx =  Math.cos(this.yaw), rz = -Math.sin(this.yaw);
      const maxSpd = crouching ? this.crouchSpeed : (sprinting ? this.sprintSpeed : this.walkSpeed);
      wishX = (fx * moveF + rx * moveR) * maxSpd;
      wishZ = (fz * moveF + rz * moveR) * maxSpd;
    }

    const accel = this.grounded ? 14.0 : 3.5;
    const blend = Math.min(1.0, dt * accel);
    this.vel[0] += (wishX - this.vel[0]) * blend;
    this.vel[2] += (wishZ - this.vel[2]) * blend;

    // 重力与落地回弹
    if (!this.grounded) {
      this.vel[1] -= this.gravity * dt;
    }
    this.pos[0] += this.vel[0] * dt;
    this.pos[1] += this.vel[1] * dt;
    this.pos[2] += this.vel[2] * dt;

    if (this.pos[1] <= this.deckY) {
      if (!this.grounded && this.vel[1] < -2.5) {
        this._landingDip = Math.min(0.18, -this.vel[1] * 0.018);
        if (this.onFootstep) this.onFootstep(this._getSurfaceType(this.pos[0], this.pos[2]), 1.35);
      }
      this.pos[1] = this.deckY;
      this.vel[1] = 0;
      this.grounded = true;
    }

    this._resolveCollisions();

    // 行走头部自然起伏 + 同步脚步音效触发
    const horizSpd = Math.hypot(this.vel[0], this.vel[2]);
    const isMoving = this.grounded && horizSpd > 0.35;
    this.isMoving = isMoving;
    this.isCrouching = crouching;
    this.isSprinting = sprinting && isMoving && moveF > 0.2;
    this.landingDip = this._landingDip;
    const targetAmp = isMoving ? Math.min(1.0, horizSpd / this.walkSpeed) * (sprinting ? 0.058 : 0.036) : 0.0;
    this._bobAmp += (targetAmp - this._bobAmp) * Math.min(1.0, dt * 10.0);

    if (isMoving) {
      const freq = sprinting ? 11.5 : 8.4;
      const prevSin = Math.sin(this._bobPhase);
      this._bobPhase += dt * freq;
      const curSin = Math.sin(this._bobPhase);
      // 每次波谷触发一只脚落地声
      if (prevSin > -0.85 && curSin <= -0.85 && this._stepAccum > 0.22) {
        this._stepAccum = 0;
        if (this.onFootstep) {
          this.onFootstep(this._getSurfaceType(this.pos[0], this.pos[2]), sprinting ? 1.05 : 0.72);
        }
      }
    }
    this._stepAccum += dt;
    this._landingDip *= Math.exp(-dt * 12.0);

    // 极轻微的站立呼吸感，保持第一人称沉浸
    const idleBreath = Math.sin(time * 1.45) * 0.008;
    const bobY = Math.sin(this._bobPhase) * this._bobAmp - this._landingDip + idleBreath;
    const bobX = Math.cos(this._bobPhase * 0.5) * this._bobAmp * 0.45;

    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    outEye[0] = this.pos[0] + rx * bobX;
    outEye[1] = this.pos[1] + this.currentEyeHeight + bobY;
    outEye[2] = this.pos[2] + rz * bobX;

    const fx = -Math.sin(this.yaw) * Math.cos(this.pitch);
    const fy = Math.sin(this.pitch);
    const fz = -Math.cos(this.yaw) * Math.cos(this.pitch);
    outTarget[0] = outEye[0] + fx;
    outTarget[1] = outEye[1] + fy;
    outTarget[2] = outEye[2] + fz;
  }
}
