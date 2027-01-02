// APEIRON-WGPU 内置按需中文性能瓶颈诊断面板 (engine/debug/apeiron_profiler.js · v0.0.1)
// 适用对象：引擎开发者 & 使用 APEIRON-WGPU 开发游戏的创作者（--compact 玩家发布包自动零字节剥离）
// 工程铁律：
//   1. 默认完全休眠（0 原型链挂钩、0 DOM 节点、0 内存分配、0 性能开销）；
//   2. 严禁 backdrop-filter 毛玻璃与大阴影，杜绝破坏 Windows DirectComposition 硬件直出导致观察者掉帧；
//   3. 面板刷新采用预绑定节点纯文本更新（零 innerHTML 重建）+ 结论徽章防抖，支持一键录制 30 秒完整报告并导出文件。

const RING_CAP = 300;
const SPIKE_TS_CAP = 128;
const SPIKE_MS = 8.0;
const CONST_FLOOR_MS = 6.5;
const REC_WARMUP_MS = 300.0;
const REC_MAX_FRAMES = 24000;
const REC_MAX_SPIKES = 256;

function calcWriteBufferBytes(data, dataOffset, size) {
  if (!data) return 0;
  if (ArrayBuffer.isView(data)) {
    const bpe = data.BYTES_PER_ELEMENT || 1;
    if (size !== undefined && size !== null) return size * bpe;
    const off = (dataOffset || 0) * bpe;
    return Math.max(0, (data.byteLength || 0) - off);
  }
  if (typeof data.byteLength === "number") {
    if (size !== undefined && size !== null) return size;
    return Math.max(0, data.byteLength - (dataOffset || 0));
  }
  return 0;
}

function pad2(v) { return v < 10 ? "0" + v : "" + v; }

