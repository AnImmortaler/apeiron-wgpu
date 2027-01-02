// APEIRON-WGPU v1.3.2 统一无模式切换拥塞感知帧调度器（Unified BBR-Knee FramePacer）
// 修复 v1.3.1 中 rAF 均值（smoothedRafMs）被 18.5ms 合成器暂停拉高导致误判为 VSync 并重置回 3 帧（160 FPS）的缺陷：
//   1) 彻底移除脆弱的 VSync / 无锁二态切换，全程采用单一统一的窗口均值 RTT + 吞吐拐点信用控制器；
//   2) 60Hz 垂直同步下在途帧天然不超过 1-2 帧，绝不触发扩容，保持最低延迟；
//   3) 144Hz / 240Hz 高刷屏与无锁帧（--disable-gpu-vsync）按同一机制平滑爬坡至硬件真实算力拐点：
//      核显/过载场景自动回退至 2 帧防桌面卡顿，主流与旗舰独显充分跑满真实帧率且无模式重置回落。

export class FramePacer {
  constructor(options = {}) {
    this.mode = options.mode || "auto"; // "auto" | "fixed" | "off"
    this.fixedMaxInFlight = options.fixedMaxInFlight || 4;
    this.minCap = options.minCap || 3;
    this.initialCap = options.initialCap || 4;
    this.maxCap = options.maxCap || 8;

    this.inFlight = 0;
    this.smoothedRttMs = 0;
    this.baseWinRttMs = 0;
    this.hasBaseRtt = false;
    this.smoothedGpuMs = 0;
    this.hasGpuTiming = false;

    this._adaptiveCap = this.initialCap;
    this._effectiveMaxInFlight = this.initialCap;
    this._lastProbeMs = 0;
    this._winCompleted = 0;
    this._winRttSum = 0;
    this._prevWinFps = 0;
    this._peakInFlight = 0;
    this._holdoff = 0;
    this._probedUpLast = false;
    this._waitCb = null;
    this._waitCap = 2;
  }

  waitForSlot(maxInFlight, cb) {
    if (this.inFlight < maxInFlight) {
      cb();
      return;
    }
    this._waitCap = maxInFlight;
    this._waitCb = cb;
  }

  clearWait() {
    this._waitCb = null;
  }

  setMode(mode, fixedMaxInFlight = this.fixedMaxInFlight) {
    this.mode = mode;
    this.fixedMaxInFlight = fixedMaxInFlight;
    this._holdoff = 0;
    this._probedUpLast = false;
    this._winCompleted = 0;
    this._winRttSum = 0;
    this._prevWinFps = 0;
    this._peakInFlight = 0;
    this._lastProbeMs = performance.now();
    if (mode === "auto") {
      this._adaptiveCap = this.initialCap;
      this.hasBaseRtt = false;
    }
  }

  reportGpuTimeMs(gpuMs) {
    if (!(gpuMs > 0.05 && gpuMs < 250.0)) return;
    if (!this.hasGpuTiming) {
      this.smoothedGpuMs = gpuMs;
      this.hasGpuTiming = true;
    } else {
      this.smoothedGpuMs = this.smoothedGpuMs * 0.8 + gpuMs * 0.2;
    }
  }

  canSubmit() {
    const now = performance.now();
    if (this._lastProbeMs === 0) this._lastProbeMs = now;

    if (this.mode === "off") {
      this._effectiveMaxInFlight = 999;
      return true;
    }

    if (this.mode === "fixed") {
      this._effectiveMaxInFlight = this.fixedMaxInFlight;
      return this.inFlight < this.fixedMaxInFlight;
    }

    // 统一拥塞感知调度：每 350ms 评估一次窗口均值 RTT 与实际完成吞吐，零 VSync 误切换风险
    const winMs = now - this._lastProbeMs;
    if (winMs >= 350.0 && this._winCompleted > 0) {
      const meanRtt = this._winRttSum / this._winCompleted;
      const winFps = (this._winCompleted * 1000.0) / winMs;
      this.smoothedRttMs = meanRtt;
      this._lastProbeMs = now;
      this._winCompleted = 0;
      this._winRttSum = 0;

      if (!this.hasBaseRtt) {
        this.baseWinRttMs = meanRtt;
        this.hasBaseRtt = true;
      } else if (meanRtt < this.baseWinRttMs) {
        this.baseWinRttMs = this.baseWinRttMs * 0.80 + meanRtt * 0.20;
      } else {
        this.baseWinRttMs = this.baseWinRttMs * 0.995 + meanRtt * 0.005;
      }

      const hiRtt = Math.min(48.0, Math.max(this.baseWinRttMs * 1.50, this.baseWinRttMs + 10.0));
      const loRtt = Math.min(36.0, Math.max(this.baseWinRttMs * 1.25, this.baseWinRttMs + 6.0));

      if (meanRtt > hiRtt) {
        this._adaptiveCap = Math.max(this.minCap, this._adaptiveCap - 1);
        this._holdoff = 3;
        this._probedUpLast = false;
      } else if (this._probedUpLast && this._prevWinFps > 10.0 && winFps < this._prevWinFps * 1.05) {
        // 上一次 +1 试探未带来 >=5% 实际吞吐增益，说明已触达 GPU 算力或刷新率上限：回退 1 帧锁住低延迟甜点
        this._adaptiveCap = Math.max(this.minCap, this._adaptiveCap - 1);
        this._holdoff = 6;
        this._probedUpLast = false;
      } else if (this._holdoff > 0) {
        this._holdoff--;
        this._probedUpLast = false;
      } else if (
        meanRtt <= loRtt
        && this._peakInFlight >= this._adaptiveCap
        && this._adaptiveCap < this.maxCap
      ) {
        this._adaptiveCap++;
        this._probedUpLast = true;
      } else {
        this._probedUpLast = false;
      }

      this._prevWinFps = winFps;
      this._peakInFlight = 0;
    }

    this._effectiveMaxInFlight = this._adaptiveCap;
    if (this.inFlight >= this._adaptiveCap) {
      if (this.inFlight > this._peakInFlight) this._peakInFlight = this.inFlight;
      return false;
    }
    return true;
  }

  onSubmit(device) {
    const submitTs = performance.now();
    this.inFlight++;
    if (this.inFlight > this._peakInFlight) this._peakInFlight = this.inFlight;

    device.queue.onSubmittedWorkDone().then(
      () => {
        this.inFlight = Math.max(0, this.inFlight - 1);
        const rtt = performance.now() - submitTs;
        if (rtt > 0.2 && rtt < 500.0) {
          this._winCompleted++;
          this._winRttSum += rtt;
        }
        if (this._waitCb && this.inFlight < this._waitCap) {
          const cb = this._waitCb;
          this._waitCb = null;
          cb();
        }
      },
      () => {
        this.inFlight = Math.max(0, this.inFlight - 1);
        if (this._waitCb && this.inFlight < this._waitCap) {
          const cb = this._waitCb;
          this._waitCb = null;
          cb();
        }
      }
    );
  }

  getStatus() {
    return {
      mode: this.mode,
      inFlight: this.inFlight,
      maxInFlight: this._effectiveMaxInFlight,
      smoothedRttMs: this.smoothedRttMs,
      minRttMs: this.baseWinRttMs,
      smoothedGpuMs: this.smoothedGpuMs,
      hasGpuTiming: this.hasGpuTiming,
    };
  }
}
