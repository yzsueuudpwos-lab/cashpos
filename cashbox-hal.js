/* 宇智速・夜市點餐自動找零系統｜硬體抽象層 (CashboxHAL) + Web Audio 離線音效 */
(function (W) {
  'use strict';

  /* --- 1. Web Audio API 離線合成音效（零外部檔案） --- */
  class CashboxAudio {
    constructor() {
      this.ctx = null;
      this.enabled = true;
    }
    _ensure() {
      if (!this.enabled) return null;
      try {
        const AC = W.AudioContext || W.webkitAudioContext;
        if (!AC) return null;
        if (!this.ctx) this.ctx = new AC();
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return this.ctx;
      } catch (e) {
        return null;
      }
    }
    playCoinIn() {
      const ctx = this._ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      [1560, 2340].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + i * 0.045);
        gain.gain.setValueAtTime(0.14, now + i * 0.045);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.045 + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.045);
        osc.stop(now + i * 0.045 + 0.17);
      });
    }
    playBillIn() {
      const ctx = this._ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.12);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.17);
    }
    playDispenseStep(isBill) {
      const ctx = this._ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isBill ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(isBill ? 520 : 1980, now);
      osc.frequency.exponentialRampToValueAtTime(isBill ? 310 : 2640, now + 0.09);
      gain.gain.setValueAtTime(isBill ? 0.07 : 0.13, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    }
    playSuccess() {
      const ctx = this._ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + i * 0.07);
        gain.gain.setValueAtTime(0.12, now + i * 0.07);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.07);
        osc.stop(now + i * 0.07 + 0.24);
      });
    }
    playError() {
      const ctx = this._ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      [220, 180].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, now + i * 0.12);
        gain.gain.setValueAtTime(0.1, now + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.12 + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.12);
        osc.stop(now + i * 0.12 + 0.15);
      });
    }
  }

  /* --- 2. 最佳找零演算法（考慮機內真實庫存與標準/旗艦機型） --- */
  function getAllowedDenoms(machineTier) {
    return machineTier === 'flagship' ? [100, 50, 10, 5, 1] : [50, 10, 5, 1];
  }

  function calculateOptimalChange(changeDue, inventory, machineTier) {
    const due = Math.max(0, Math.round(Number(changeDue) || 0));
    const denoms = getAllowedDenoms(machineTier);
    if (due === 0) {
      return { ok: true, breakdown: {}, totalCoins: 0, shortage: 0, usedFallback: false };
    }

    // First try standard greedy (largest denom first) for fast & natural result
    const greedy = {};
    let rem = due;
    for (const d of denoms) {
      const avail = Math.max(0, Math.floor(Number(inventory[d]) || 0));
      const take = Math.min(Math.floor(rem / d), avail);
      if (take > 0) {
        greedy[d] = take;
        rem -= take * d;
      }
    }

    // Check if any preferred denom was insufficient so we know whether fallback occurred
    const idealGreedy = {};
    let idealRem = due;
    for (const d of denoms) {
      const take = Math.floor(idealRem / d);
      if (take > 0) { idealGreedy[d] = take; idealRem -= take * d; }
    }

    if (rem === 0) {
      const usedFallback = denoms.some((d) => (greedy[d] || 0) !== (idealGreedy[d] || 0));
      const totalCoins = Object.values(greedy).reduce((a, b) => a + b, 0);
      return { ok: true, breakdown: greedy, totalCoins, shortage: 0, usedFallback };
    }

    // Exact bounded DP fallback (guarantees finding a valid combo if one exists, e.g. $60 with 3x$20 or when greedy dead-ends)
    if (due <= 5000) {
      const INF = 1e9;
      const dp = new Int32Array(due + 1);
      const prevAmt = new Int32Array(due + 1);
      const prevDenom = new Int32Array(due + 1);
      dp.fill(INF);
      dp[0] = 0;

      for (const d of denoms) {
        const avail = Math.min(Math.max(0, Math.floor(Number(inventory[d]) || 0)), Math.floor(due / d));
        // Binary splitting for fast bounded knapsack
        let k = 1;
        let left = avail;
        while (left > 0) {
          const take = Math.min(k, left);
          const val = take * d;
          for (let a = due; a >= val; a--) {
            if (dp[a - val] + take < dp[a]) {
              dp[a] = dp[a - val] + take;
              prevAmt[a] = a - val;
              prevDenom[a] = d;
            }
          }
          left -= take;
          k <<= 1;
        }
      }

      if (dp[due] < INF) {
        const breakdown = {};
        let cur = due;
        while (cur > 0) {
          const d = prevDenom[cur];
          const p = prevAmt[cur];
          const count = Math.round((cur - p) / d);
          breakdown[d] = (breakdown[d] || 0) + count;
          cur = p;
        }
        return { ok: true, breakdown, totalCoins: dp[due], shortage: 0, usedFallback: true };
      }
    }

    return {
      ok: false,
      breakdown: greedy,
      totalCoins: Object.values(greedy).reduce((a, b) => a + b, 0),
      shortage: rem,
      usedFallback: true
    };
  }

  /* --- 3. SimulationDriver（免費試用模擬模式） --- */
  class SimulationDriver {
    constructor(audio) {
      this.name = 'SimulationDriver';
      this.label = '模擬試用模式（無需外接硬體）';
      this.audio = audio;
    }
    async connect() { return { ok: true, message: '模擬找零機已就緒' }; }
    async disconnect() { return { ok: true }; }
    onInsert(denom) {
      if (denom >= 100) this.audio.playBillIn();
      else this.audio.playCoinIn();
    }
    async dispense(breakdown, onStep) {
      const denoms = Object.keys(breakdown).map(Number).sort((a, b) => b - a);
      for (const d of denoms) {
        const count = breakdown[d];
        if (!count) continue;
        this.audio.playDispenseStep(d >= 100);
        if (typeof onStep === 'function') onStep(d, count);
        await new Promise((r) => setTimeout(r, 220));
      }
      this.audio.playSuccess();
      return { ok: true };
    }
    async refund(amount) {
      this.audio.playDispenseStep(false);
      return { ok: true, refunded: amount };
    }
  }

  /* --- 4. UsbSerialDriver（預留：對接微勤電機 ESP32 控制器 / TOP TB74 / 616 / 12V 馬達） --- */
  class UsbSerialDriver {
    constructor(audio) {
      this.name = 'UsbSerialDriver';
      this.label = 'USB 硬體模式（微勤電機 ESP32 預留）';
      this.audio = audio;
      this.port = null;
      this.connected = false;
    }
    isSupported() {
      return Boolean((navigator && 'serial' in navigator) || (W.AndroidCashboxBridge));
    }
    async connect() {
      // Android APK USB OTG Bridge hook
      if (W.AndroidCashboxBridge && typeof W.AndroidCashboxBridge.connect === 'function') {
        const res = W.AndroidCashboxBridge.connect();
        this.connected = Boolean(res);
        return { ok: this.connected, message: this.connected ? 'Android USB OTG 已連線' : '找不到 USB 找零機' };
      }
      // Desktop / Android Chrome WebSerial hook
      if (navigator && 'serial' in navigator) {
        try {
          this.port = await navigator.serial.requestPort();
          await this.port.open({ baudRate: 115200 });
          this.connected = true;
          return { ok: true, message: 'WebSerial 硬體已連線 (115200 bps)' };
        } catch (e) {
          return { ok: false, message: '未選擇 USB 裝置或取消連線：' + (e && e.message ? e.message : e) };
        }
      }
      return { ok: false, message: '此瀏覽器不支援 WebSerial（請使用 Android APK 或桌機 Chrome），目前將維持模擬模式。' };
    }
    async disconnect() {
      try { if (this.port) await this.port.close(); } catch (e) {}
      this.port = null;
      this.connected = false;
      return { ok: true };
    }
    async sendCommand(cmdObj) {
      const line = JSON.stringify(cmdObj) + '\n';
      if (W.AndroidCashboxBridge && typeof W.AndroidCashboxBridge.send === 'function') {
        return W.AndroidCashboxBridge.send(line);
      }
      if (this.port && this.port.writable) {
        const writer = this.port.writable.getWriter();
        await writer.write(new TextEncoder().encode(line));
        writer.releaseLock();
        return true;
      }
      return false;
    }
    async dispense(breakdown, onStep) {
      // Protocol scaffold: {"cmd":"DISPENSE","breakdown":{"50":1,"10":2}}
      await this.sendCommand({ cmd: 'DISPENSE', breakdown });
      const denoms = Object.keys(breakdown).map(Number).sort((a, b) => b - a);
      for (const d of denoms) {
        if (!breakdown[d]) continue;
        this.audio.playDispenseStep(d >= 100);
        if (typeof onStep === 'function') onStep(d, breakdown[d]);
        await new Promise((r) => setTimeout(r, 200));
      }
      this.audio.playSuccess();
      return { ok: true };
    }
    async refund(amount) {
      await this.sendCommand({ cmd: 'REFUND', amount });
      return { ok: true, refunded: amount };
    }
  }

  W.CashboxHAL = {
    CashboxAudio,
    SimulationDriver,
    UsbSerialDriver,
    getAllowedDenoms,
    calculateOptimalChange
  };
})(window);