export class ApeironProfiler {
  constructor(renderer, options = {}) {
    this.renderer = renderer;
    this.hotkey = options.hotkey || "F3";
    this.updateIntervalMs = options.updateIntervalMs || 500;
    this.recordDurationSec = options.recordDurationSec || 30;
    this.active = false;
    this.paused = false;

    // 预分配零 GC 300 帧滚动统计缓冲
    this._idx = 0;
    this._count = 0;
    this._lastFrameStart = 0;
    this._curFrameStart = 0;
    this._lastPaintMs = 0;

    this._rGap = new Float32Array(RING_CAP);
    this._rJs = new Float32Array(RING_CAP);
    this._rGetTex = new Float32Array(RING_CAP);
    this._rWriteBuf = new Float32Array(RING_CAP);
    this._rSubmit = new Float32Array(RING_CAP);
    this._rFinish = new Float32Array(RING_CAP);
    this._rJsOther = new Float32Array(RING_CAP);
    this._rWait = new Float32Array(RING_CAP);
    this._rWbKB = new Float32Array(RING_CAP);
    this._rWbCalls = new Float32Array(RING_CAP);
    this._sortBuf = new Float32Array(RING_CAP);

    this._spikeTs = new Float64Array(SPIKE_TS_CAP);
    this._spikeHead = 0;
    this._spikeTotal = 0;
    this._baseGapMs = 0;
    this._resumeSkipFrames = 0;
    this._recBgPauses = 0;
    this._lastSpike = {
      valid: false, atMs: 0, gap: 0, js: 0, jsOther: 0,
      writeBuf: 0, wbKB: 0, wbCalls: 0, getTex: 0, submit: 0, finish: 0, wait: 0,
    };

    // 徽章防抖状态（1.2s 最小保持时间，消除瞬间闪烁与移鼠标误报红）
    this._badgeLevel = "ok";
    this._badgeVerdict = "";
    this._badgeAdvice = "";
    this._badgeHoldUntil = 0;

    // 30 秒全周期录制器（按需分配，自动跳过点击后前 300ms 鼠标抖动，结束自动导出 .txt 文件）
    this._recActive = false;
    this._recWarmupEndMs = 0;
    this._recStartMs = 0;
    this._recNextSecMs = 0;
    this._recTargetMs = 30000;
    this._recCount = 0;
    this._recGaps = null;
    this._recSumJsO = 0; this._recMaxJsO = 0;
    this._recSumWb = 0;  this._recMaxWb = 0; this._recWbOver4 = 0;
    this._recSumGt = 0;  this._recMaxGt = 0; this._recGtOver4 = 0;
    this._recSumSub = 0; this._recMaxSub = 0;
    this._recSumWait = 0; this._recMaxWait = 0;
    this._recSumKb = 0;  this._recSumCalls = 0;
    this._recSpikeCount = 0;
    this._recSpikes = null;
    this._recTimeline = null;
    this._recGpuSamples = 0;
    this._recGpuSum = [0, 0, 0, 0]; // shadow, preGtao, pbrSsr, fogPost
    this._recGpuMax = [0, 0, 0, 0];
    this._recSecStartIdx = 0;
    this._recSecSpikes = 0;
    this._recSecMaxWb = 0;
    this._recSecSumJsO = 0;
    this._recSecSumKb = 0;

    // 当帧累加器
    this._fGetTex = 0;
    this._fWriteBuf = 0;
    this._fSubmit = 0;
    this._fFinish = 0;
    this._fWbBytes = 0;
    this._fWbCalls = 0;

    // 原始 WebGPU 原型链备份
    this._hooked = false;
    this._origGetTex = null;
    this._origWriteBuf = null;
    this._origSubmit = null;
    this._origFinish = null;

    // DOM 引用（预绑定节点，零 innerHTML 重建）
    this._root = null;
    this._canvas = null;
    this._ctx2d = null;
    this._els = null;
    this._lastReportText = "";
    this._lastExportHint = "";

    this._onKeyDown = (e) => {
      if (e.repeat) return;
      if (e.code === this.hotkey || e.key === this.hotkey) {
        e.preventDefault();
        this.toggle();
      }
    };
    this._onVisChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        this._lastFrameStart = 0;
        this._resumeSkipFrames = 4;
        if (this._recActive) this._recBgPauses++;
      } else {
        this._lastFrameStart = 0;
        this._resumeSkipFrames = 4;
        if (this._recActive) {
          const now = performance.now();
          if (this._recNextSecMs < now + 200.0) this._recNextSecMs = now + 1000.0;
        }
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this._onKeyDown, true);
      window.__apeironProfiler = this;
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this._onVisChange);
    }

    const search = typeof location !== "undefined" ? (location.search || "") : "";
    const hash = typeof location !== "undefined" ? (location.hash || "") : "";
    const autoOpen = options.autoOpen !== undefined
      ? !!options.autoOpen
      : (/[?&]profile=1\b/.test(search) || hash === "#profile");
    if (autoOpen) {
      this.show();
      const mRec = /[?&]record=(\d+)\b/.exec(search);
      if (mRec) {
        const sec = Math.max(5, Math.min(120, parseInt(mRec[1], 10) || 30));
        this.startRecording(sec);
      }
    }
  }

  _installHooks() {
    if (this._hooked) return;
    const self = this;
    const ctxP = typeof GPUCanvasContext !== "undefined" ? GPUCanvasContext.prototype : null;
    const qP = typeof GPUQueue !== "undefined" ? GPUQueue.prototype : null;
    const encP = typeof GPUCommandEncoder !== "undefined" ? GPUCommandEncoder.prototype : null;

    if (ctxP && ctxP.getCurrentTexture) {
      this._origGetTex = ctxP.getCurrentTexture;
      ctxP.getCurrentTexture = function () {
        const t0 = performance.now();
        const r = self._origGetTex.apply(this, arguments);
        self._fGetTex += performance.now() - t0;
        return r;
      };
    }
    if (qP && qP.writeBuffer) {
      this._origWriteBuf = qP.writeBuffer;
      qP.writeBuffer = function (buffer, bufferOffset, data, dataOffset, size) {
        const t0 = performance.now();
        const r = self._origWriteBuf.apply(this, arguments);
        self._fWriteBuf += performance.now() - t0;
        self._fWbCalls++;
        self._fWbBytes += calcWriteBufferBytes(data, dataOffset, size);
        return r;
      };
    }
    if (qP && qP.submit) {
      this._origSubmit = qP.submit;
      qP.submit = function () {
        const t0 = performance.now();
        const r = self._origSubmit.apply(this, arguments);
        self._fSubmit += performance.now() - t0;
        return r;
      };
    }
    if (encP && encP.finish) {
      this._origFinish = encP.finish;
      encP.finish = function () {
        const t0 = performance.now();
        const r = self._origFinish.apply(this, arguments);
        self._fFinish += performance.now() - t0;
        return r;
      };
    }
    this._hooked = true;
  }

  _uninstallHooks() {
    if (!this._hooked) return;
    const ctxP = typeof GPUCanvasContext !== "undefined" ? GPUCanvasContext.prototype : null;
    const qP = typeof GPUQueue !== "undefined" ? GPUQueue.prototype : null;
    const encP = typeof GPUCommandEncoder !== "undefined" ? GPUCommandEncoder.prototype : null;
    if (ctxP && this._origGetTex) ctxP.getCurrentTexture = this._origGetTex;
    if (qP && this._origWriteBuf) qP.writeBuffer = this._origWriteBuf;
    if (qP && this._origSubmit) qP.submit = this._origSubmit;
    if (encP && this._origFinish) encP.finish = this._origFinish;
    this._origGetTex = this._origWriteBuf = this._origSubmit = this._origFinish = null;
    this._hooked = false;
  }

  resetStats() {
    this._idx = 0;
    this._count = 0;
    this._lastFrameStart = 0;
    this._baseGapMs = 0;
    this._resumeSkipFrames = 0;
    this._spikeHead = 0;
    this._spikeTotal = 0;
    this._spikeTs.fill(0);
    this._lastSpike.valid = false;
    this._lastPaintMs = 0;
    this._badgeHoldUntil = 0;
  }

  show() {
    if (this.active) return;
    this.resetStats();
    this._installHooks();
    this._mountDom();
    this.active = true;
  }

  hide() {
    if (!this.active) return;
    if (this._recActive) this._recActive = false;
    this.active = false;
    this._uninstallHooks();
    this._unmountDom();
  }

  toggle() {
    if (this.active) this.hide();
    else this.show();
  }

  dispose() {
    this.hide();
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._onKeyDown, true);
      if (window.__apeironProfiler === this) delete window.__apeironProfiler;
    }
    if (typeof document !== "undefined" && this._onVisChange) {
      document.removeEventListener("visibilitychange", this._onVisChange);
    }
  }

  _getSpikeThreshMs(medGap) {
    const base = medGap > 0.1 ? medGap : (this._baseGapMs > 0.1 ? this._baseGapMs : 0);
    return Math.max(SPIKE_MS, base * 1.5);
  }

  startRecording(sec = this.recordDurationSec) {
    if (!this.active) this.show();
    const now = performance.now();
    this._recActive = true;
    this._recWarmupEndMs = now + REC_WARMUP_MS;
    this._recStartMs = this._recWarmupEndMs;
    this._recNextSecMs = this._recWarmupEndMs + 1000.0;
    this._recTargetMs = Math.max(3, sec) * 1000.0;
    this._recCount = 0;
    if (!this._recGaps) this._recGaps = new Float32Array(REC_MAX_FRAMES);
    this._recSumJsO = 0; this._recMaxJsO = 0;
    this._recSumWb = 0;  this._recMaxWb = 0; this._recWbOver4 = 0;
    this._recSumGt = 0;  this._recMaxGt = 0; this._recGtOver4 = 0;
    this._recSumSub = 0; this._recMaxSub = 0;
    this._recSumWait = 0; this._recMaxWait = 0;
    this._recSumKb = 0;  this._recSumCalls = 0;
    this._recSpikeCount = 0;
    this._recSpikes = [];
    this._recTimeline = [];
    this._recGpuSamples = 0;
    this._recGpuSum = [0, 0, 0, 0];
    this._recGpuMax = [0, 0, 0, 0];
    this._recSecStartIdx = 0;
    this._recSecSpikes = 0;
    this._recSecMaxWb = 0;
    this._recSecSumJsO = 0;
    this._recSecSumKb = 0;
    this._recBgPauses = 0;
    this._lastExportHint = "";
    this._syncRecBtn(now);
  }

  stopAndExportRecording() {
    if (!this._recActive) return "";
    const now = performance.now();
    this._flushRecSecond(now);
    this._recActive = false;
    const elapsedSec = Math.max(0.1, (now - this._recStartMs) / 1000.0);
    const report = this._buildFullReport(elapsedSec);
    this._lastReportText = report;
    const fname = this._downloadTextFile(report);
    this._lastExportHint = `已导出 ${fname}（${this._recCount} 帧 / ${elapsedSec.toFixed(1)}s）`;
    this._syncRecBtn(now);
    if (this._els && this._els.recHint) {
      this._els.recHint.style.color = "#4ade80";
      this._els.recHint.textContent = this._lastExportHint;
    }
    return report;
  }

  _syncRecBtn(now) {
    if (!this._els || !this._els.recBtn) return;
    const btn = this._els.recBtn;
    if (this._recActive) {
      const rem = now < this._recWarmupEndMs
        ? Math.ceil(this._recTargetMs / 1000)
        : Math.max(0, Math.ceil((this._recTargetMs - (now - this._recStartMs)) / 1000));
      btn.textContent = `停/导出(${rem}s)`;
      btn.style.background = "#7f1d1d";
      btn.style.borderColor = "#f87171";
      btn.style.color = "#fecaca";
    } else {
      btn.textContent = `录${this.recordDurationSec}s导出`;
      btn.style.background = "#1e293b";
      btn.style.borderColor = "#334155";
      btn.style.color = "#93c5fd";
    }
  }

  _flushRecSecond(now) {
    const secNum = Math.max(1, Math.round((now - this._recStartMs) / 1000));
    const sIdx = this._recSecStartIdx;
    const eIdx = this._recCount;
    const cnt = eIdx - sIdx;
    if (cnt <= 0) return;

    const slice = this._recGaps.slice(sIdx, eIdx);
    slice.sort();
    let sum = 0;
    for (let i = 0; i < cnt; i++) sum += slice[i];
    const avg = sum / cnt;
    const med = slice[cnt >> 1];
    const p99 = slice[Math.min(cnt - 1, Math.floor(cnt * 0.99))];
    const secSpikeThresh = this._getSpikeThreshMs(med);
    let secRealSpikes = 0;
    for (let i = 0; i < cnt; i++) {
      if (slice[i] > secSpikeThresh) secRealSpikes++;
    }

    const st = this.renderer && this.renderer.getStats ? this.renderer.getStats() : {};
    const pt = st.passTimesMs || {};
    const gS = pt.shadow > 0 ? pt.shadow : 0;
    const gG = pt.preGtao > 0 ? pt.preGtao : 0;
    const gP = pt.pbrSsr > 0 ? pt.pbrSsr : 0;
    const gF = pt.fogPost > 0 ? pt.fogPost : 0;
    if (gG + gP + gF > 0.01) {
      this._recGpuSamples++;
      this._recGpuSum[0] += gS; this._recGpuSum[1] += gG; this._recGpuSum[2] += gP; this._recGpuSum[3] += gF;
      if (gS > this._recGpuMax[0]) this._recGpuMax[0] = gS;
      if (gG > this._recGpuMax[1]) this._recGpuMax[1] = gG;
      if (gP > this._recGpuMax[2]) this._recGpuMax[2] = gP;
      if (gF > this._recGpuMax[3]) this._recGpuMax[3] = gF;
    }

    this._recTimeline.push({
      sec: secNum,
      frames: cnt,
      fps: avg > 0.01 ? 1000 / avg : 0,
      avg, med, p99,
      spikes: secRealSpikes,
      avgJsO: this._recSecSumJsO / cnt,
      maxWb: this._recSecMaxWb,
      avgKb: this._recSecSumKb / cnt,
      gS, gG, gP, gF,
      inFlight: (st.pacer && st.pacer.inFlight) || 0,
    });

    this._recSecStartIdx = eIdx;
    this._recSecSpikes = 0;
    this._recSecMaxWb = 0;
    this._recSecSumJsO = 0;
    this._recSecSumKb = 0;
  }

  _buildFullReport(elapsedSec) {
    const n = this._recCount;
    const st = this.renderer && this.renderer.getStats ? this.renderer.getStats() : {};
    const feat = st.features || {};
    const res = st.res || [0, 0];
    const fTags = [
      feat.hiz ? "Hi-Z" : "",
      feat.clipDist ? "ClipDist" : "",
      feat.f16 ? "F16加速" : (feat.f16Supported ? "F16未启" : ""),
      st.hasTimestampQuery ? "TS-Query" : "",
    ].filter(Boolean).join(" / ") || "基础核心";

    if (n <= 0) return "[APEIRON-WGPU 全周期诊断报告]\n未采集到有效帧数据。\n";

    const sorted = this._recGaps.slice(0, n);
    sorted.sort();
    let sumGap = 0;
    for (let i = 0; i < n; i++) sumGap += sorted[i];
    const avg = sumGap / n;
    const med = sorted[n >> 1];
    const p95 = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
    const p99 = sorted[Math.min(n - 1, Math.floor(n * 0.99))];
    const p999 = sorted[Math.min(n - 1, Math.floor(n * 0.999))];
    const maxGap = sorted[n - 1];
    const fps = avg > 0.01 ? 1000 / avg : 0;
    const ratio = med > 0.01 ? p99 / med : 1.0;
    const redlineMs = Math.max(med * 1.5, CONST_FLOOR_MS);
    const spikeThresh = this._getSpikeThreshMs(med);
    let realSpikeCount = 0;
    for (let i = 0; i < n; i++) {
      if (sorted[i] > spikeThresh) realSpikeCount++;
    }
    const realSpikes = this._recSpikes.filter((s) => s.gap > spikeThresh);
    const passConst = p99 <= redlineMs;

    const avgJsO = this._recSumJsO / n;
    const avgWb = this._recSumWb / n;
    const avgGt = this._recSumGt / n;
    const avgSub = this._recSumSub / n;
    const avgWait = this._recSumWait / n;
    const avgKb = this._recSumKb / n;
    const avgCalls = this._recSumCalls / n;

    const gs = Math.max(1, this._recGpuSamples);
    const hasGpu = this._recGpuSamples > 0;
    const gAvgS = this._recGpuSum[0] / gs, gAvgG = this._recGpuSum[1] / gs, gAvgP = this._recGpuSum[2] / gs, gAvgF = this._recGpuSum[3] / gs;
    const gAvgNoSh = gAvgG + gAvgP + gAvgF;
    const gAvgAll = gAvgS + gAvgNoSh;

    let verdict = "运行平顺";
    if (this._recWbOver4 >= 3) verdict = `队列/IPC 阻塞（writeBuffer >4ms 共 ${this._recWbOver4} 次，峰值 ${this._recMaxWb.toFixed(1)} ms）`;
    else if (this._recGtOver4 >= 3) verdict = `交换链取图阻塞（getCurrentTexture >4ms 共 ${this._recGtOver4} 次，峰值 ${this._recMaxGt.toFixed(1)} ms）`;
    else if (avgJsO > 2.2 && (!hasGpu || avgJsO > gAvgNoSh * 0.85)) verdict = `CPU/JS 主线程瓶颈（均值 ${avgJsO.toFixed(2)} ms，峰值 ${this._recMaxJsO.toFixed(1)} ms）`;
    else if (hasGpu && gAvgNoSh >= avg * 0.65) verdict = `GPU 算力瓶颈（主渲染 pbrSsr 均值 ${gAvgP.toFixed(2)} ms，占 GPU 稳态 ${Math.round((gAvgP / Math.max(gAvgNoSh, 0.01)) * 100)}%）`;
    else if (!passConst) verdict = `帧节拍抖动超宪法红线（p99 ${p99.toFixed(2)} ms > 红线 ${redlineMs.toFixed(2)} ms，等帧峰 ${this._recMaxWait.toFixed(1)} ms）`;

    const lines = [
      "================================================================",
      "  APEIRON-WGPU 全周期性能瓶颈诊断报告 (v0.0.1)",
      "================================================================",
      `采集时间  : ${new Date().toLocaleString()}`,
      `录制时长  : ${elapsedSec.toFixed(1)} 秒 | 总计有效帧: ${n} 帧`,
      `运行环境  : ${st.gpuName || "WebGPU"} | 分辨率 ${res[0]}x${res[1]} | 档位 ${(st.presetId || "").toUpperCase()} | ${st.msaaSamples || 1}x MSAA | CSM ${st.shadowSize || 0}`,
      `引擎规模  : DrawCalls ${st.drawCalls || "--"} | 三角面 ${st.gltfTriangles || 0} | 特化管线 ${st.specPipes || 0} | RenderBundles ${st.bundles || 0} | 队列上限 ${st.maxQueuedFrames || 0}`,
      `WebGPU特性: ${fTags}`,
      "",
      "--- 一、全周期诊断结论 ---",
      `主因判定  : ${verdict}`,
      `宪法红线  : ${passConst ? "PASS 达标" : "FAIL 超标"} (p99 ${p99.toFixed(2)} ms ${passConst ? "<=" : ">"} 红线 ${redlineMs.toFixed(2)} ms [max(1.50x med, ${CONST_FLOOR_MS.toFixed(1)}ms)] · 比值 ${ratio.toFixed(2)}x)`,
      "",
      "--- 二、全周期帧节拍统计 (ms) ---",
      `平均帧率  : ${fps.toFixed(1)} FPS`,
      `分位耗时  : avg ${avg.toFixed(2)} | med ${med.toFixed(2)} | p95 ${p95.toFixed(2)} | p99 ${p99.toFixed(2)} | p99.9 ${p999.toFixed(2)} | max ${maxGap.toFixed(2)} ms`,
      `卡顿统计  : >${spikeThresh.toFixed(1)}ms 共 ${realSpikeCount} 次（占比 ${((realSpikeCount / n) * 100).toFixed(2)}%）`,
      ...(this._recBgPauses > 0 ? [`后台切屏  : 检测到 ${this._recBgPauses} 次切屏/失焦暂停（已自动跳过切回首帧，避免污染 p99）`] : []),
      "",
      "--- 三、CPU 主线程与 WebGPU API 全周期拆解 (均 / 峰 ms) ---",
      `JS 逻辑/编码  : ${avgJsO.toFixed(2)} / ${this._recMaxJsO.toFixed(2)} ms`,
      `writeBuffer   : ${avgWb.toFixed(2)} / ${this._recMaxWb.toFixed(2)} ms  (均 ${avgCalls.toFixed(1)} 次/帧 · ${avgKb.toFixed(1)} KB/帧 · >4ms ${this._recWbOver4} 次)`,
      `getCurrentTex : ${avgGt.toFixed(2)} / ${this._recMaxGt.toFixed(2)} ms  (>4ms ${this._recGtOver4} 次)`,
      `queue.submit  : ${avgSub.toFixed(2)} / ${this._recMaxSub.toFixed(2)} ms`,
      `等帧/合成器   : ${avgWait.toFixed(2)} / ${this._recMaxWait.toFixed(2)} ms`,
      "",
      "--- 四、GPU 各阶段全周期均值 / 峰值 (ms) ---",
      hasGpu
        ? `主渲染 pbrSsr : 均 ${gAvgP.toFixed(2)} / 峰 ${this._recGpuMax[2].toFixed(2)} ms\n` +
          `后处理 fogPost: 均 ${gAvgF.toFixed(2)} / 峰 ${this._recGpuMax[3].toFixed(2)} ms\n` +
          `阴影   shadow : 均 ${gAvgS.toFixed(2)} / 峰 ${this._recGpuMax[0].toFixed(2)} ms\n` +
          `遮蔽   preGtao: 均 ${gAvgG.toFixed(2)} / 峰 ${this._recGpuMax[1].toFixed(2)} ms\n` +
          `GPU 合计      : 稳态(不含阴影) ${gAvgNoSh.toFixed(2)} ms (约 ${Math.round(1000 / Math.max(gAvgNoSh, 0.1))} FPS) | 全项合计 ${gAvgAll.toFixed(2)} ms`
        : "当前设备未启用 WebGPU timestamp-query 时间戳。",
      "",
      "--- 五、逐秒时间轴 (1s ~ " + this._recTimeline.length + "s) ---",
      "秒  | FPS |  avg  |  med  |  p99  | 尖刺 | 逻辑ms | wb峰ms | wbKB | pbrSsr | fogPost | shadow",
    ];

    for (let i = 0; i < this._recTimeline.length; i++) {
      const r = this._recTimeline[i];
      lines.push(
        `${String(r.sec).padStart(2)}s | ${r.fps.toFixed(0).padStart(3)} | ${r.avg.toFixed(1).padStart(5)} | ${r.med.toFixed(1).padStart(5)} | ${r.p99.toFixed(1).padStart(5)} | ${String(r.spikes).padStart(4)} | ${r.avgJsO.toFixed(2).padStart(6)} | ${r.maxWb.toFixed(2).padStart(6)} | ${r.avgKb.toFixed(0).padStart(4)} | ${r.gP.toFixed(2).padStart(6)} | ${r.gF.toFixed(2).padStart(7)} | ${r.gS.toFixed(2).padStart(6)}`
      );
    }

    lines.push("", `--- 六、最严重 >${spikeThresh.toFixed(1)}ms 尖刺明细（前 25 条，总计 ${realSpikeCount} 条）---`);
    if (realSpikes.length === 0) {
      lines.push(`全程零 >${spikeThresh.toFixed(1)}ms 卡顿尖刺！`);
    } else {
      const topSpikes = realSpikes.slice().sort((a, b) => b.gap - a.gap).slice(0, 25);
      lines.push("时刻   | 总gap | 逻辑  | writeBuf(KB)  | getTex | submit | 等帧");
      for (let i = 0; i < topSpikes.length; i++) {
        const s = topSpikes[i];
        lines.push(
          `${s.tSec.toFixed(1).padStart(5)}s | ${s.gap.toFixed(1).padStart(5)} | ${s.jsOther.toFixed(1).padStart(5)} | ${s.writeBuf.toFixed(2).padStart(5)}(${s.wbKB.toFixed(0).padStart(4)}KB) | ${s.getTex.toFixed(2).padStart(6)} | ${s.submit.toFixed(2).padStart(6)} | ${s.wait.toFixed(1).padStart(5)}`
        );
      }
    }
    lines.push("================================================================");
    return lines.join("\n") + "\n";
  }

  _downloadTextFile(text) {
    const d = new Date();
    const fname = `apeiron-profile-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}.txt`;
    try {
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        if (a.parentNode) a.parentNode.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1500);
    } catch {}
    return fname;
  }

  beginFrame() {
    if (!this.active || this.paused) return;
    this._curFrameStart = performance.now();
    this._fGetTex = 0;
    this._fWriteBuf = 0;
    this._fSubmit = 0;
    this._fFinish = 0;
    this._fWbBytes = 0;
    this._fWbCalls = 0;
  }

  endFrame() {
    if (!this.active || this.paused) return;
    const now = performance.now();
    const jsTotal = now - this._curFrameStart;
    if (this._resumeSkipFrames > 0) {
      this._resumeSkipFrames--;
      this._lastFrameStart = this._curFrameStart;
      if (this._recActive && now >= this._recNextSecMs) {
        while (this._recNextSecMs <= now) this._recNextSecMs += 1000.0;
      }
      return;
    }
    if (this._lastFrameStart > 0) {
      const gap = this._curFrameStart - this._lastFrameStart;
      if (gap >= 250.0) {
        if (this._recActive) {
          this._recBgPauses++;
          if (now >= this._recNextSecMs) {
            this._flushRecSecond(now);
            while (this._recNextSecMs <= now) this._recNextSecMs += 1000.0;
          }
        }
        this._resumeSkipFrames = 2;
        this._lastFrameStart = this._curFrameStart;
        return;
      }
      if (gap > 0.1 && gap < 250.0) {
        if (this._baseGapMs <= 0.1) this._baseGapMs = gap;
        else if (gap < this._baseGapMs * 1.45) this._baseGapMs = this._baseGapMs * 0.92 + gap * 0.08;
        const liveSpikeThresh = Math.max(SPIKE_MS, this._baseGapMs * 1.5);
        const i = this._idx;
        const apiSum = this._fGetTex + this._fWriteBuf + this._fSubmit + this._fFinish;
        const jsOther = Math.max(0, jsTotal - apiSum);
        const wait = Math.max(0, gap - jsTotal);
        const wbKB = this._fWbBytes / 1024.0;

        this._rGap[i] = gap;
        this._rJs[i] = jsTotal;
        this._rGetTex[i] = this._fGetTex;
        this._rWriteBuf[i] = this._fWriteBuf;
        this._rSubmit[i] = this._fSubmit;
        this._rFinish[i] = this._fFinish;
        this._rJsOther[i] = jsOther;
        this._rWait[i] = wait;
        this._rWbKB[i] = wbKB;
        this._rWbCalls[i] = this._fWbCalls;

        this._idx = (i + 1) % RING_CAP;
        if (this._count < RING_CAP) this._count++;

        if (gap > liveSpikeThresh) {
          this._spikeTs[this._spikeHead] = now;
          this._spikeHead = (this._spikeHead + 1) % SPIKE_TS_CAP;
          this._spikeTotal++;
          const sp = this._lastSpike;
          sp.valid = true;
          sp.atMs = now;
          sp.gap = gap;
          sp.js = jsTotal;
          sp.jsOther = jsOther;
          sp.writeBuf = this._fWriteBuf;
          sp.wbKB = wbKB;
          sp.wbCalls = this._fWbCalls;
          sp.getTex = this._fGetTex;
          sp.submit = this._fSubmit;
          sp.finish = this._fFinish;
          sp.wait = wait;
        }

        // 30 秒全周期录制累加（自动跳过点击按钮后前 300ms 鼠标抖动）
        if (this._recActive && now >= this._recWarmupEndMs) {
          if (this._recCount < REC_MAX_FRAMES) {
            this._recGaps[this._recCount++] = gap;
            this._recSumJsO += jsOther; if (jsOther > this._recMaxJsO) this._recMaxJsO = jsOther;
            this._recSumWb += this._fWriteBuf; if (this._fWriteBuf > this._recMaxWb) this._recMaxWb = this._fWriteBuf;
            if (this._fWriteBuf > 4.0) this._recWbOver4++;
            this._recSumGt += this._fGetTex; if (this._fGetTex > this._recMaxGt) this._recMaxGt = this._fGetTex;
            if (this._fGetTex > 4.0) this._recGtOver4++;
            this._recSumSub += this._fSubmit; if (this._fSubmit > this._recMaxSub) this._recMaxSub = this._fSubmit;
            this._recSumWait += wait; if (wait > this._recMaxWait) this._recMaxWait = wait;
            this._recSumKb += wbKB; this._recSumCalls += this._fWbCalls;
            this._recSecSumJsO += jsOther;
            this._recSecSumKb += wbKB;
            if (this._fWriteBuf > this._recSecMaxWb) this._recSecMaxWb = this._fWriteBuf;
            if (gap > liveSpikeThresh) {
              this._recSpikeCount++;
              this._recSecSpikes++;
              if (this._recSpikes.length < REC_MAX_SPIKES) {
                this._recSpikes.push({
                  tSec: (now - this._recStartMs) / 1000.0,
                  gap, jsOther, writeBuf: this._fWriteBuf, wbKB,
                  getTex: this._fGetTex, submit: this._fSubmit, wait,
                });
              }
            }
          }
          if (now >= this._recNextSecMs) {
            this._flushRecSecond(now);
            while (this._recNextSecMs <= now) this._recNextSecMs += 1000.0;
          }
          if (now - this._recStartMs >= this._recTargetMs || this._recCount >= REC_MAX_FRAMES) {
            this.stopAndExportRecording();
          }
        }
      }
    }
    this._lastFrameStart = this._curFrameStart;

    if (now - this._lastPaintMs >= this.updateIntervalMs && this._count >= 8) {
      this._lastPaintMs = now;
      this._renderHud(now);
    }
  }

  _mountDom() {
    if (this._root || typeof document === "undefined") return;
    const host = document.getElementById("app") || document.body;
    const root = document.createElement("div");
    root.id = "apeiron-profiler-hud";
    // 严格禁用 backdrop-filter 与 box-shadow，保证 Windows DirectComposition 硬件零拷贝直出零掉帧
    root.style.cssText =
      "position:fixed;right:12px;top:12px;z-index:9999;width:356px;max-width:calc(100vw - 24px);" +
      "background:rgba(10,14,20,0.92);border:1px solid rgba(120,170,220,0.34);border-radius:6px;" +
      "color:#dce7f3;font:12px/1.45 'JetBrains Mono','IBM Plex Mono','Microsoft YaHei',ui-monospace,monospace;" +
      "padding:10px 12px;contain:layout style paint;pointer-events:none;user-select:none;";

    const mkGpuRow = (idx, label, color) =>
      `<div style="display:flex;align-items:center;gap:6px;margin-bottom:2px">` +
        `<span data-el="gName${idx}" style="width:108px;color:#cbd5e1">${label}</span>` +
        `<span style="flex:1;height:6px;background:#1e293b;border-radius:3px;overflow:hidden">` +
          `<span data-el="gBar${idx}" style="display:block;height:100%;width:0%;background:${color}"></span>` +
        `</span>` +
        `<span data-el="gVal${idx}" style="width:80px;text-align:right;color:#cbd5e1">--</span>` +
      `</div>`;

    root.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:7px;gap:4px">' +
        '<div style="font-weight:700;color:#93c5fd">APEIRON 无限 · 性能诊断 <span style="opacity:.65;font-weight:400">[F3]</span></div>' +
        '<div style="display:flex;gap:4px;pointer-events:auto">' +
          `<button data-act="record" data-el="recBtn" style="cursor:pointer;background:#1e293b;color:#93c5fd;border:1px solid #334155;border-radius:4px;padding:1px 6px;font:11px inherit">录${this.recordDurationSec}s导出</button>` +
          '<button data-act="copy" style="cursor:pointer;background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;padding:1px 6px;font:11px inherit">复制</button>' +
          '<button data-act="reset" style="cursor:pointer;background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;padding:1px 6px;font:11px inherit">清零</button>' +
          '<button data-act="close" style="cursor:pointer;background:#1e293b;color:#fca5a5;border:1px solid #475569;border-radius:4px;padding:1px 6px;font:11px inherit">×</button>' +
        '</div>' +
      '</div>' +
      '<div data-el="badge" style="padding:6px 8px;border-radius:5px;margin-bottom:7px;border:1px solid #334155;background:#162030">' +
        '<div data-el="verdict" style="font-weight:700;font-size:12px">正在采集前 8 帧...</div>' +
        '<div data-el="advice" style="font-size:11px;opacity:.88;margin-top:2px">零毛玻璃直出模式，不影响真实帧率</div>' +
      '</div>' +
      '<div data-el="recHint" style="font-size:10.5px;color:#94a3b8;margin-bottom:5px">窗口统计：近 300 帧（点击「录30s导出」生成全程文件）</div>' +
      '<div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:3px">' +
        '<div data-el="fpsLine" style="font-size:14px;font-weight:700;color:#e2e8f0">-- FPS</div>' +
        '<div data-el="constLine" style="font-size:11px">--</div>' +
      '</div>' +
      '<div data-el="pacingLine" style="font-size:11px;color:#cbd5e1;margin-bottom:5px">avg -- · med -- · p99 -- · 近5秒>8ms: 0次</div>' +
      '<canvas data-el="spark" width="332" height="38" style="display:block;width:100%;height:38px;border-radius:4px;background:#0f172a;margin-bottom:7px"></canvas>' +
      '<div style="font-size:11px;font-weight:700;color:#94a3b8;margin-bottom:2px">CPU 与 WebGPU API 拆解（均 / 峰 ms）</div>' +
      '<div style="font-size:11px;line-height:1.48;color:#d6e2ee;margin-bottom:5px">' +
        '<div data-el="cLine0">JS 逻辑/编码 : --</div>' +
        '<div data-el="cLine1">writeBuffer  : --</div>' +
        '<div data-el="cLine2">取图/提交    : --</div>' +
        '<div data-el="cLine3">等帧/合成器  : --</div>' +
      '</div>' +
      '<div data-el="spikeBox" style="font-size:10.6px;padding:4px 6px;border-radius:4px;background:#0f172a;color:#86efac;margin-bottom:7px">最近 >8ms 尖刺：暂无</div>' +
      '<div style="display:flex;justify-content:space-between;font-size:11px;font-weight:700;color:#94a3b8;margin-bottom:3px">' +
        '<span>GPU 各阶段耗时</span><span data-el="gpuTotal" style="color:#e2e8f0">-- ms</span>' +
      '</div>' +
      '<div style="font-size:11px;line-height:1.5;margin-bottom:6px">' +
        mkGpuRow(0, "主渲染/反射/视模", "#38bdf8") +
        mkGpuRow(1, "后处理/体积雾", "#a78bfa") +
        mkGpuRow(2, "级联阴影 CSM", "#fbbf24") +
        mkGpuRow(3, "环境遮蔽 GTAO", "#34d399") +
      '</div>' +
      '<div style="font-size:10.5px;color:#94a3b8;border-top:1px solid rgba(148,163,184,0.2);padding-top:5px;line-height:1.45">' +
        '<div data-el="sLine0">--</div>' +
        '<div data-el="sLine1">--</div>' +
        '<div data-el="sLine2">--</div>' +
      '</div>';

    root.addEventListener("click", (e) => {
      const btn = e.target && e.target.closest ? e.target.closest("button[data-act]") : null;
      if (!btn) return;
      const act = btn.getAttribute("data-act");
      if (act === "close") this.hide();
      else if (act === "record") {
        if (this._recActive) this.stopAndExportRecording();
        else this.startRecording(this.recordDurationSec);
      } else if (act === "reset") {
        this.resetStats();
        if (this._els && this._els.spikeBox) this._els.spikeBox.textContent = "最近 >8ms 尖刺：已清零";
      } else if (act === "copy") {
        const text = this._lastReportText || "APEIRON 诊断数据尚在采集中";
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(() => {
            btn.textContent = "已复制";
            setTimeout(() => { if (btn) btn.textContent = "复制"; }, 1200);
          }, () => {});
        }
      }
    });

    host.appendChild(root);
    this._root = root;
    const q = (k) => root.querySelector(`[data-el="${k}"]`);
    this._canvas = q("spark");
    this._ctx2d = this._canvas ? this._canvas.getContext("2d") : null;
    this._els = {
      recBtn: q("recBtn"),
      recHint: q("recHint"),
      badge: q("badge"),
      verdict: q("verdict"),
      advice: q("advice"),
      fpsLine: q("fpsLine"),
      constLine: q("constLine"),
      pacingLine: q("pacingLine"),
      cLine0: q("cLine0"), cLine1: q("cLine1"), cLine2: q("cLine2"), cLine3: q("cLine3"),
      spikeBox: q("spikeBox"),
      gpuTotal: q("gpuTotal"),
      gNames: [q("gName0"), q("gName1"), q("gName2"), q("gName3")],
      gBars: [q("gBar0"), q("gBar1"), q("gBar2"), q("gBar3")],
      gVals: [q("gVal0"), q("gVal1"), q("gVal2"), q("gVal3")],
      sLine0: q("sLine0"), sLine1: q("sLine1"), sLine2: q("sLine2"),
    };
  }

  _unmountDom() {
    if (this._root && this._root.parentNode) {
      this._root.parentNode.removeChild(this._root);
    }
    this._root = null;
    this._canvas = null;
    this._ctx2d = null;
    this._els = null;
  }

  _renderHud(now) {
    const els = this._els;
    if (!els) return;
    const n = this._count;
    let sumGap = 0, sumJs = 0, sumJsO = 0, sumWb = 0, sumGt = 0, sumSub = 0, sumWait = 0, sumKb = 0, sumCalls = 0;
    let maxJsO = 0, maxWb = 0, maxGt = 0, maxSub = 0, maxWait = 0;
    let wbOver4 = 0, gtOver4 = 0;

    for (let i = 0; i < n; i++) {
      const g = this._rGap[i];
      const jo = this._rJsOther[i];
      const wb = this._rWriteBuf[i];
      const gt = this._rGetTex[i];
      const sb = this._rSubmit[i];
      const wt = this._rWait[i];
      this._sortBuf[i] = g;
      sumGap += g; sumJs += this._rJs[i]; sumJsO += jo; sumWb += wb;
      sumGt += gt; sumSub += sb; sumWait += wt;
      sumKb += this._rWbKB[i]; sumCalls += this._rWbCalls[i];
      if (jo > maxJsO) maxJsO = jo;
      if (wb > maxWb) maxWb = wb;
      if (wb > 4.0) wbOver4++;
      if (gt > maxGt) maxGt = gt;
      if (gt > 4.0) gtOver4++;
      if (sb > maxSub) maxSub = sb;
      if (wt > maxWait) maxWait = wt;
    }

    const sorted = this._sortBuf.subarray(0, n);
    sorted.sort();
    const avgGap = sumGap / n;
    const medGap = sorted[n >> 1];
    const p99Gap = sorted[Math.min(n - 1, Math.floor(n * 0.99))];
    const fps = avgGap > 0.01 ? 1000.0 / avgGap : 0;
    const ratio = medGap > 0.01 ? p99Gap / medGap : 1.0;
    const redlineMs = Math.max(medGap * 1.5, CONST_FLOOR_MS);
    const spikeThresh = this._getSpikeThreshMs(medGap);
    const passConst = p99Gap <= redlineMs;

    let spikes5s = 0;
    for (let i = 0; i < SPIKE_TS_CAP; i++) {
      if (this._spikeTs[i] > 0 && (now - this._spikeTs[i]) <= 5000.0) spikes5s++;
    }

    const avgJsO = sumJsO / n, avgWb = sumWb / n, avgGt = sumGt / n, avgSub = sumSub / n, avgWait = sumWait / n;
    const avgKb = sumKb / n, avgCalls = sumCalls / n;

    const st = this.renderer && this.renderer.getStats ? this.renderer.getStats() : {};
    const pt = st.passTimesMs || {};
    const gValsMs = [
      pt.pbrSsr > 0 ? pt.pbrSsr : 0,
      pt.fogPost > 0 ? pt.fogPost : 0,
      pt.shadow > 0 ? pt.shadow : 0,
      pt.preGtao > 0 ? pt.preGtao : 0,
    ];
    const gNames = ["主渲染/反射/视模", "后处理/体积雾", "级联阴影 CSM", "环境遮蔽 GTAO"];
    const gpuSum = gValsMs[0] + gValsMs[1] + gValsMs[2] + gValsMs[3];
    const gpuNoShadow = gValsMs[0] + gValsMs[1] + gValsMs[3];
    const hasGpuTs = gpuSum > 0.01;
    let topIdx = 0;
    for (let i = 1; i < 4; i++) if (gValsMs[i] > gValsMs[topIdx]) topIdx = i;
    const topPct = gpuSum > 0.01 ? Math.round((gValsMs[topIdx] / gpuSum) * 100) : 0;

    // 瓶颈归因（红色需持续 >=2 次阻塞，防止鼠标单次触碰误闪红，并加 1.2s 防抖）
    let level = "ok";
    let verdict = "";
    let advice = "";
    if (wbOver4 >= 2 || avgWb > 1.5) {
      level = "bad";
      verdict = `🔴 队列 / IPC 阻塞（writeBuffer 峰 ${maxWb.toFixed(1)} ms · ${wbOver4}次）`;
      advice = `共享内存环堵队（${avgCalls.toFixed(0)}次 / ${avgKb.toFixed(1)}KB/帧），排查大块上传或队列上限`;
    } else if (gtOver4 >= 2 || avgGt > 1.5) {
      level = "bad";
      verdict = `🔴 交换链取图阻塞（getTex 峰 ${maxGt.toFixed(1)} ms · ${gtOver4}次）`;
      advice = "DXGI 交换链背压阻塞主线程，检查高刷队列深度或系统合成器";
    } else if (avgJsO > 2.2 && (!hasGpuTs || avgJsO > gpuNoShadow * 0.85)) {
      level = "warn";
      verdict = `🟡 CPU / JS 主线程瓶颈（逻辑均 ${avgJsO.toFixed(2)} ms）`;
      advice = "游戏逻辑、矩阵同步或 V8 GC 耗时偏高，优先排查 update 与临时对象";
    } else if (hasGpuTs && gpuNoShadow >= avgGap * 0.68) {
      level = !passConst ? "warn" : "ok";
      verdict = `🟡 GPU 算力瓶颈 · ${gNames[topIdx]} 占 ${topPct}% (${gValsMs[topIdx].toFixed(2)} ms)`;
      advice = `显卡满载（稳态 GPU ~${gpuNoShadow.toFixed(2)} ms ≈ ${Math.round(1000 / Math.max(gpuNoShadow, 0.1))} FPS），聚焦最重 Pass`;
    } else if (!passConst && spikes5s >= 3) {
      level = "warn";
      verdict = `🟡 帧节拍抖动（p99 ${p99Gap.toFixed(1)} ms · ${ratio.toFixed(2)}×）`;
      advice = maxWait > 10.0 && maxWb < 1.0 && maxGt < 1.0
        ? `窗口化移鼠标/系统合成器降频等帧（wait 峰 ${maxWait.toFixed(1)} ms，引擎 API 零阻塞），按 F11 全屏或静置鼠标复测`
        : (maxWait > 6.0
        ? `主要为等帧/合成器延迟（wait 峰 ${maxWait.toFixed(1)} ms），点「录30s导出」查看完整分布`
        : `主线程偶发抖动（逻辑峰 ${maxJsO.toFixed(1)} ms），点「录30s导出」查看尖刺明细`);
    } else {
      level = "ok";
      verdict = `🟢 运行平顺（${fps.toFixed(0)} FPS）`;
      advice = hasGpuTs
        ? `帧节拍达标，GPU 稳态 ${gpuNoShadow.toFixed(2)} ms，CPU 逻辑 ${avgJsO.toFixed(2)} ms`
        : `帧节拍达标，CPU 主线程 ${(sumJs / n).toFixed(2)} ms，无显著阻塞`;
    }

    if (now >= this._badgeHoldUntil || level === "bad" || !this._badgeVerdict) {
      if (level !== this._badgeLevel) this._badgeHoldUntil = now + 1200.0;
      this._badgeLevel = level;
      this._badgeVerdict = verdict;
      this._badgeAdvice = advice;
      const pal = level === "bad"
        ? { bg: "#451316", bd: "#f87171", fg: "#fecaca" }
        : (level === "warn"
          ? { bg: "#3b260c", bd: "#fbbf24", fg: "#fde68a" }
          : { bg: "#093326", bd: "#34d399", fg: "#a7f3d0" });
      els.badge.style.background = pal.bg;
      els.badge.style.borderColor = pal.bd;
      els.verdict.style.color = pal.fg;
    }
    els.verdict.textContent = this._badgeVerdict;
    els.advice.textContent = this._badgeAdvice;

    // 录制状态提示
    this._syncRecBtn(now);
    if (this._recActive) {
      if (now < this._recWarmupEndMs) {
        els.recHint.style.color = "#fde68a";
        els.recHint.textContent = "● 正在跳过点击后前 0.3s 鼠标抖动，即将开始录制...";
      } else {
        const elSec = (now - this._recStartMs) / 1000;
        els.recHint.style.color = "#fca5a5";
        els.recHint.textContent = `● 正在录制全周期报告：${elSec.toFixed(1)} / ${(this._recTargetMs / 1000).toFixed(0)}s（已采 ${this._recCount} 帧，尖刺 ${this._recSpikeCount} 次）`;
      }
    } else if (this._lastExportHint) {
      els.recHint.style.color = "#4ade80";
      els.recHint.textContent = this._lastExportHint;
    } else {
      els.recHint.style.color = "#94a3b8";
      els.recHint.textContent = `当前实时窗口：近 ${n} 帧（点「录${this.recordDurationSec}s导出」保存全程 .txt 报告）`;
    }

    // 帧节拍与宪法红线（比例 1.5× 与 6.5ms 超高帧底线双轨判定）
    els.fpsLine.textContent = `${fps.toFixed(0)} FPS  (${avgGap.toFixed(1)} ms)`;
    els.constLine.style.color = passConst ? "#4ade80" : "#fbbf24";
    els.constLine.textContent = passConst
      ? (medGap * 1.5 < CONST_FLOOR_MS ? `✅ 宪法达标 (p99 ${p99Gap.toFixed(1)}≤${CONST_FLOOR_MS.toFixed(1)}ms)` : `✅ 宪法达标 (${ratio.toFixed(2)}×)`)
      : `⚠️ 超红线 (${p99Gap.toFixed(1)}>${redlineMs.toFixed(1)}ms)`;
    els.pacingLine.textContent = `avg ${avgGap.toFixed(1)} · med ${medGap.toFixed(1)} · p99 ${p99Gap.toFixed(1)} ms · 近5秒>${spikeThresh.toFixed(0)}ms: ${spikes5s}次`;

    // CPU 与 WebGPU API 纯文本更新（零 DOM 重建）
    els.cLine0.textContent = `JS 逻辑/编码 : ${avgJsO.toFixed(2)} / ${maxJsO.toFixed(1)} ms`;
    els.cLine1.textContent = `writeBuffer  : ${avgWb.toFixed(2)} / ${maxWb.toFixed(1)} ms (${avgCalls.toFixed(1)}次 · ${avgKb.toFixed(1)}KB/帧)`;
    els.cLine2.textContent = `取图/提交    : getTex ${avgGt.toFixed(2)}/${maxGt.toFixed(1)} · submit ${avgSub.toFixed(2)}/${maxSub.toFixed(1)} ms`;
    els.cLine3.textContent = `等帧/合成器  : ${avgWait.toFixed(2)} / ${maxWait.toFixed(1)} ms`;

    const sp = this._lastSpike;
    if (sp.valid) {
      const ago = Math.max(0, (now - sp.atMs) / 1000).toFixed(1);
      els.spikeBox.style.color = "#fcd34d";
      els.spikeBox.textContent =
        `最近尖刺(${ago}s前) ${sp.gap.toFixed(1)}ms = 逻辑 ${sp.jsOther.toFixed(1)} + wb ${sp.writeBuf.toFixed(1)}(${sp.wbKB.toFixed(0)}KB) + getTex ${sp.getTex.toFixed(1)} + 等帧 ${sp.wait.toFixed(1)}`;
    } else {
      els.spikeBox.style.color = "#86efac";
      els.spikeBox.textContent = `最近 >${spikeThresh.toFixed(1)}ms 尖刺：0 次（主线程与队列零阻塞）`;
    }

    // GPU 各阶段进度条（仅改 width 和 textContent）
    if (hasGpuTs) {
      els.gpuTotal.textContent = `全项 ${gpuSum.toFixed(2)}ms · 稳态 ${gpuNoShadow.toFixed(2)}ms`;
      for (let i = 0; i < 4; i++) {
        const pct = Math.min(100, Math.round((gValsMs[i] / Math.max(gpuSum, 0.01)) * 100));
        els.gBars[i].style.width = pct + "%";
        els.gVals[i].textContent = `${gValsMs[i].toFixed(2)}ms (${pct}%)`;
        const hi = i === topIdx;
        els.gNames[i].style.color = hi ? "#fde68a" : "#cbd5e1";
        els.gNames[i].style.fontWeight = hi ? "700" : "400";
        els.gVals[i].style.color = hi ? "#fde68a" : "#cbd5e1";
      }
    } else {
      els.gpuTotal.textContent = "未启用 timestamp-query";
      for (let i = 0; i < 4; i++) {
        els.gBars[i].style.width = "0%";
        els.gVals[i].textContent = "--";
      }
    }

    // 底部引擎规格与原生特性栏
    const pacer = st.pacer || {};
    const feat = st.features || {};
    const res = st.res || [0, 0];
    const maxQ = st.maxQueuedFrames || 0;
    const fTags = [
      feat.hiz ? "Hi-Z" : "",
      feat.clipDist ? "ClipDist" : "",
      feat.f16 ? "F16加速" : (feat.f16Supported ? "F16未启" : ""),
      st.hasTimestampQuery ? "TS-Query" : "",
    ].filter(Boolean).join(" · ") || "基础核心";
    const trisW = st.gltfTriangles ? (st.gltfTriangles / 10000).toFixed(1) + "万面" : "--";
    els.sLine0.textContent = `${st.gpuName || "WebGPU"} · ${res[0]}×${res[1]} · ${(st.presetId || "").toUpperCase()} · ${st.msaaSamples || 1}×MSAA · CSM ${st.shadowSize || 0}`;
    els.sLine1.textContent = `在途 ${pacer.inFlight || 0}/${maxQ || "∞"} · Calls ${st.drawCalls || "--"} · ${trisW} · Pipes ${st.specPipes || 0} · Bundles ${st.bundles || 0}`;
    els.sLine2.textContent = `WebGPU 特性: ${fTags}`;

    this._drawSparkline(medGap);

    if (!this._lastExportHint) {
      this._lastReportText =
        `[APEIRON-WGPU 性能诊断快照 · 近${n}帧]\n` +
        `结论: ${verdict}\n` +
        `建议: ${advice}\n` +
        `帧节拍: ${fps.toFixed(0)} FPS | avg ${avgGap.toFixed(1)} / med ${medGap.toFixed(1)} / p99 ${p99Gap.toFixed(1)} ms (${ratio.toFixed(2)}x) | 近5秒>${spikeThresh.toFixed(1)}ms: ${spikes5s}次\n` +
        `CPU拆解(均/峰ms): 逻辑 ${avgJsO.toFixed(2)}/${maxJsO.toFixed(1)} | writeBuf ${avgWb.toFixed(2)}/${maxWb.toFixed(1)} (${avgCalls.toFixed(1)}次, ${avgKb.toFixed(1)}KB/帧) | getTex ${avgGt.toFixed(2)}/${maxGt.toFixed(1)} | submit ${avgSub.toFixed(2)}/${maxSub.toFixed(1)} | 等帧 ${avgWait.toFixed(2)}/${maxWait.toFixed(1)}\n` +
        (sp.valid ? `最近尖刺: ${sp.gap.toFixed(1)}ms (逻辑 ${sp.jsOther.toFixed(1)} + wb ${sp.writeBuf.toFixed(1)} + getTex ${sp.getTex.toFixed(1)} + 等帧 ${sp.wait.toFixed(1)})\n` : "") +
        `GPU耗时(ms): 全项 ${gpuSum.toFixed(2)} | 稳态 ${gpuNoShadow.toFixed(2)} | shadow ${gValsMs[2].toFixed(2)} | preGtao ${gValsMs[3].toFixed(2)} | pbrSsr ${gValsMs[0].toFixed(2)} | fogPost ${gValsMs[1].toFixed(2)}\n` +
        `规格: ${st.gpuName || "WebGPU"} | ${res[0]}x${res[1]} | ${st.presetId || ""} | MSAA ${st.msaaSamples || 1}x | CSM ${st.shadowSize || 0} | Pipes ${st.specPipes || 0} | Bundles ${st.bundles || 0} | 在途 ${pacer.inFlight || 0}/${maxQ} | 特性: ${fTags}`;
    }
  }

  _drawSparkline(medGap) {
    const ctx = this._ctx2d;
    const cv = this._canvas;
    if (!ctx || !cv) return;
    const w = cv.width, h = cv.height;
    ctx.clearRect(0, 0, w, h);

    const bars = Math.min(this._count, 80);
    if (bars <= 0) return;
    const spikeThresh = this._getSpikeThreshMs(medGap);
    const scaleMax = Math.max(12.0, medGap * 3.0);
    const barW = w / 80;

    const y8 = h - (spikeThresh / scaleMax) * (h - 4) - 2;
    ctx.strokeStyle = "rgba(248,113,113,0.45)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y8);
    ctx.lineTo(w, y8);
    ctx.stroke();

    const redlineMs = Math.max(medGap * 1.5, CONST_FLOOR_MS);
    const yConst = h - (redlineMs / scaleMax) * (h - 4) - 2;
    ctx.strokeStyle = "rgba(250,204,21,0.45)";
    ctx.beginPath();
    ctx.moveTo(0, yConst);
    ctx.lineTo(w, yConst);
    ctx.stroke();

    const start = (this._idx - bars + RING_CAP) % RING_CAP;
    for (let k = 0; k < bars; k++) {
      const v = this._rGap[(start + k) % RING_CAP];
      const bh = Math.max(2, Math.min(h - 2, (v / scaleMax) * (h - 4)));
      ctx.fillStyle = v > spikeThresh ? "#f87171" : (v > redlineMs ? "#fbbf24" : "#38bdf8");
      ctx.fillRect((80 - bars + k) * barW, h - bh, Math.max(1.5, barW - 1), bh);
    }
  }
}
