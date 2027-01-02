// APEIRON-WGPU v0.0.1 零依赖移动端双指触控模块（左虚拟摇杆 + 右划视角 + 可选开火/换弹 + 跳跃/下蹲/奔跑）

export class TouchControls {
  constructor(options = {}) {
    this.onMove = options.onMove || (() => {});
    this.onLook = options.onLook || (() => {});
    this.onJump = options.onJump || (() => {});
    this.onSprintChange = options.onSprintChange || (() => {});
    this.onCrouchChange = options.onCrouchChange || (() => {});
    this.onFireChange = options.onFireChange || null;
    this.onReload = options.onReload || null;
    this.onFirstTouch = options.onFirstTouch || null;
    this.showCombat = !!options.showCombat;

    this.enabled = false;
    this._firstTouched = false;
    this._joyId = null;
    this._lookId = null;
    this._fireId = null;
    this._joyCenter = { x: 0, y: 0 };
    this._joyMaxR = 46;
    this._lookLast = { x: 0, y: 0 };
    this._sprintOn = false;
    this._crouchOn = false;

    this._buildDOM();
    this._bindEvents();
  }

  _buildDOM() {
    if (!document.getElementById("apeiron-touch-style")) {
      const style = document.createElement("style");
      style.id = "apeiron-touch-style";
      style.textContent = `
        .apeiron-touch-ui {
          position: fixed; inset: 0; pointer-events: none; z-index: 25;
          display: none; user-select: none; -webkit-user-select: none; touch-action: none;
        }
        .apeiron-touch-ui.on { display: block; }
        .apeiron-look-pad {
          position: fixed; top: 0; right: 0; width: 56%; height: 100%;
          pointer-events: auto; touch-action: none;
        }
        .apeiron-joy-zone {
          position: fixed;
          left: max(18px, env(safe-area-inset-left, 18px));
          bottom: max(22px, env(safe-area-inset-bottom, 22px));
          width: 132px; height: 132px;
          border-radius: 50%;
          background: rgba(12, 18, 28, 0.42);
          border: 2px solid rgba(255, 179, 71, 0.48);
          pointer-events: auto; touch-action: none;
          display: grid; place-items: center;
          box-shadow: 0 8px 24px rgba(0,0,0,.35);
        }
        .apeiron-joy-knob {
          width: 52px; height: 52px; border-radius: 50%;
          background: radial-gradient(circle at 35% 35%, rgba(255, 200, 110, 0.92), rgba(199, 125, 25, 0.78));
          border: 1.5px solid rgba(255, 232, 190, 0.85);
          transform: translate(0px, 0px);
          pointer-events: none;
        }
        .apeiron-touch-btns {
          position: fixed;
          right: max(18px, env(safe-area-inset-right, 18px));
          bottom: max(24px, env(safe-area-inset-bottom, 24px));
          display: grid; grid-template-columns: 1fr 1fr; gap: 10px;
          pointer-events: auto; z-index: 27;
        }
        .apeiron-tbtn {
          width: 58px; height: 58px; border-radius: 50%;
          background: rgba(12, 18, 28, 0.62);
          border: 1.5px solid rgba(158, 203, 255, 0.55);
          color: #e6edf3; font: 700 12px/1 system-ui, sans-serif;
          display: grid; place-items: center;
          touch-action: manipulation;
        }
        .apeiron-tbtn.fire {
          grid-column: span 2; width: 126px; height: 56px; border-radius: 999px;
          background: rgba(210, 62, 32, 0.78);
          border-color: #ff9c78; color: #fff; font-size: 14px;
        }
        .apeiron-tbtn.fire.on {
          background: rgba(255, 88, 42, 0.95); transform: scale(0.96);
        }
        .apeiron-tbtn.jump {
          grid-column: span 2; width: 126px; height: 44px; border-radius: 999px;
          border-color: rgba(255, 179, 71, 0.72); color: #ffb347;
        }
        .apeiron-tbtn.on {
          background: rgba(199, 125, 25, 0.85); border-color: #ffd38a; color: #0b0d0f;
        }
      `;
      document.head.appendChild(style);
    }

    const root = document.createElement("div");
    root.className = "apeiron-touch-ui";
    root.innerHTML = `
      <div class="apeiron-look-pad"></div>
      <div class="apeiron-joy-zone"><div class="apeiron-joy-knob"></div></div>
      <div class="apeiron-touch-btns">
        <button type="button" class="apeiron-tbtn fire" data-act="fire" style="display:none;">按住开火</button>
        <button type="button" class="apeiron-tbtn" data-act="reload" style="display:none;">换弹</button>
        <button type="button" class="apeiron-tbtn" data-act="sprint">奔跑</button>
        <button type="button" class="apeiron-tbtn" data-act="crouch">下蹲</button>
        <button type="button" class="apeiron-tbtn jump" data-act="jump">跳跃</button>
      </div>
    `;
    document.body.appendChild(root);

    this.root = root;
    this.lookPad = root.querySelector(".apeiron-look-pad");
    this.joyZone = root.querySelector(".apeiron-joy-zone");
    this.joyKnob = root.querySelector(".apeiron-joy-knob");
    this.btnFire = root.querySelector('[data-act="fire"]');
    this.btnReload = root.querySelector('[data-act="reload"]');
    this.btnSprint = root.querySelector('[data-act="sprint"]');
    this.btnCrouch = root.querySelector('[data-act="crouch"]');
    this.btnJump = root.querySelector('[data-act="jump"]');
    this.setCombatVisible(this.showCombat);
  }

  setCombatVisible(flag) {
    this.showCombat = !!flag;
    this.btnFire.style.display = this.showCombat ? "grid" : "none";
    this.btnReload.style.display = this.showCombat ? "grid" : "none";
    if (!this.showCombat && this.onFireChange) {
      this._fireId = null;
      this.btnFire.classList.remove("on");
      this.onFireChange(false);
    }
  }

  _notifyFirstTouch() {
    if (!this._firstTouched) {
      this._firstTouched = true;
      if (this.onFirstTouch) this.onFirstTouch();
    }
  }

  _updateJoy(clientX, clientY) {
    let dx = clientX - this._joyCenter.x;
    let dy = clientY - this._joyCenter.y;
    const dist = Math.hypot(dx, dy);
    const maxR = this._joyMaxR;
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    this.joyKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    const normR = dx / maxR;
    const normF = -dy / maxR;
    this.onMove(normF, normR);
    if (!this._sprintOn && normF > 0.88 && Math.abs(normR) < 0.45) {
      this.onSprintChange(true);
    } else if (!this._sprintOn) {
      this.onSprintChange(false);
    }
  }

  _resetJoy() {
    this._joyId = null;
    this.joyKnob.style.transform = "translate(0px, 0px)";
    this.onMove(0, 0);
    if (!this._sprintOn) this.onSprintChange(false);
  }

  _bindEvents() {
    this.joyZone.addEventListener("pointerdown", (e) => {
      if (!this.enabled || this._joyId !== null) return;
      e.preventDefault();
      this._notifyFirstTouch();
      this._joyId = e.pointerId;
      try { this.joyZone.setPointerCapture(e.pointerId); } catch (_) {}
      const rect = this.joyZone.getBoundingClientRect();
      this._joyCenter = { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 };
      this._updateJoy(e.clientX, e.clientY);
    });
    this.joyZone.addEventListener("pointermove", (e) => {
      if (e.pointerId !== this._joyId) return;
      e.preventDefault();
      this._updateJoy(e.clientX, e.clientY);
    });
    const endJoy = (e) => { if (e.pointerId === this._joyId) this._resetJoy(); };
    this.joyZone.addEventListener("pointerup", endJoy);
    this.joyZone.addEventListener("pointercancel", endJoy);

    this.lookPad.addEventListener("pointerdown", (e) => {
      if (!this.enabled || this._lookId !== null) return;
      e.preventDefault();
      this._notifyFirstTouch();
      this._lookId = e.pointerId;
      this._lookLast = { x: e.clientX, y: e.clientY };
      try { this.lookPad.setPointerCapture(e.pointerId); } catch (_) {}
    });
    this.lookPad.addEventListener("pointermove", (e) => {
      if (e.pointerId !== this._lookId) return;
      e.preventDefault();
      const dx = e.clientX - this._lookLast.x;
      const dy = e.clientY - this._lookLast.y;
      this._lookLast = { x: e.clientX, y: e.clientY };
      this.onLook(dx * 1.85, dy * 1.65);
    });
    const endLook = (e) => { if (e.pointerId === this._lookId) this._lookId = null; };
    this.lookPad.addEventListener("pointerup", endLook);
    this.lookPad.addEventListener("pointercancel", endLook);

    this.btnFire.addEventListener("pointerdown", (e) => {
      if (!this.enabled || !this.showCombat) return;
      e.preventDefault();
      this._notifyFirstTouch();
      this._fireId = e.pointerId;
      try { this.btnFire.setPointerCapture(e.pointerId); } catch (_) {}
      this.btnFire.classList.add("on");
      if (this.onFireChange) this.onFireChange(true);
    });
    const endFire = (e) => {
      if (e.pointerId !== this._fireId) return;
      this._fireId = null;
      this.btnFire.classList.remove("on");
      if (this.onFireChange) this.onFireChange(false);
    };
    this.btnFire.addEventListener("pointerup", endFire);
    this.btnFire.addEventListener("pointercancel", endFire);

    this.btnReload.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this._notifyFirstTouch();
      if (this.onReload) this.onReload();
    });
    this.btnJump.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this._notifyFirstTouch();
      this.onJump();
    });
    this.btnSprint.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this._notifyFirstTouch();
      this._sprintOn = !this._sprintOn;
      this.btnSprint.classList.toggle("on", this._sprintOn);
      this.onSprintChange(this._sprintOn);
    });
    this.btnCrouch.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this._notifyFirstTouch();
      this._crouchOn = !this._crouchOn;
      this.btnCrouch.classList.toggle("on", this._crouchOn);
      this.onCrouchChange(this._crouchOn);
    });
  }

  setEnabled(flag) {
    this.enabled = !!flag;
    this.root.classList.toggle("on", this.enabled);
    if (!this.enabled) {
      this._resetJoy();
      this._lookId = null;
      this._fireId = null;
      this.btnFire.classList.remove("on");
      if (this.onFireChange) this.onFireChange(false);
    }
  }
}

