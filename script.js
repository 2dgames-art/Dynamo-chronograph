(() => {
  "use strict";

  // =========================================================================
  // CONSTANTS & PALETTE
  // =========================================================================
  const TWO_PI = Math.PI * 2;
  const HALF_PI = Math.PI / 2;

  const COLORS = {
    bgDeep: "#070d16",
    enamelDark: "#0b1423",
    enamelMid: "#132238",
    brassBright: "#f6dba0",
    brass: "#d4ad5f",
    brassMid: "#9f7835",
    brassDark: "#533b18",
    copper: "#d67a45",
    cyan: "#52e5ff",
    cyanGlow: "#9df2ff",
    cyanDeep: "#138eb8",
    ruby: "#ff5a52",
    rubyDeep: "#a3221f",
    emerald: "#44e6a3",
    amber: "#ffb948",
    ivory: "#f4efe3",
    muted: "#8ea0b7",
  };

  const STORAGE_KEY = "g1301_dynamo_chronograph_v1";

  const CFG = {
    arenaNormRadius: 1,
    playerRadius: 14,
    playerMaxHp: 4,
    playerAccel: 2600,
    playerMaxSpeed: 295,
    playerDrag: 9.2,
    dashSpeed: 860,
    dashDuration: 0.165,
    dashGrace: 0.085,
    dashCharges: 2,
    dashCooldown: 1.15,
    pulseMinCharge: 50,
    comboDuration: 5.2,
    sprintDuration: 60,
    timeHoldScale: 0.2,
    timeMoveScale: 1.0,
    sweepBaseSpeed: TWO_PI / 9.5, // ~9.5s full revolution at 1.0x time
    syncArcSpan: 0.56, // radians (~32 deg)
  };

  // =========================================================================
  // UTILITY MATH
  // =========================================================================
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const dist = (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1);
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const randInt = (lo, hi) => Math.floor(rand(lo, hi + 1));

  function normalizeAngle(a) {
    a %= TWO_PI;
    return a < 0 ? a + TWO_PI : a;
  }

  function angleDiff(a, b) {
    let d = normalizeAngle(b - a);
    if (d > Math.PI) d -= TWO_PI;
    return d;
  }

  function angleInArc(angle, start, span) {
    const rel = normalizeAngle(angle - start);
    return rel <= span;
  }

  function pointToSegmentDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function buildLightningPoints(x1, y1, x2, y2, displace, depth) {
    let pts = [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ];
    let d = displace;
    for (let i = 0; i < depth; i++) {
      const next = [pts[0]];
      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j];
        const b = pts[j + 1];
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const offset = (Math.random() * 2 - 1) * d;
        next.push({ x: mx - (dy / len) * offset, y: my + (dx / len) * offset });
        next.push(b);
      }
      pts = next;
      d *= 0.52;
    }
    return pts;
  }

  // =========================================================================
  // PERSISTENCE
  // =========================================================================
  function loadRecords() {
    const fallback = {
      calibration: { score: 0, wave: 1 },
      sprint: { score: 0, syncs: 0 },
    };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        calibration: {
          score: Number(parsed?.calibration?.score) || 0,
          wave: Math.max(1, Number(parsed?.calibration?.wave) || 1),
        },
        sprint: {
          score: Number(parsed?.sprint?.score) || 0,
          syncs: Math.max(0, Number(parsed?.sprint?.syncs) || 0),
        },
      };
    } catch {
      return fallback;
    }
  }

  function saveRecords(records) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    } catch {
      // Ignore storage quota / private mode issues
    }
  }

  // =========================================================================
  // PROCEDURAL WEB AUDIO ENGINE
  // =========================================================================
  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.filter = null;
      this.noiseBuf = null;
      this.muted = false;
      this.tickParity = false;
    }

    unlock() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.filter = this.ctx.createBiquadFilter();
        this.filter.type = "lowpass";
        this.filter.frequency.value = 14000;
        this.filter.Q.value = 0.7;

        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.42;

        this.filter.connect(this.master);
        this.master.connect(this.ctx.destination);
        this.noiseBuf = this._createNoiseBuffer();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
    }

    _createNoiseBuffer() {
      const length = this.ctx.sampleRate * 0.6;
      const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      return buffer;
    }

    setMuted(flag) {
      this.muted = Boolean(flag);
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(this.muted ? 0 : 0.42, this.ctx.currentTime, 0.025);
      }
    }

    updateTimeScale(scale) {
      if (!this.filter || !this.ctx) return;
      const cutoff = lerp(1800, 15000, clamp((scale - 0.18) / 0.85, 0, 1));
      this.filter.frequency.setTargetAtTime(cutoff, this.ctx.currentTime, 0.06);
    }

    playTick(accent = false) {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      this.tickParity = !this.tickParity;

      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "triangle";
      const baseFreq = accent ? 2150 : this.tickParity ? 1720 : 1480;
      osc.frequency.setValueAtTime(baseFreq, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.42, now + 0.022);

      gain.gain.setValueAtTime(accent ? 0.14 : 0.065, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);

      osc.connect(gain);
      gain.connect(this.filter);
      osc.start(now);
      osc.stop(now + 0.036);
    }

    playDash() {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;

      // Magnetic snap noise burst
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(1600, now);
      bp.frequency.exponentialRampToValueAtTime(420, now + 0.14);
      bp.Q.value = 1.6;
      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.24, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      src.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.filter);
      src.start(now);
      src.stop(now + 0.16);

      // Coil sweep
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(98, now + 0.13);
      g.gain.setValueAtTime(0.11, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(g);
      g.connect(this.filter);
      osc.start(now);
      osc.stop(now + 0.15);
    }

    playSlice(combo = 1) {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const pitchBoost = Math.min(combo, 12) * 32;

      const osc = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const g = this.ctx.createGain();

      osc.type = "triangle";
      osc.frequency.setValueAtTime(560 + pitchBoost, now);
      osc.frequency.exponentialRampToValueAtTime(190 + pitchBoost * 0.3, now + 0.12);

      osc2.type = "sine";
      osc2.frequency.setValueAtTime(1180 + pitchBoost * 1.4, now);
      osc2.frequency.exponentialRampToValueAtTime(640 + pitchBoost, now + 0.09);

      g.gain.setValueAtTime(0.2, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

      osc.connect(g);
      osc2.connect(g);
      g.connect(this.filter);
      osc.start(now);
      osc2.start(now);
      osc.stop(now + 0.16);
      osc2.stop(now + 0.11);
    }

    playDeflect() {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(980, now);
      osc.frequency.exponentialRampToValueAtTime(1880, now + 0.08);
      g.gain.setValueAtTime(0.18, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(g);
      g.connect(this.filter);
      osc.start(now);
      osc.stop(now + 0.13);
    }

    playPulse(overclock = false) {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;

      // Inductive bass boom
      const sub = this.ctx.createOscillator();
      const subG = this.ctx.createGain();
      sub.type = "sine";
      sub.frequency.setValueAtTime(overclock ? 165 : 135, now);
      sub.frequency.exponentialRampToValueAtTime(34, now + 0.42);
      subG.gain.setValueAtTime(overclock ? 0.48 : 0.36, now);
      subG.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
      sub.connect(subG);
      subG.connect(this.filter);
      sub.start(now);
      sub.stop(now + 0.48);

      // Harmonic brass bell ring
      const freqs = overclock ? [523.25, 659.25, 783.99, 1046.5] : [440, 659.25, 880];
      freqs.forEach((f, idx) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(f, now + idx * 0.025);
        g.gain.setValueAtTime(0.095, now + idx * 0.025);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.52 + idx * 0.05);
        osc.connect(g);
        g.connect(this.filter);
        osc.start(now + idx * 0.025);
        osc.stop(now + 0.62 + idx * 0.05);
      });
    }

    playSync() {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const notes = [587.33, 880, 1174.66]; // D5 - A5 - D6 horological chime
      notes.forEach((f, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sine";
        const t = now + i * 0.055;
        osc.frequency.setValueAtTime(f, t);
        g.gain.setValueAtTime(0.18, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.48);
        osc.connect(g);
        g.connect(this.filter);
        osc.start(t);
        osc.stop(t + 0.5);
      });
    }

    playWaveClear() {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const notes = [392.0, 493.88, 587.33, 783.99];
      notes.forEach((f, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "triangle";
        const t = now + i * 0.07;
        osc.frequency.setValueAtTime(f, t);
        g.gain.setValueAtTime(0.12, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
        osc.connect(g);
        g.connect(this.filter);
        osc.start(t);
        osc.stop(t + 0.58);
      });
    }

    playPickup(isRepair = false) {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      if (isRepair) {
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.setValueAtTime(780, now + 0.07);
        osc.frequency.setValueAtTime(1040, now + 0.14);
        g.gain.setValueAtTime(0.16, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
        osc.connect(g);
        g.connect(this.filter);
        osc.start(now);
        osc.stop(now + 0.32);
      } else {
        osc.frequency.setValueAtTime(rand(820, 1080), now);
        osc.frequency.exponentialRampToValueAtTime(rand(1280, 1520), now + 0.06);
        g.gain.setValueAtTime(0.08, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
        osc.connect(g);
        g.connect(this.filter);
        osc.start(now);
        osc.stop(now + 0.08);
      }
    }

    playDamage() {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(180, now);
      osc.frequency.exponentialRampToValueAtTime(48, now + 0.28);
      g.gain.setValueAtTime(0.3, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.connect(g);
      g.connect(this.filter);
      osc.start(now);
      osc.stop(now + 0.32);

      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const lp = this.ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 900;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.24, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      src.connect(lp);
      lp.connect(ng);
      ng.connect(this.filter);
      src.start(now);
      src.stop(now + 0.24);
    }

    playGameOver() {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const notes = [392.0, 349.23, 293.66, 220.0];
      notes.forEach((f, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "triangle";
        const t = now + i * 0.14;
        osc.frequency.setValueAtTime(f, t);
        g.gain.setValueAtTime(0.15, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
        osc.connect(g);
        g.connect(this.filter);
        osc.start(t);
        osc.stop(t + 0.6);
      });
    }
  }

  // =========================================================================
  // DRAWING HELPERS (GEARS, DIAL CACHE, SUBDIALS)
  // =========================================================================
  function drawGearShape(ctx, teeth, outerR, innerR, holeR) {
    ctx.beginPath();
    const step = TWO_PI / teeth;
    for (let i = 0; i < teeth; i++) {
      const a0 = i * step;
      const a1 = a0 + step * 0.2;
      const a2 = a0 + step * 0.34;
      const a3 = a0 + step * 0.66;
      const a4 = a0 + step * 0.8;
      if (i === 0) {
        ctx.moveTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
      } else {
        ctx.lineTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
      }
      ctx.lineTo(Math.cos(a1) * innerR, Math.sin(a1) * innerR);
      ctx.lineTo(Math.cos(a2) * outerR, Math.sin(a2) * outerR);
      ctx.lineTo(Math.cos(a3) * outerR, Math.sin(a3) * outerR);
      ctx.lineTo(Math.cos(a4) * innerR, Math.sin(a4) * innerR);
    }
    ctx.closePath();
    if (holeR > 0) {
      ctx.moveTo(holeR, 0);
      ctx.arc(0, 0, holeR, 0, TWO_PI, true);
    }
  }

  function createDialCache(radius, dpr) {
    const pad = Math.ceil(radius * 0.24);
    const size = Math.ceil((radius + pad) * 2);
    const c = document.createElement("canvas");
    c.width = Math.ceil(size * dpr);
    c.height = Math.ceil(size * dpr);
    const ctx = c.getContext("2d");
    ctx.scale(dpr, dpr);

    const cx = size / 2;
    const cy = size / 2;
    const r = radius;
    const bezelOut = r * 1.115;
    const bezelIn = r * 1.015;

    ctx.save();
    ctx.translate(cx, cy);

    // Outer ambient drop shadow
    ctx.beginPath();
    ctx.arc(0, 6, bezelOut * 1.03, 0, TWO_PI);
    const shadowGrad = ctx.createRadialGradient(0, 6, r * 0.8, 0, 6, bezelOut * 1.07);
    shadowGrad.addColorStop(0, "rgba(0,0,0,0.68)");
    shadowGrad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = shadowGrad;
    ctx.fill();

    // Brushed outer brass lugs at diagonals (subtle chronograph casing feel)
    [0.72, Math.PI - 0.72, Math.PI + 0.72, TWO_PI - 0.72].forEach((ang) => {
      ctx.save();
      ctx.rotate(ang);
      const lugGrad = ctx.createLinearGradient(bezelOut * 0.96, -12, bezelOut * 1.09, 12);
      lugGrad.addColorStop(0, "#755524");
      lugGrad.addColorStop(0.5, "#e6c373");
      lugGrad.addColorStop(1, "#5c4119");
      ctx.fillStyle = lugGrad;
      ctx.beginPath();
      ctx.roundRect(bezelOut * 0.93, -12, r * 0.12, 24, 5);
      ctx.fill();
      ctx.strokeStyle = "rgba(30,20,6,0.7)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    });

    // Main outer brass bezel
    const bezelGrad = ctx.createLinearGradient(-bezelOut, -bezelOut, bezelOut, bezelOut);
    bezelGrad.addColorStop(0, "#f9e3ad");
    bezelGrad.addColorStop(0.24, "#c59a47");
    bezelGrad.addColorStop(0.5, "#6e501f");
    bezelGrad.addColorStop(0.76, "#e8c473");
    bezelGrad.addColorStop(1, "#4d3613");
    ctx.beginPath();
    ctx.arc(0, 0, bezelOut, 0, TWO_PI);
    ctx.fillStyle = bezelGrad;
    ctx.fill();

    // Knurled bezel coin-edge ridges
    ctx.save();
    ctx.strokeStyle = "rgba(36, 24, 7, 0.4)";
    ctx.lineWidth = Math.max(1, r * 0.004);
    for (let i = 0; i < 120; i++) {
      const a = (i / 120) * TWO_PI;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (bezelOut * 0.955), Math.sin(a) * (bezelOut * 0.955));
      ctx.lineTo(Math.cos(a) * bezelOut, Math.sin(a) * bezelOut);
      ctx.stroke();
    }
    ctx.restore();

    // Inner recessed bezel lip
    const lipGrad = ctx.createLinearGradient(bezelIn, bezelIn, -bezelIn, -bezelIn);
    lipGrad.addColorStop(0, "#f6dba0");
    lipGrad.addColorStop(0.5, "#62471c");
    lipGrad.addColorStop(1, "#d9b465");
    ctx.beginPath();
    ctx.arc(0, 0, bezelIn * 1.035, 0, TWO_PI);
    ctx.fillStyle = lipGrad;
    ctx.fill();

    // Enameled deep navy-slate dial face
    const faceGrad = ctx.createRadialGradient(-r * 0.22, -r * 0.25, r * 0.08, 0, 0, r * 1.02);
    faceGrad.addColorStop(0, "#1c3150");
    faceGrad.addColorStop(0.42, "#112036");
    faceGrad.addColorStop(0.84, "#0a1322");
    faceGrad.addColorStop(1, "#060b14");
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.015, 0, TWO_PI);
    ctx.fillStyle = faceGrad;
    ctx.fill();

    // Subtle guilloché radial sunburst rays
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TWO_PI);
    ctx.clip();

    ctx.strokeStyle = "rgba(180, 205, 235, 0.028)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * TWO_PI;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      ctx.stroke();
    }

    // Concentric machined track hairlines
    const rings = [0.28, 0.56, 0.78, 0.87, 0.945, 0.992];
    rings.forEach((frac, idx) => {
      ctx.beginPath();
      ctx.arc(0, 0, r * frac, 0, TWO_PI);
      ctx.strokeStyle =
        idx === 4 || idx === 5
          ? "rgba(212, 173, 95, 0.26)"
          : "rgba(130, 170, 215, 0.08)";
      ctx.lineWidth = idx === 5 ? 1.5 : 1;
      ctx.stroke();
    });

    // Subtle crosshair axis lines
    ctx.strokeStyle = "rgba(212, 173, 95, 0.08)";
    ctx.beginPath();
    ctx.moveTo(-r * 0.88, 0);
    ctx.lineTo(r * 0.88, 0);
    ctx.moveTo(0, -r * 0.88);
    ctx.lineTo(0, r * 0.88);
    ctx.stroke();

    // Tachymeter / sub-second outer ticks
    for (let i = 0; i < 120; i++) {
      const a = (i / 120) * TWO_PI - HALF_PI;
      const isHour = i % 10 === 0;
      const isFive = i % 2 === 0;
      const rOut = r * 0.985;
      const rIn = isHour ? r * 0.905 : isFive ? r * 0.935 : r * 0.96;

      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * rIn, Math.sin(a) * rIn);
      ctx.lineTo(Math.cos(a) * rOut, Math.sin(a) * rOut);
      ctx.strokeStyle = isHour
        ? "rgba(246, 219, 160, 0.9)"
        : isFive
          ? "rgba(212, 173, 95, 0.55)"
          : "rgba(160, 185, 215, 0.28)";
      ctx.lineWidth = isHour ? Math.max(2, r * 0.0085) : isFive ? Math.max(1.2, r * 0.004) : 1;
      ctx.stroke();
    }

    // Crisp Chronograph Arabic Numeral Indices (05..60)
    const numFontSize = Math.max(10, Math.round(r * 0.056));
    ctx.font = `700 ${numFontSize}px "Consolas", "Courier New", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 1; i <= 12; i++) {
      const a = (i / 12) * TWO_PI - HALF_PI;
      const tr = r * 0.835;
      const tx = Math.cos(a) * tr;
      const ty = Math.sin(a) * tr;
      const label = i === 12 ? "60" : String(i * 5).padStart(2, "0");
      ctx.fillStyle = i % 3 === 0 ? "rgba(246, 219, 160, 0.92)" : "rgba(218, 224, 232, 0.62)";
      ctx.fillText(label, tx, ty);
    }

    // Recessed sub-dial bezels (Left: COIL, Right: TIME)
    const subR = r * 0.165;
    const subOffset = r * 0.43;
    const subDials = [
      { x: -subOffset, y: r * 0.05, title: "COIL" },
      { x: subOffset, y: r * 0.05, title: "TIME" },
    ];
    subDials.forEach((sd) => {
      const sg = ctx.createRadialGradient(sd.x, sd.y, subR * 0.2, sd.x, sd.y, subR);
      sg.addColorStop(0, "rgba(7, 13, 24, 0.66)");
      sg.addColorStop(1, "rgba(18, 32, 52, 0.35)");
      ctx.beginPath();
      ctx.arc(sd.x, sd.y, subR, 0, TWO_PI);
      ctx.fillStyle = sg;
      ctx.fill();
      ctx.strokeStyle = "rgba(212, 173, 95, 0.3)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      for (let t = 0; t <= 8; t++) {
        const a = Math.PI * 0.78 + (t / 8) * Math.PI * 1.44;
        ctx.beginPath();
        ctx.moveTo(sd.x + Math.cos(a) * subR * 0.76, sd.y + Math.sin(a) * subR * 0.76);
        ctx.lineTo(sd.x + Math.cos(a) * subR * 0.92, sd.y + Math.sin(a) * subR * 0.92);
        ctx.strokeStyle = t >= 6 ? "rgba(82, 229, 255, 0.52)" : "rgba(212, 173, 95, 0.42)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      ctx.font = `700 ${Math.max(8, Math.round(r * 0.032))}px "Consolas", monospace`;
      ctx.fillStyle = "rgba(212, 173, 95, 0.58)";
      ctx.fillText(sd.title, sd.x, sd.y + subR * 0.48);
    });

    // Engraved Dial Branding
    ctx.font = `700 ${Math.max(10, Math.round(r * 0.048))}px "Palatino Linotype", Georgia, serif`;
    ctx.fillStyle = "rgba(246, 219, 160, 0.36)";
    ctx.fillText("G1301", 0, -r * 0.36);

    ctx.font = `600 ${Math.max(8, Math.round(r * 0.025))}px "Consolas", monospace`;
    ctx.fillStyle = "rgba(180, 200, 224, 0.3)";
    ctx.fillText("DYNAMO CHRONOGRAPH", 0, -r * 0.3);
    ctx.fillText("SWISS LAB · 1301-D", 0, r * 0.46);

    // Subtle glass sheen from top-left
    const sheen = ctx.createRadialGradient(-r * 0.36, -r * 0.38, r * 0.05, -r * 0.25, -r * 0.25, r * 1.15);
    sheen.addColorStop(0, "rgba(210, 232, 255, 0.075)");
    sheen.addColorStop(0.55, "rgba(210, 232, 255, 0.015)");
    sheen.addColorStop(1, "rgba(0, 0, 0, 0.2)");
    ctx.fillStyle = sheen;
    ctx.fillRect(-r, -r, r * 2, r * 2);

    ctx.restore();

    // Inner cardinal brass screws on bezel
    [0, HALF_PI, Math.PI, Math.PI * 1.5].forEach((a) => {
      const sx = Math.cos(a) * (r * 1.064);
      const sy = Math.sin(a) * (r * 1.064);
      const sr = Math.max(3, r * 0.015);
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, TWO_PI);
      const scg = ctx.createRadialGradient(sx - sr * 0.3, sy - sr * 0.3, sr * 0.1, sx, sy, sr);
      scg.addColorStop(0, "#fff0c4");
      scg.addColorStop(0.65, "#9c7534");
      scg.addColorStop(1, "#443011");
      ctx.fillStyle = scg;
      ctx.fill();
      ctx.strokeStyle = "rgba(35, 22, 6, 0.72)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sx - sr * 0.6, sy - sr * 0.35);
      ctx.lineTo(sx + sr * 0.6, sy + sr * 0.35);
      ctx.stroke();
    });

    ctx.restore();
    return { canvas: c, size, radius: r };
  }

  // =========================================================================
  // HYDROELECTRIC TURBINE PIT BACKGROUND CACHE (OFFSCREEN)
  // =========================================================================
  function createHydroPitCache(width, height, cx, cy, arenaR, dpr) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.ceil(width * dpr));
    c.height = Math.max(1, Math.ceil(height * dpr));
    const ctx = c.getContext("2d");
    ctx.scale(dpr, dpr);

    // 1. Deep subterranean concrete & steel pit base
    const bgGrad = ctx.createRadialGradient(cx, cy, arenaR * 0.4, cx, cy, Math.max(width, height) * 0.78);
    bgGrad.addColorStop(0, "#102033");
    bgGrad.addColorStop(0.5, "#08121e");
    bgGrad.addColorStop(1, "#03070d");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Subtle concrete wall panel grid & rivets
    const panel = Math.max(48, Math.round(arenaR * 0.24));
    ctx.strokeStyle = "rgba(110, 145, 185, 0.065)";
    ctx.lineWidth = 1;
    for (let x = 0; x < width; x += panel) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y < height; y += panel) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // 2. Vertical Water Channels (left & right aqueducts) + lower tailrace
    const chW = Math.max(54, arenaR * 0.28);
    const chOffset = Math.max(arenaR * 1.24, Math.min(width * 0.36, arenaR * 1.55));
    const leftChX = cx - chOffset - chW * 0.5;
    const rightChX = cx + chOffset - chW * 0.5;

    const drawWaterChannel = (x, y, w, h, vertical = true) => {
      // Concrete curb wall
      ctx.fillStyle = "#162230";
      ctx.fillRect(x - 8, y - (vertical ? 0 : 8), w + 16, h + (vertical ? 0 : 16));

      // Deep submerged water trough
      const wg = vertical
        ? ctx.createLinearGradient(x, 0, x + w, 0)
        : ctx.createLinearGradient(0, y, 0, y + h);
      wg.addColorStop(0, "#051929");
      wg.addColorStop(0.28, "#0c3c5c");
      wg.addColorStop(0.5, "#155a80");
      wg.addColorStop(0.72, "#0c3c5c");
      wg.addColorStop(1, "#051929");
      ctx.fillStyle = wg;
      ctx.fillRect(x, y, w, h);

      // Inner ledge highlight
      ctx.strokeStyle = "rgba(82, 229, 255, 0.28)";
      ctx.lineWidth = 1.5;
      if (vertical) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + h);
        ctx.moveTo(x + w, y);
        ctx.lineTo(x + w, y + h);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y);
        ctx.moveTo(x, y + h);
        ctx.lineTo(x + w, y + h);
        ctx.stroke();
      }

      // Outer curb hazard ticks
      ctx.fillStyle = "rgba(212, 173, 95, 0.26)";
      if (vertical) {
        for (let ty = 12; ty < h; ty += 36) {
          ctx.fillRect(x - 6, y + ty, 4, 14);
          ctx.fillRect(x + w + 2, y + ty, 4, 14);
        }
      }
    };

    if (leftChX > 8) drawWaterChannel(leftChX, 0, chW, height, true);
    if (rightChX + chW < width - 8) drawWaterChannel(rightChX, 0, chW, height, true);

    // Lower cross-tailrace water channel beneath the arena
    const tailH = Math.max(40, arenaR * 0.19);
    const tailY = cy + arenaR * 1.12;
    if (tailY < height - 8) {
      drawWaterChannel(0, tailY, width, tailH, false);
    }

    // 3. Diagonal Heavy Penstock Intake Pipes feeding toward the central pit
    const drawPipe = (x1, y1, x2, y2, thickness) => {
      ctx.save();
      ctx.lineCap = "round";
      ctx.strokeStyle = "#080f18";
      ctx.lineWidth = thickness + 6;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      const pg = ctx.createLinearGradient(x1, y1 - thickness * 0.5, x1, y1 + thickness * 0.5);
      pg.addColorStop(0, "#4c6278");
      pg.addColorStop(0.35, "#263646");
      pg.addColorStop(0.75, "#15202b");
      pg.addColorStop(1, "#334659");
      ctx.strokeStyle = pg;
      ctx.lineWidth = thickness;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // Bolted steel flanges along the pipe
      const ang = Math.atan2(y2 - y1, x2 - x1);
      [0.25, 0.52, 0.78].forEach((t) => {
        const fx = lerp(x1, x2, t);
        const fy = lerp(y1, y2, t);
        ctx.save();
        ctx.translate(fx, fy);
        ctx.rotate(ang);
        ctx.fillStyle = "#485d73";
        ctx.fillRect(-4, -thickness * 0.62, 8, thickness * 1.24);
        ctx.strokeStyle = "#121b24";
        ctx.lineWidth = 1;
        ctx.strokeRect(-4, -thickness * 0.62, 8, thickness * 1.24);
        ctx.restore();
      });
      ctx.restore();
    };

    drawPipe(0, cy - arenaR * 0.62, cx - arenaR * 0.92, cy - arenaR * 0.25, Math.max(18, arenaR * 0.095));
    drawPipe(width, cy - arenaR * 0.62, cx + arenaR * 0.92, cy - arenaR * 0.25, Math.max(18, arenaR * 0.095));
    drawPipe(0, cy + arenaR * 0.45, cx - arenaR * 0.96, cy + arenaR * 0.18, Math.max(14, arenaR * 0.075));
    drawPipe(width, cy + arenaR * 0.45, cx + arenaR * 0.96, cy + arenaR * 0.18, Math.max(14, arenaR * 0.075));

    // 4. Recessed Twin Turbine Bay Housings (static outer steel rings)
    const turbR = Math.max(40, arenaR * 0.27);
    const turbOffsetX = chOffset;
    const turbPositions = [
      { x: cx - turbOffsetX, y: cy },
      { x: cx + turbOffsetX, y: cy },
    ];
    turbPositions.forEach((tp) => {
      if (tp.x - turbR < -20 || tp.x + turbR > width + 20) return;
      ctx.save();
      ctx.translate(tp.x, tp.y);
      ctx.beginPath();
      ctx.arc(0, 0, turbR + 10, 0, TWO_PI);
      ctx.fillStyle = "#131e2c";
      ctx.fill();
      ctx.strokeStyle = "#566a7f";
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, turbR, 0, TWO_PI);
      ctx.fillStyle = "#061d2e";
      ctx.fill();
      ctx.strokeStyle = "rgba(82, 229, 255, 0.32)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Housing bolt circle
      ctx.fillStyle = "#a88b52";
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TWO_PI;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * (turbR + 5), Math.sin(a) * (turbR + 5), 2.1, 0, TWO_PI);
        ctx.fill();
      }
      ctx.restore();
    });

    // 5. Metal Catwalk Platforms & Brass Safety Railings
    const drawCatwalk = (x, y, w, h) => {
      ctx.save();
      // Drop shadow onto water/pit
      ctx.fillStyle = "rgba(0, 0, 0, 0.52)";
      ctx.fillRect(x, y + 6, w, h);

      // Steel deck
      ctx.fillStyle = "#1d2938";
      ctx.fillRect(x, y, w, h);

      // Diamond grate cross-hatch pattern
      ctx.strokeStyle = "rgba(140, 170, 200, 0.14)";
      ctx.lineWidth = 1;
      for (let gx = x; gx < x + w; gx += 12) {
        ctx.beginPath();
        ctx.moveTo(gx, y);
        ctx.lineTo(Math.min(x + w, gx + h), y + h);
        ctx.stroke();
      }

      // Yellow-brass industrial safety railings (top & bottom edges)
      ctx.strokeStyle = "rgba(212, 173, 95, 0.65)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y + 2);
      ctx.lineTo(x + w, y + 2);
      ctx.moveTo(x, y + h - 2);
      ctx.lineTo(x + w, y + h - 2);
      ctx.stroke();

      // Railing posts
      ctx.fillStyle = "#d4ad5f";
      for (let px = x + 6; px < x + w - 4; px += 28) {
        ctx.fillRect(px, y, 2, 5);
        ctx.fillRect(px, y + h - 5, 2, 5);
      }
      ctx.restore();
    };

    const cwH = Math.max(20, arenaR * 0.085);
    drawCatwalk(0, cy - arenaR * 0.96, width, cwH);
    drawCatwalk(0, cy + arenaR * 0.88, width, cwH);

    // 6. Electrical Components: Transformer Coils & Ceramic Insulators
    const drawTransformerBank = (x, y, dir) => {
      ctx.save();
      ctx.translate(x, y);
      // Heavy base cabinet
      ctx.fillStyle = "#162231";
      ctx.strokeStyle = "#485d73";
      ctx.lineWidth = 2;
      ctx.fillRect(-34, -22, 68, 44);
      ctx.strokeRect(-34, -22, 68, 44);

      // Cooling fins
      ctx.fillStyle = "#263649";
      for (let fx = -26; fx <= 22; fx += 8) {
        ctx.fillRect(fx, -18, 4, 36);
      }

      // Copper high-voltage coils / ceramic insulators
      [-18, 0, 18].forEach((ix) => {
        const iy = dir < 0 ? -28 : 22;
        ctx.fillStyle = "#8a5a32";
        ctx.fillRect(ix - 5, iy, 10, 10);
        ctx.fillStyle = "#b8c7d9";
        ctx.fillRect(ix - 7, iy + (dir < 0 ? -5 : 4), 14, 3);
        ctx.fillRect(ix - 6, iy + (dir < 0 ? -10 : 9), 12, 3);
      });

      // High-voltage caution diamond
      ctx.fillStyle = "#d4ad5f";
      ctx.beginPath();
      ctx.moveTo(0, -8);
      ctx.lineTo(8, 0);
      ctx.lineTo(0, 8);
      ctx.lineTo(-8, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    if (width > arenaR * 2.9) {
      drawTransformerBank(cx - arenaR * 1.48, cy - arenaR * 0.56, -1);
      drawTransformerBank(cx + arenaR * 1.48, cy - arenaR * 0.56, -1);
      drawTransformerBank(cx - arenaR * 1.48, cy + arenaR * 0.58, 1);
      drawTransformerBank(cx + arenaR * 1.48, cy + arenaR * 0.58, 1);
    }

    // Thick braided power conduits routing into central bezel
    ctx.strokeStyle = "#b8733c";
    ctx.lineWidth = 4;
    ctx.globalAlpha = 0.55;
    [
      [cx - arenaR * 1.48, cy - arenaR * 0.56, cx - arenaR * 0.96, cy - arenaR * 0.34],
      [cx + arenaR * 1.48, cy - arenaR * 0.56, cx + arenaR * 0.96, cy - arenaR * 0.34],
      [cx - arenaR * 1.48, cy + arenaR * 0.58, cx - arenaR * 0.96, cy + arenaR * 0.34],
      [cx + arenaR * 1.48, cy + arenaR * 0.58, cx + arenaR * 0.96, cy + arenaR * 0.34],
    ].forEach(([x1, y1, x2, y2]) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    });
    ctx.globalAlpha = 1;

    return {
      canvas: c,
      chOffset,
      chW,
      turbR,
      tailY,
      tailH,
    };
  }

  // =========================================================================
  // GAME ENGINE
  // =========================================================================
  class DynamoChronographGame {
    constructor() {
      this.canvas = document.getElementById("gameCanvas");
      this.ctx = this.canvas.getContext("2d");

      // DOM elements
      this.hud = document.getElementById("hud");
      this.integrityPips = document.getElementById("integrityPips");
      this.phaseLabel = document.getElementById("phaseLabel");
      this.phaseValue = document.getElementById("phaseValue");
      this.chargeFill = document.getElementById("chargeFill");
      this.chargeValue = document.getElementById("chargeValue");
      this.scoreValue = document.getElementById("scoreValue");
      this.comboPill = document.getElementById("comboPill");
      this.comboValue = document.getElementById("comboValue");
      this.muteBtn = document.getElementById("muteBtn");
      this.soundIconOn = document.getElementById("soundIconOn");
      this.soundIconOff = document.getElementById("soundIconOff");
      this.pauseBtn = document.getElementById("pauseBtn");

      this.banner = document.getElementById("banner");
      this.bannerSub = document.getElementById("bannerSub");
      this.bannerMain = document.getElementById("bannerMain");

      this.titleOverlay = document.getElementById("titleOverlay");
      this.levelOverlay = document.getElementById("levelOverlay");
      this.instructionsOverlay = document.getElementById("instructionsOverlay");
      this.selectedLevelName = document.getElementById("selectedLevelName");
      this.levelSelectBtn = document.getElementById("levelSelectBtn");
      this.instructionsBtn = document.getElementById("instructionsBtn");
      this.menuRestartBtn = document.getElementById("menuRestartBtn");
      this.levelPlayBtn = document.getElementById("levelPlayBtn");
      this.levelBackBtn = document.getElementById("levelBackBtn");
      this.instructionsBackBtn = document.getElementById("instructionsBackBtn");
      this.levelCards = Array.from(document.querySelectorAll(".level-card"));
      this.titleBestScore = document.getElementById("titleBestScore");
      this.titleBestMeta = document.getElementById("titleBestMeta");
      this.startBtn = document.getElementById("startBtn");

      this.pauseOverlay = document.getElementById("pauseOverlay");
      this.resumeBtn = document.getElementById("resumeBtn");
      this.restartFromPauseBtn = document.getElementById("restartFromPauseBtn");
      this.menuFromPauseBtn = document.getElementById("menuFromPauseBtn");

      this.gameOverOverlay = document.getElementById("gameOverOverlay");
      this.goStamp = document.getElementById("goStamp");
      this.goTitle = document.getElementById("goTitle");
      this.newRecordBadge = document.getElementById("newRecordBadge");
      this.goScore = document.getElementById("goScore");
      this.goBest = document.getElementById("goBest");
      this.goMetaLabel = document.getElementById("goMetaLabel");
      this.goMetaValue = document.getElementById("goMetaValue");
      this.goMaxCombo = document.getElementById("goMaxCombo");
      this.goKills = document.getElementById("goKills");
      this.goSyncs = document.getElementById("goSyncs");
      this.retryBtn = document.getElementById("retryBtn");
      this.menuFromGoBtn = document.getElementById("menuFromGoBtn");

      this.touchControls = document.getElementById("touchControls");
      this.touchPad = document.getElementById("touchPad");
      this.touchKnob = document.getElementById("touchKnob");
      this.touchDashBtn = document.getElementById("touchDashBtn");
      this.touchPulseBtn = document.getElementById("touchPulseBtn");

      this.fwRpmValue = document.getElementById("fwRpmValue");
      this.fwCCWBtn = document.getElementById("fwCCWBtn");
      this.fwCWBtn = document.getElementById("fwCWBtn");
      this.fwBrakeBtn = document.getElementById("fwBrakeBtn");
      this.coilActivateBtn = document.getElementById("coilActivateBtn");

      this.audio = new AudioEngine();
      this.records = loadRecords();
      this.mode = "calibration"; // "calibration" | "sprint"
      this.startWave = 1;
      this.state = "title"; // "title" | "playing" | "paused" | "gameover"

      // Viewport metrics (computed in resize)
      this.dpr = 1;
      this.width = 1280;
      this.height = 720;
      this.cx = 640;
      this.cy = 360;
      this.arenaR = 300;
      this.dialCache = null;
      this.pitCache = null;
      this.pitFlow = 0;
      this.pitTurbineAngle = 0;
      this.flywheelAngle = 0;
      this.flywheelVel = 0.7; // gentle idle momentum (rad/s)
      this.flywheelDrive = 0; // -1 CCW, 0 coast, +1 CW
      this.flywheelBrake = false;
      this.uiFwRpm = -1;
      this.coilCooldown = 0;
      this.coilFlash = 0;

      // Ambient background gears & dust
      this.gears = [
        { ox: -0.24, oy: -0.22, r: 0.24, teeth: 18, ratio: 0.38, angle: 0, alpha: 0.14 },
        { ox: 0.28, oy: -0.26, r: 0.19, teeth: 14, ratio: -0.52, angle: 0.4, alpha: 0.12 },
        { ox: 0.0, oy: 0.22, r: 0.28, teeth: 22, ratio: 0.26, angle: 0.2, alpha: 0.11 },
        { ox: -0.34, oy: 0.24, r: 0.16, teeth: 12, ratio: -0.66, angle: 0.8, alpha: 0.1 },
        { ox: 0.35, oy: 0.26, r: 0.17, teeth: 13, ratio: 0.58, angle: 1.2, alpha: 0.1 },
      ];
      this.dust = Array.from({ length: 34 }, () => ({
        a: rand(0, TWO_PI),
        d: rand(0.12, 0.94),
        s: rand(0.8, 2.2),
        speed: rand(0.015, 0.065) * (Math.random() < 0.5 ? 1 : -1),
        alpha: rand(0.12, 0.38),
      }));

      // Input state
      this.keys = new Set();
      this.mouse = { x: 0, y: 0, active: false };
      this.touchVec = { x: 0, y: 0, active: false, id: null };
      this.isTouchDevice =
        window.matchMedia("(pointer: coarse)").matches || "ontouchstart" in window;

      // Gameplay state
      this.resetWorld();

      // Timing
      this.lastTime = 0;
      this.bannerTimer = null;
      this.comboPulseTimer = 0;
      this.lastTickStep = -1;
      this.uiScore = -1;
      this.uiHp = -1;
      this.uiCharge = -1;
      this.uiCombo = -1;
      this.uiPhase = "";

      this.bindEvents();
      this.resize();
      this.updateTitleRecords();
      requestAnimationFrame((t) => this.loop(t));
    }

    resetWorld() {
      this.player = {
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        angle: -HALF_PI,
        r: CFG.playerRadius,
        hp: CFG.playerMaxHp,
        maxHp: CFG.playerMaxHp,
        invuln: 0,
        dashTimer: 0,
        dashGrace: 0,
        dashDirX: 0,
        dashDirY: -1,
        dashCharges: CFG.dashCharges,
        dashRecharge: 0,
        dashHitIds: new Set(),
        charge: 35, // start with slight charge
        trail: [],
      };

      this.timeScale = 0.45;
      this.targetTimeScale = 0.45;
      this.hitStop = 0;
      this.shake = 0;
      this.screenFlash = 0;
      this.flashColor = COLORS.cyan;

      this.sweepAngle = -HALF_PI;
      this.sweepRevs = 0;
      this.phaseGate = {
        start: rand(0, TWO_PI),
        span: CFG.syncArcSpan,
        triggered: false,
        pulse: 0,
        cooldown: 0,
      };

      this.score = 0;
      this.combo = 1;
      this.maxCombo = 1;
      this.comboTimer = 0;
      this.kills = 0;
      this.syncs = 0;
      this.wave = 1;
      this.waveSpawnQueue = [];
      this.waveClearedDelay = 0;
      this.sprintTimeLeft = CFG.sprintDuration;
      this.sprintSpawnTimer = 0.6;
      this.sprintWardenThreshold = 2200;
      this.elapsed = 0;
      this.entitySeq = 1;

      this.enemies = [];
      this.projectiles = [];
      this.pickups = [];
      this.particles = [];
      this.rings = [];
      this.arcs = [];
      this.texts = [];

      this.buildIntegrityPips();
    }

    // -----------------------------------------------------------------------
    // EVENT BINDING
    // -----------------------------------------------------------------------
    bindEvents() {
      window.addEventListener("resize", () => this.resize());

      window.addEventListener("keydown", (e) => {
        const code = e.code;
        if (
          code === "Space" ||
          code === "ArrowUp" ||
          code === "ArrowDown" ||
          code === "ArrowLeft" ||
          code === "ArrowRight"
        ) {
          e.preventDefault();
        }
        this.audio.unlock();

        if (code === "KeyM") {
          this.toggleMute();
          return;
        }

        if (code === "KeyP" || code === "Escape") {
          if (this.state === "playing") this.pauseGame();
          else if (this.state === "paused") this.resumeGame();
          return;
        }

        if (code === "KeyR" && (this.state === "gameover" || this.state === "paused")) {
          this.startGame();
          return;
        }

        if (code === "Enter" && (this.state === "title" || this.state === "gameover")) {
          this.startGame();
          return;
        }

        this.keys.add(code);

        if (code === "KeyC" && !e.repeat) {
          this.activateConnectedCoil();
          return;
        }

        if (this.state === "playing") {
          if ((code === "Space" || code === "ShiftLeft" || code === "ShiftRight") && !e.repeat) {
            this.triggerDash();
          }
          if ((code === "KeyE" || code === "KeyQ" || code === "KeyF") && !e.repeat) {
            this.triggerPulse();
          }
        }
      });

      window.addEventListener("keyup", (e) => {
        this.keys.delete(e.code);
      });

      this.canvas.addEventListener("mousemove", (e) => {
        const rect = this.canvas.getBoundingClientRect();
        this.mouse.x = e.clientX - rect.left - this.cx;
        this.mouse.y = e.clientY - rect.top - this.cy;
        this.mouse.active = true;
      });

      this.canvas.addEventListener("mousedown", (e) => {
        this.audio.unlock();
        if (this.state !== "playing") return;
        const rect = this.canvas.getBoundingClientRect();
        this.mouse.x = e.clientX - rect.left - this.cx;
        this.mouse.y = e.clientY - rect.top - this.cy;
        this.mouse.active = true;
        if (e.button === 0) {
          this.triggerDash();
        } else if (e.button === 2) {
          this.triggerPulse();
        }
      });

      this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

      // Mouse wheel smoothly imparts rotational impulse to the flywheel
      this.canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        const impulse = clamp(e.deltaY * 0.008, -1.8, 1.8);
        this.flywheelVel = clamp(this.flywheelVel + impulse, -16, 16);
      }, { passive: false });

      // Flywheel HUD hold/click controls
      if (this.fwCCWBtn && this.fwCWBtn && this.fwBrakeBtn) {
        const bindHold = (btn, dir) => {
          const start = (e) => {
            e.preventDefault();
            this.flywheelDrive = dir;
            this.flywheelVel = clamp(this.flywheelVel + dir * 0.85, -16, 16);
          };
          const stop = () => {
            if (this.flywheelDrive === dir) this.flywheelDrive = 0;
          };
          btn.addEventListener("mousedown", start);
          btn.addEventListener("touchstart", start, { passive: false });
          window.addEventListener("mouseup", stop);
          window.addEventListener("touchend", stop);
          btn.addEventListener("mouseleave", stop);
        };
        bindHold(this.fwCCWBtn, -1);
        bindHold(this.fwCWBtn, 1);
        this.fwBrakeBtn.addEventListener("mousedown", () => {
          this.flywheelBrake = true;
        });
        this.fwBrakeBtn.addEventListener("touchstart", (e) => {
          e.preventDefault();
          this.flywheelBrake = true;
        }, { passive: false });
        window.addEventListener("mouseup", () => {
          this.flywheelBrake = false;
        });
        window.addEventListener("touchend", () => {
          this.flywheelBrake = false;
        });
      }
      if (this.coilActivateBtn) {
        this.coilActivateBtn.addEventListener("click", () => {
          this.audio.unlock();
          this.activateConnectedCoil();
        });
      }

      // UI buttons
      this.startBtn.addEventListener("click", () => this.startGame());
      this.menuRestartBtn.addEventListener("click", () => this.startGame());
      this.levelSelectBtn.addEventListener("click", () => {
        this.audio.unlock();
        this.titleOverlay.classList.add("hidden");
        this.levelOverlay.classList.remove("hidden");
      });
      this.levelBackBtn.addEventListener("click", () => {
        this.levelOverlay.classList.add("hidden");
        this.titleOverlay.classList.remove("hidden");
      });
      this.levelPlayBtn.addEventListener("click", () => {
        this.levelOverlay.classList.add("hidden");
        this.startGame();
      });
      this.instructionsBtn.addEventListener("click", () => {
        this.audio.unlock();
        this.titleOverlay.classList.add("hidden");
        this.instructionsOverlay.classList.remove("hidden");
      });
      this.instructionsBackBtn.addEventListener("click", () => {
        this.instructionsOverlay.classList.add("hidden");
        this.titleOverlay.classList.remove("hidden");
      });
      this.levelCards.forEach((card) => {
        card.addEventListener("click", () => {
          this.audio.unlock();
          this.selectLevelCard(card);
        });
      });
      this.retryBtn.addEventListener("click", () => this.startGame());
      this.resumeBtn.addEventListener("click", () => this.resumeGame());
      this.restartFromPauseBtn.addEventListener("click", () => this.startGame());
      this.menuFromPauseBtn.addEventListener("click", () => this.showTitle());
      this.menuFromGoBtn.addEventListener("click", () => this.showTitle());
      this.muteBtn.addEventListener("click", () => this.toggleMute());
      this.pauseBtn.addEventListener("click", () => {
        if (this.state === "playing") this.pauseGame();
        else if (this.state === "paused") this.resumeGame();
      });

      // Touch controls
      if (this.touchPad) {
        const updateStick = (touch) => {
          const rect = this.touchPad.getBoundingClientRect();
          const ox = rect.left + rect.width / 2;
          const oy = rect.top + rect.height / 2;
          const maxR = rect.width * 0.36;
          const dx = touch.clientX - ox;
          const dy = touch.clientY - oy;
          const d = Math.hypot(dx, dy) || 1;
          const clamped = Math.min(d, maxR);
          this.touchVec.x = (dx / d) * (clamped / maxR);
          this.touchVec.y = (dy / d) * (clamped / maxR);
          this.touchKnob.style.transform = `translate(calc(-50% + ${this.touchVec.x * maxR}px), calc(-50% + ${this.touchVec.y * maxR}px))`;
        };
        this.touchPad.addEventListener("touchstart", (e) => {
          e.preventDefault();
          this.audio.unlock();
          const t = e.changedTouches[0];
          this.touchVec.active = true;
          this.touchVec.id = t.identifier;
          updateStick(t);
        }, { passive: false });
        this.touchPad.addEventListener("touchmove", (e) => {
          e.preventDefault();
          for (const t of e.changedTouches) {
            if (t.identifier === this.touchVec.id) updateStick(t);
          }
        }, { passive: false });
        const endStick = (e) => {
          for (const t of e.changedTouches) {
            if (t.identifier === this.touchVec.id) {
              this.touchVec.active = false;
              this.touchVec.id = null;
              this.touchVec.x = 0;
              this.touchVec.y = 0;
              this.touchKnob.style.transform = "translate(-50%, -50%)";
            }
          }
        };
        this.touchPad.addEventListener("touchend", endStick);
        this.touchPad.addEventListener("touchcancel", endStick);

        this.touchDashBtn.addEventListener("touchstart", (e) => {
          e.preventDefault();
          this.audio.unlock();
          this.triggerDash();
        }, { passive: false });
        this.touchPulseBtn.addEventListener("touchstart", (e) => {
          e.preventDefault();
          this.audio.unlock();
          this.triggerPulse();
        }, { passive: false });
      }
    }

    resize() {
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.width = window.innerWidth;
      this.height = window.innerHeight;
      this.canvas.width = Math.floor(this.width * this.dpr);
      this.canvas.height = Math.floor(this.height * this.dpr);
      this.canvas.style.width = `${this.width}px`;
      this.canvas.style.height = `${this.height}px`;

      this.cx = this.width * 0.5;
      this.cy = this.height * 0.5 + (this.width < 680 ? 12 : 6);
      const minDim = Math.min(this.width, this.height);
      const reservedY = this.width < 680 ? 96 : 64;
      this.arenaR = Math.max(155, Math.min(minDim * 0.415, (this.height - reservedY) * 0.435));
      this.dialCache = createDialCache(this.arenaR, this.dpr);
      this.pitCache = createHydroPitCache(this.width, this.height, this.cx, this.cy, this.arenaR, this.dpr);
    }

    // -----------------------------------------------------------------------
    // MODE, STATE & UI HELPERS
    // -----------------------------------------------------------------------
    selectLevelCard(card) {
      this.levelCards.forEach((c) => {
        const active = c === card;
        c.classList.toggle("active", active);
        c.setAttribute("aria-checked", String(active));
      });
      this.mode = card.dataset.mode || "calibration";
      this.startWave = Math.max(1, Number(card.dataset.wave) || 1);
      if (this.selectedLevelName) {
        this.selectedLevelName.textContent = card.dataset.label || "SECTOR 01 · CALIBRATION";
      }
      this.updateTitleRecords();
    }

    setMode(mode) {
      this.mode = mode;
      this.updateTitleRecords();
    }

    updateTitleRecords() {
      if (this.mode === "calibration") {
        this.titleBestScore.textContent = this.records.calibration.score.toLocaleString();
        this.titleBestMeta.textContent = `WAVE ${String(this.records.calibration.wave).padStart(2, "0")}`;
      } else {
        this.titleBestScore.textContent = this.records.sprint.score.toLocaleString();
        this.titleBestMeta.textContent = `${this.records.sprint.syncs} SYNCS`;
      }
    }

    toggleMute() {
      this.audio.unlock();
      this.audio.setMuted(!this.audio.muted);
      this.soundIconOn.classList.toggle("hidden", this.audio.muted);
      this.soundIconOff.classList.toggle("hidden", !this.audio.muted);
    }

    showTitle() {
      this.state = "title";
      this.keys.clear();
      this.hud.classList.add("hidden");
      this.pauseOverlay.classList.add("hidden");
      this.gameOverOverlay.classList.add("hidden");
      this.levelOverlay.classList.add("hidden");
      this.instructionsOverlay.classList.add("hidden");
      this.titleOverlay.classList.remove("hidden");
      this.touchControls.classList.add("hidden");
      this.updateTitleRecords();
    }

    startGame() {
      this.audio.unlock();
      this.resetWorld();
      this.state = "playing";
      this.titleOverlay.classList.add("hidden");
      this.levelOverlay.classList.add("hidden");
      this.instructionsOverlay.classList.add("hidden");
      this.pauseOverlay.classList.add("hidden");
      this.gameOverOverlay.classList.add("hidden");
      this.hud.classList.remove("hidden");
      if (this.isTouchDevice) {
        this.touchControls.classList.remove("hidden");
      }

      if (this.mode === "calibration") {
        this.beginWave(this.startWave || 1);
      } else {
        this.showBanner("SPRINT 60", "SYNC TO EXTEND TIME");
        this.spawnSprintPack(3);
      }
      this.audio.playWaveClear();
      this.syncHud(true);
    }

    pauseGame() {
      this.state = "paused";
      this.keys.clear();
      this.pauseOverlay.classList.remove("hidden");
      this.touchControls.classList.add("hidden");
    }

    resumeGame() {
      this.state = "playing";
      this.pauseOverlay.classList.add("hidden");
      if (this.isTouchDevice) {
        this.touchControls.classList.remove("hidden");
      }
      this.lastTime = performance.now();
    }

    endGame(reason = "unwound") {
      this.state = "gameover";
      this.keys.clear();
      this.touchControls.classList.add("hidden");
      this.audio.playGameOver();

      let isNewRecord = false;
      if (this.mode === "calibration") {
        if (this.score > this.records.calibration.score) {
          this.records.calibration.score = this.score;
          isNewRecord = true;
        }
        if (this.wave > this.records.calibration.wave) {
          this.records.calibration.wave = this.wave;
        }
      } else {
        if (this.score > this.records.sprint.score) {
          this.records.sprint.score = this.score;
          isNewRecord = true;
        }
        if (this.syncs > this.records.sprint.syncs) {
          this.records.sprint.syncs = this.syncs;
        }
      }
      saveRecords(this.records);

      this.goStamp.textContent =
        reason === "time" ? "CHRONOGRAPH EXPIRED" : "MAINSPRING UNWOUND";
      this.goTitle.textContent =
        reason === "time" ? "TIME COMPLETE" : "CORE SHATTERED";
      this.newRecordBadge.classList.toggle("hidden", !isNewRecord);

      this.goScore.textContent = this.score.toLocaleString();
      this.goBest.textContent = (
        this.mode === "calibration"
          ? this.records.calibration.score
          : this.records.sprint.score
      ).toLocaleString();
      this.goMetaLabel.textContent = this.mode === "calibration" ? "WAVE REACHED" : "TIME TRIAL";
      this.goMetaValue.textContent =
        this.mode === "calibration" ? String(this.wave).padStart(2, "0") : "60s";
      this.goMaxCombo.textContent = `×${this.maxCombo}`;
      this.goKills.textContent = String(this.kills);
      this.goSyncs.textContent = String(this.syncs);

      this.gameOverOverlay.classList.remove("hidden");
    }

    showBanner(sub, main) {
      this.bannerSub.textContent = sub;
      this.bannerMain.textContent = main;
      this.banner.classList.remove("hidden");
      this.banner.style.animation = "none";
      // force reflow to restart animation
      void this.banner.offsetWidth;
      this.banner.style.animation = "";
      clearTimeout(this.bannerTimer);
      this.bannerTimer = setTimeout(() => {
        this.banner.classList.add("hidden");
      }, 1900);
    }

    buildIntegrityPips() {
      this.integrityPips.innerHTML = "";
      for (let i = 0; i < this.player.maxHp; i++) {
        const pip = document.createElement("span");
        pip.className = "jewel-pip";
        this.integrityPips.appendChild(pip);
      }
      this.uiHp = -1;
    }

    syncHud(force = false) {
      if (force || this.uiScore !== this.score) {
        this.uiScore = this.score;
        this.scoreValue.textContent = String(this.score).padStart(6, "0");
      }

      if (force || this.uiHp !== this.player.hp) {
        this.uiHp = this.player.hp;
        const pips = this.integrityPips.children;
        for (let i = 0; i < pips.length; i++) {
          pips[i].classList.toggle("empty", i >= this.player.hp);
        }
      }

      const pct = Math.round(this.player.charge);
      if (force || this.uiCharge !== pct) {
        this.uiCharge = pct;
        this.chargeFill.style.width = `${pct}%`;
        this.chargeFill.classList.toggle("ready", pct >= CFG.pulseMinCharge && pct < 100);
        this.chargeFill.classList.toggle("overclock", pct >= 100);
        this.chargeValue.textContent = `${pct}%`;
      }

      if (force || this.uiCombo !== this.combo) {
        this.uiCombo = this.combo;
        this.comboValue.textContent = `×${this.combo}`;
        this.comboPill.classList.toggle("hot", this.combo >= 3);
      }

      if (this.mode === "calibration") {
        const label = String(this.wave).padStart(2, "0");
        if (force || this.uiPhase !== label) {
          this.uiPhase = label;
          this.phaseLabel.textContent = "WAVE";
          this.phaseValue.textContent = label;
          this.phaseValue.style.color = "";
        }
      } else {
        const t = Math.max(0, this.sprintTimeLeft);
        const label = t.toFixed(1) + "s";
        if (force || this.uiPhase !== label) {
          this.uiPhase = label;
          this.phaseLabel.textContent = "CLOCK";
          this.phaseValue.textContent = label;
          this.phaseValue.style.color = t <= 10 ? COLORS.ruby : "";
        }
      }
    }

    // -----------------------------------------------------------------------
    // SCORE, COMBO, FX HELPERS
    // -----------------------------------------------------------------------
    addScore(base, x, y, textOverride = null, color = COLORS.brassBright) {
      const gained = Math.round(base * this.combo);
      this.score += gained;
      this.spawnText(x, y, textOverride || `+${gained}`, color, textOverride ? 16 : 13);
    }

    bumpCombo(amount = 1) {
      this.combo = Math.min(20, this.combo + amount);
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.comboTimer = CFG.comboDuration;
      this.comboPulseTimer = 0.16;
      this.comboPill.classList.add("pulse");
    }

    spawnParticles(x, y, count, color, speedLo = 50, speedHi = 220, size = 2.6, life = 0.48) {
      for (let i = 0; i < count; i++) {
        const a = rand(0, TWO_PI);
        const spd = rand(speedLo, speedHi);
        this.particles.push({
          x,
          y,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd,
          size: rand(size * 0.55, size * 1.4),
          color,
          life: rand(life * 0.65, life * 1.25),
          maxLife: life * 1.25,
          spark: Math.random() < 0.65,
        });
      }
    }

    spawnRing(x, y, startR, endR, color, width = 3, duration = 0.42) {
      this.rings.push({ x, y, startR, endR, r: startR, color, width, life: duration, maxLife: duration });
    }

    spawnArc(x1, y1, x2, y2, color = COLORS.cyan, life = 0.18, width = 2.2) {
      const pts = buildLightningPoints(x1, y1, x2, y2, 18, 4);
      this.arcs.push({ pts, color, life, maxLife: life, width });
    }

    spawnText(x, y, text, color = COLORS.brassBright, size = 14) {
      this.texts.push({ x, y, text, color, size, life: 0.9, maxLife: 0.9, vy: -44 });
    }

    spawnPickup(x, y, kind = "spark") {
      this.pickups.push({
        id: this.entitySeq++,
        kind, // "spark" | "repair"
        x,
        y,
        vx: rand(-65, 65),
        vy: rand(-65, 65),
        r: kind === "repair" ? 11 : 6,
        life: kind === "repair" ? 14 : 9,
        phase: rand(0, TWO_PI),
      });
    }

    // -----------------------------------------------------------------------
    // WAVE & SPAWN DIRECTOR
    // -----------------------------------------------------------------------
    beginWave(waveNum) {
      this.wave = waveNum;
      this.waveSpawnQueue = [];
      const isBoss = waveNum % 3 === 0;
      const miteCount = 4 + Math.floor(waveNum * 1.4);
      const pendCount = waveNum >= 2 ? Math.min(5, Math.floor((waveNum + 1) / 2)) : 0;
      const turretCount = waveNum >= 2 ? Math.min(4, Math.floor(waveNum / 2)) : 1;

      for (let i = 0; i < miteCount; i++) {
        this.waveSpawnQueue.push({ type: "mite", delay: 0.25 + i * 0.42 });
      }
      for (let i = 0; i < pendCount; i++) {
        this.waveSpawnQueue.push({ type: "pendulum", delay: 1.0 + i * 1.15 });
      }
      for (let i = 0; i < turretCount; i++) {
        this.waveSpawnQueue.push({ type: "turret", delay: 1.4 + i * 1.65 });
      }
      if (isBoss) {
        this.waveSpawnQueue.push({ type: "warden", delay: 2.0 });
        this.showBanner("CALIBRATION TRIAL", `MAINSPRING WARDEN · W${String(waveNum).padStart(2, "0")}`);
      } else {
        this.showBanner("CALIBRATION", `WAVE ${String(waveNum).padStart(2, "0")}`);
      }
      this.waveSpawnQueue.sort((a, b) => a.delay - b.delay);
      this.waveTimer = 0;
    }

    spawnSprintPack(count) {
      const elapsedRatio = clamp((CFG.sprintDuration - this.sprintTimeLeft) / CFG.sprintDuration, 0, 1);
      for (let i = 0; i < count; i++) {
        const roll = Math.random();
        let type = "mite";
        if (roll > 0.78 - elapsedRatio * 0.12) type = "turret";
        else if (roll > 0.56 - elapsedRatio * 0.08) type = "pendulum";
        this.spawnEnemy(type);
      }
    }

    spawnEnemy(type) {
      const maxR = this.arenaR * 0.86;
      let sx = 0;
      let sy = 0;

      if (type === "warden") {
        // Spawn near opposite quadrant of player
        const ang = Math.atan2(-this.player.y, -this.player.x) + rand(-0.4, 0.4);
        const rad = this.arenaR * 0.44;
        sx = Math.cos(ang) * rad;
        sy = Math.sin(ang) * rad;
      } else if (type === "turret") {
        const ang = rand(0, TWO_PI);
        const rad = this.arenaR * rand(0.68, 0.82);
        sx = Math.cos(ang) * rad;
        sy = Math.sin(ang) * rad;
      } else {
        // Ensure fair minimum distance from player
        for (let tries = 0; tries < 10; tries++) {
          const ang = rand(0, TWO_PI);
          const rad = this.arenaR * rand(0.48, 0.85);
          sx = Math.cos(ang) * rad;
          sy = Math.sin(ang) * rad;
          if (dist(sx, sy, this.player.x, this.player.y) > 130) break;
        }
      }

      const d = Math.hypot(sx, sy);
      if (d > maxR) {
        sx = (sx / d) * maxR;
        sy = (sy / d) * maxR;
      }

      const base = {
        id: this.entitySeq++,
        type,
        x: sx,
        y: sy,
        vx: 0,
        vy: 0,
        angle: rand(0, TWO_PI),
        spawnTimer: 0.9, // telegraph circle before active
        maxSpawn: 0.9,
        stun: 0,
        flash: 0,
      };

      if (type === "mite") {
        this.enemies.push({
          ...base,
          r: 13,
          hp: 1,
          maxHp: 1,
          speed: rand(78, 108) + Math.min(this.wave * 4, 48),
          spin: rand(2.2, 3.6) * (Math.random() < 0.5 ? 1 : -1),
        });
      } else if (type === "pendulum") {
        this.enemies.push({
          ...base,
          r: 17,
          hp: 1,
          maxHp: 1,
          aiState: "charge", // "charge" | "lunge" | "recover"
          aiTimer: rand(0.7, 1.15),
          aimAngle: Math.atan2(this.player.y - sy, this.player.x - sx),
        });
      } else if (type === "turret") {
        this.enemies.push({
          ...base,
          r: 18,
          hp: 2,
          maxHp: 2,
          fireTimer: rand(1.4, 2.2),
          fireCooldown: Math.max(1.85, 2.9 - this.wave * 0.08),
          coilGlow: 0,
        });
      } else if (type === "warden") {
        this.enemies.push({
          ...base,
          r: 36,
          hp: 5,
          maxHp: 5,
          shieldAngle: 0,
          shieldRotSpeed: 1.05,
          shields: [true, true, true], // 3 brass armor arcs
          fireTimer: 2.0,
          pulseTimer: 4.5,
        });
      }
    }

    // -----------------------------------------------------------------------
    // PLAYER ACTIONS: DASH-SLICE & CHRONO-PULSE
    // -----------------------------------------------------------------------
    getMoveVector() {
      let mx = 0;
      let my = 0;
      if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) my -= 1;
      if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) my += 1;
      if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) mx -= 1;
      if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) mx += 1;
      if (this.touchVec.active) {
        mx += this.touchVec.x;
        my += this.touchVec.y;
      }
      const len = Math.hypot(mx, my);
      if (len > 1) {
        mx /= len;
        my /= len;
      }
      return { mx, my, mag: Math.min(1, len) };
    }

    triggerDash() {
      const p = this.player;
      if (p.dashCharges <= 0 || p.dashTimer > 0) return;

      const { mx, my, mag } = this.getMoveVector();
      let dx = 0;
      let dy = 0;
      if (mag > 0.15) {
        dx = mx;
        dy = my;
      } else if (this.mouse.active) {
        dx = this.mouse.x - p.x;
        dy = this.mouse.y - p.y;
      } else {
        dx = Math.cos(p.angle);
        dy = Math.sin(p.angle);
      }
      const len = Math.hypot(dx, dy) || 1;
      p.dashDirX = dx / len;
      p.dashDirY = dy / len;
      p.angle = Math.atan2(p.dashDirY, p.dashDirX);
      p.vx = p.dashDirX * CFG.dashSpeed;
      p.vy = p.dashDirY * CFG.dashSpeed;
      p.dashTimer = CFG.dashDuration;
      p.dashGrace = CFG.dashGrace;
      p.dashCharges -= 1;
      p.dashHitIds.clear();
      p.charge = Math.min(100, p.charge + 5);

      this.shake = Math.max(this.shake, 5);
      this.audio.playDash();
      this.spawnRing(p.x, p.y, 10, 44, COLORS.cyan, 2.6, 0.24);
      this.spawnParticles(p.x, p.y, 12, COLORS.cyan, 70, 220, 2.5, 0.34);
    }

    triggerPulse() {
      const p = this.player;
      if (p.charge < CFG.pulseMinCharge) {
        this.spawnText(p.x, p.y - 26, "LOW COIL", COLORS.muted, 11);
        return;
      }

      const overclock = p.charge >= 99.5;
      const power = p.charge / 100;
      const pulseR = overclock ? this.arenaR * 0.72 : this.arenaR * (0.42 + power * 0.18);
      p.charge = 0;

      this.audio.playPulse(overclock);
      this.hitStop = overclock ? 0.065 : 0.04;
      this.shake = Math.max(this.shake, overclock ? 15 : 10);
      this.screenFlash = overclock ? 0.32 : 0.18;
      this.flashColor = overclock ? COLORS.brassBright : COLORS.cyan;

      this.spawnRing(p.x, p.y, 14, pulseR, overclock ? COLORS.brassBright : COLORS.cyan, overclock ? 7 : 5, 0.48);
      if (overclock) {
        this.spawnRing(p.x, p.y, 8, pulseR * 0.82, COLORS.cyan, 4, 0.56);
        this.spawnRing(p.x, p.y, 20, pulseR * 1.12, COLORS.ivory, 2, 0.6);
        this.spawnText(p.x, p.y - 34, "OVERCLOCK!", COLORS.brassBright, 18);
      } else {
        this.spawnText(p.x, p.y - 32, "CHRONO-PULSE", COLORS.cyan, 15);
      }

      // Vaporize projectiles within radius
      let wiped = 0;
      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const proj = this.projectiles[i];
        if (!proj.friendly && dist(p.x, p.y, proj.x, proj.y) <= pulseR) {
          this.spawnParticles(proj.x, proj.y, 6, COLORS.cyan, 50, 140, 2, 0.3);
          this.projectiles.splice(i, 1);
          wiped++;
        }
      }
      if (wiped > 0) {
        this.addScore(wiped * 25, p.x, p.y - 54, `PURGED ×${wiped}`, COLORS.cyan);
      }

      // Strike enemies inside radius with chain lightning
      let hits = 0;
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (e.spawnTimer > 0) continue;
        if (dist(p.x, p.y, e.x, e.y) <= pulseR + e.r) {
          this.spawnArc(p.x, p.y, e.x, e.y, overclock ? COLORS.brassBright : COLORS.cyan, 0.28, 3);
          if (e.type === "warden") {
            // Break one armor segment AND deal 1 damage on overclock
            const shieldIdx = e.shields.indexOf(true);
            if (shieldIdx !== -1) {
              e.shields[shieldIdx] = false;
              this.spawnParticles(e.x, e.y, 18, COLORS.brassBright, 100, 280, 3.5, 0.55);
              this.spawnText(e.x, e.y - 44, "PLATE SHATTERED", COLORS.brassBright, 13);
            }
            if (overclock || shieldIdx === -1) {
              this.damageEnemy(e, overclock ? 2 : 1, "pulse");
            }
          } else {
            this.damageEnemy(e, overclock ? 3 : 2, "pulse");
          }
          hits++;
        }
      }
      if (hits > 0) {
        p.dashCharges = CFG.dashCharges;
        p.dashRecharge = 0;
      }
    }

    damageEnemy(enemy, dmg, source) {
      enemy.hp -= dmg;
      enemy.flash = 0.14;
      if (enemy.hp > 0) {
        this.audio.playSlice(this.combo);
        this.spawnParticles(enemy.x, enemy.y, 12, COLORS.cyan, 80, 220, 2.5, 0.35);
        this.hitStop = Math.max(this.hitStop, 0.03);
        this.shake = Math.max(this.shake, 6);
        return;
      }

      // Destroyed!
      const idx = this.enemies.indexOf(enemy);
      if (idx !== -1) this.enemies.splice(idx, 1);

      this.kills += 1;
      this.bumpCombo(enemy.type === "warden" ? 4 : 1);

      const basePts =
        enemy.type === "warden"
          ? 650
          : enemy.type === "turret"
            ? 180
            : enemy.type === "pendulum"
              ? 140
              : 100;
      this.addScore(basePts, enemy.x, enemy.y - 10);
      this.audio.playSlice(this.combo);

      const color =
        enemy.type === "warden"
          ? COLORS.brassBright
          : enemy.type === "turret"
            ? COLORS.copper
            : enemy.type === "pendulum"
              ? COLORS.ruby
              : COLORS.brass;
      this.spawnParticles(enemy.x, enemy.y, enemy.type === "warden" ? 46 : 18, color, 80, enemy.type === "warden" ? 360 : 250, enemy.type === "warden" ? 3.8 : 2.8, enemy.type === "warden" ? 0.72 : 0.45);
      this.spawnRing(enemy.x, enemy.y, enemy.r * 0.6, enemy.r * 2.9, color, enemy.type === "warden" ? 5 : 2.5, 0.36);

      if (source === "dash") {
        // Reward aggressive slicing: refund dash charge + gain coil energy!
        this.player.dashCharges = Math.min(CFG.dashCharges, this.player.dashCharges + 1);
        this.player.charge = Math.min(100, this.player.charge + 14);
        this.hitStop = Math.max(this.hitStop, enemy.type === "warden" ? 0.065 : 0.036);
        this.shake = Math.max(this.shake, enemy.type === "warden" ? 14 : 6.5);
      } else {
        this.player.charge = Math.min(100, this.player.charge + 7);
      }

      // Drop pickups
      const sparks = enemy.type === "warden" ? 8 : enemy.type === "turret" ? 3 : 2;
      for (let i = 0; i < sparks; i++) {
        this.spawnPickup(enemy.x, enemy.y, "spark");
      }
      if (
        enemy.type === "warden" ||
        (this.player.hp < this.player.maxHp && Math.random() < 0.09)
      ) {
        this.spawnPickup(enemy.x, enemy.y, "repair");
      }
    }

    damagePlayer(sourceX, sourceY) {
      const p = this.player;
      if (p.invuln > 0 || p.dashTimer > 0 || p.dashGrace > 0) return;

      p.hp = Math.max(0, p.hp - 1);
      p.invuln = 1.45;
      this.combo = 1;
      this.comboTimer = 0;
      this.hitStop = 0.075;
      this.shake = 16;
      this.screenFlash = 0.38;
      this.flashColor = COLORS.ruby;
      this.audio.playDamage();

      const dx = p.x - sourceX;
      const dy = p.y - sourceY;
      const d = Math.hypot(dx, dy) || 1;
      p.vx = (dx / d) * 320;
      p.vy = (dy / d) * 320;

      this.spawnRing(p.x, p.y, 12, 84, COLORS.ruby, 4.5, 0.38);
      this.spawnParticles(p.x, p.y, 26, COLORS.ruby, 90, 290, 3, 0.52);

      // Clear nearby hostile projectiles for fair recovery
      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const proj = this.projectiles[i];
        if (!proj.friendly && dist(p.x, p.y, proj.x, proj.y) < 110) {
          this.projectiles.splice(i, 1);
        }
      }

      if (p.hp <= 0) {
        this.endGame("unwound");
      }
    }

    triggerPhaseSync() {
      this.syncs += 1;
      this.bumpCombo(2);
      const p = this.player;
      p.charge = Math.min(100, p.charge + 34);
      p.dashCharges = CFG.dashCharges;
      p.dashRecharge = 0;

      const label = this.mode === "sprint" ? "SYNC! +2.5s" : `SYNC ×${this.combo}!`;
      if (this.mode === "sprint") {
        this.sprintTimeLeft += 2.5;
      }

      this.addScore(250, p.x, p.y - 26, label, COLORS.brassBright);
      this.audio.playSync();
      this.screenFlash = 0.2;
      this.flashColor = COLORS.brassBright;
      this.shake = Math.max(this.shake, 7);
      this.spawnRing(p.x, p.y, 12, 95, COLORS.brassBright, 4, 0.45);
      this.spawnParticles(p.x, p.y, 22, COLORS.brassBright, 80, 240, 2.8, 0.55);

      // Move next phase gate cleanly ahead of the sweep hand
      this.phaseGate.start = normalizeAngle(this.sweepAngle + rand(Math.PI * 0.65, Math.PI * 1.25));
      this.phaseGate.triggered = true;
      this.phaseGate.cooldown = 0.85;
    }

    // -----------------------------------------------------------------------
    // MAIN UPDATE LOOP
    // -----------------------------------------------------------------------
    loop(now) {
      if (!this.lastTime) this.lastTime = now;
      const rawDt = clamp((now - this.lastTime) / 1000, 0, 0.05);
      this.lastTime = now;

      this.update(rawDt);
      this.render();

      requestAnimationFrame((t) => this.loop(t));
    }

    update(rawDt) {
      // Ambient idle animation on title screen
      if (this.state === "title") {
        const idleScale = 0.48;
        this.sweepAngle = normalizeAngle(this.sweepAngle + CFG.sweepBaseSpeed * idleScale * rawDt);
        this.gears.forEach((g) => (g.angle += g.ratio * idleScale * rawDt));
        this.dust.forEach((m) => (m.a += m.speed * rawDt));
        this.pitFlow += rawDt * 42;
        this.pitTurbineAngle += rawDt * 1.1;
        this.updateFlywheel(rawDt);
        this.phaseGate.pulse += rawDt * 3;
        return;
      }

      if (this.state === "paused" || this.state === "gameover") {
        this.shake = Math.max(0, this.shake - rawDt * 28);
        this.screenFlash = Math.max(0, this.screenFlash - rawDt * 1.4);
        return;
      }

      // Hit-stop micro-freeze for juicy impact feel
      if (this.hitStop > 0) {
        this.hitStop = Math.max(0, this.hitStop - rawDt);
        this.shake = Math.max(0, this.shake - rawDt * 16);
        return;
      }

      this.elapsed += rawDt;
      this.shake = Math.max(0, this.shake - rawDt * 32);
      this.screenFlash = Math.max(0, this.screenFlash - rawDt * 1.9);

      if (this.comboPulseTimer > 0) {
        this.comboPulseTimer -= rawDt;
        if (this.comboPulseTimer <= 0) this.comboPill.classList.remove("pulse");
      }

      const p = this.player;
      const { mx, my, mag } = this.getMoveVector();

      // MOTION-IS-TIME: Moving winds the dynamo & accelerates the chronograph!
      const speedNorm = clamp(Math.hypot(p.vx, p.vy) / CFG.playerMaxSpeed, 0, 1.35);
      this.targetTimeScale =
        p.dashTimer > 0
          ? 1.3
          : lerp(CFG.timeHoldScale, CFG.timeMoveScale, Math.max(mag * 0.9, speedNorm));
      this.timeScale = lerp(this.timeScale, this.targetTimeScale, clamp(rawDt * 8.5, 0, 1));
      this.audio.updateTimeScale(this.timeScale);

      // Player remains responsive even in Quartz Hold
      const playerDt = rawDt * lerp(0.86, 1.04, this.timeScale);
      const worldDt = rawDt * this.timeScale;

      // Ambient gears, turbines, water flow & dust driven by timeScale
      this.gears.forEach((g) => (g.angle += g.ratio * this.timeScale * rawDt));
      this.dust.forEach((m) => (m.a += m.speed * (0.35 + this.timeScale) * rawDt));
      this.pitFlow += rawDt * (38 + this.timeScale * 95);
      this.pitTurbineAngle += rawDt * (0.75 + this.timeScale * 2.1);
      this.updateFlywheel(rawDt);

      // Sprint clock runs gently modulated by motion (never fully stops so tension stays high)
      if (this.mode === "sprint") {
        this.sprintTimeLeft -= rawDt * lerp(0.75, 1.0, this.timeScale);
        if (this.sprintTimeLeft <= 0) {
          this.sprintTimeLeft = 0;
          this.endGame("time");
          return;
        }
        this.sprintSpawnTimer -= worldDt;
        const maxEnemies = 9 + Math.floor((CFG.sprintDuration - this.sprintTimeLeft) * 0.08);
        if (this.sprintSpawnTimer <= 0 && this.enemies.length < maxEnemies) {
          this.spawnSprintPack(this.enemies.length < 3 ? 3 : 2);
          this.sprintSpawnTimer = rand(2.3, 3.6);
        }
        if (
          this.score >= this.sprintWardenThreshold &&
          !this.enemies.some((e) => e.type === "warden")
        ) {
          this.spawnEnemy("warden");
          this.showBanner("BONUS TARGET", "MAINSPRING WARDEN");
          this.sprintWardenThreshold += 3200;
        }
      } else {
        // Calibration wave director
        this.waveTimer += worldDt;
        while (this.waveSpawnQueue.length > 0 && this.waveTimer >= this.waveSpawnQueue[0].delay) {
          const item = this.waveSpawnQueue.shift();
          this.spawnEnemy(item.type);
        }
        if (this.waveSpawnQueue.length === 0 && this.enemies.length === 0) {
          this.waveClearedDelay += rawDt;
          if (this.waveClearedDelay >= 1.15) {
            this.waveClearedDelay = 0;
            this.audio.playWaveClear();
            this.beginWave(this.wave + 1);
          }
        }
      }

      // Chronograph sweeping hand & escapement ticks
      const prevSweep = this.sweepAngle;
      this.sweepAngle = normalizeAngle(this.sweepAngle + CFG.sweepBaseSpeed * worldDt);
      if (this.sweepAngle < prevSweep) {
        this.sweepRevs += 1;
      }
      const tickStep = Math.floor((this.sweepAngle / TWO_PI) * 12);
      if (tickStep !== this.lastTickStep) {
        this.lastTickStep = tickStep;
        this.audio.playTick(tickStep % 3 === 0);
      }

      // Update Phase Gate (Golden Sync Arc)
      this.phaseGate.pulse += rawDt * 4.2;
      if (this.phaseGate.cooldown > 0) {
        this.phaseGate.cooldown -= rawDt;
        if (this.phaseGate.cooldown <= 0) this.phaseGate.triggered = false;
      } else {
        const pAng = normalizeAngle(Math.atan2(p.y, p.x));
        const pDist = Math.hypot(p.x, p.y);
        const insideGate =
          pDist > this.arenaR * 0.24 &&
          angleInArc(pAng, this.phaseGate.start, this.phaseGate.span);
        const sweepInGate = angleInArc(this.sweepAngle, this.phaseGate.start, this.phaseGate.span);
        if (insideGate && sweepInGate) {
          this.triggerPhaseSync();
        }
      }

      // Combo decay
      if (this.combo > 1) {
        this.comboTimer -= rawDt * lerp(0.45, 1.0, this.timeScale);
        if (this.comboTimer <= 0) {
          this.combo = 1;
          this.comboTimer = 0;
        }
      }

      // Update player physics
      const prevX = p.x;
      const prevY = p.y;
      if (p.invuln > 0) p.invuln -= rawDt;
      if (p.dashGrace > 0) p.dashGrace -= rawDt;

      if (p.dashCharges < CFG.dashCharges) {
        p.dashRecharge += rawDt * (0.95 + speedNorm * 0.25);
        if (p.dashRecharge >= CFG.dashCooldown) {
          p.dashRecharge = 0;
          p.dashCharges += 1;
        }
      }

      if (p.dashTimer > 0) {
        p.dashTimer -= rawDt;
        p.vx = p.dashDirX * CFG.dashSpeed;
        p.vy = p.dashDirY * CFG.dashSpeed;
        if (Math.random() < 0.8) {
          this.spawnParticles(p.x, p.y, 1, COLORS.cyan, 15, 70, 2.2, 0.22);
        }
      } else {
        p.vx += mx * CFG.playerAccel * playerDt;
        p.vy += my * CFG.playerAccel * playerDt;
        const drag = Math.exp(-CFG.playerDrag * playerDt);
        p.vx *= drag;
        p.vy *= drag;
        const spd = Math.hypot(p.vx, p.vy);
        if (spd > CFG.playerMaxSpeed) {
          p.vx = (p.vx / spd) * CFG.playerMaxSpeed;
          p.vy = (p.vy / spd) * CFG.playerMaxSpeed;
        }
        // Moving passively winds the dynamo coil!
        if (spd > 30) {
          p.charge = Math.min(100, p.charge + (spd / CFG.playerMaxSpeed) * 11.5 * rawDt);
        }
        // Aim smoothly toward mouse or movement direction
        if (this.mouse.active) {
          p.angle = Math.atan2(this.mouse.y - p.y, this.mouse.x - p.x);
        } else if (mag > 0.15) {
          p.angle = Math.atan2(my, mx);
        }
      }

      p.x += p.vx * (p.dashTimer > 0 ? rawDt : playerDt);
      p.y += p.vy * (p.dashTimer > 0 ? rawDt : playerDt);

      // Contain inside circular brass dial bezel
      const maxPlayerR = this.arenaR - p.r - 5;
      const pr = Math.hypot(p.x, p.y);
      if (pr > maxPlayerR) {
        const nx = p.x / pr;
        const ny = p.y / pr;
        p.x = nx * maxPlayerR;
        p.y = ny * maxPlayerR;
        const dot = p.vx * nx + p.vy * ny;
        if (dot > 0) {
          p.vx -= 1.4 * dot * nx;
          p.vy -= 1.4 * dot * ny;
        }
      }

      // Player ribbon trail
      p.trail.push({ x: p.x, y: p.y, dash: p.dashTimer > 0 });
      if (p.trail.length > 18) p.trail.shift();

      // Update enemies
      this.updateEnemies(worldDt, prevX, prevY);

      // Update projectiles
      this.updateProjectiles(worldDt, prevX, prevY);

      // Update pickups
      this.updatePickups(rawDt);

      // Update particles, rings, lightning arcs, texts
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const pt = this.particles[i];
        pt.life -= rawDt;
        if (pt.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        pt.x += pt.vx * rawDt;
        pt.y += pt.vy * rawDt;
        const d = Math.exp(-3.4 * rawDt);
        pt.vx *= d;
        pt.vy *= d;
      }

      for (let i = this.rings.length - 1; i >= 0; i--) {
        const rg = this.rings[i];
        rg.life -= rawDt;
        if (rg.life <= 0) {
          this.rings.splice(i, 1);
          continue;
        }
        const t = 1 - rg.life / rg.maxLife;
        const eased = 1 - Math.pow(1 - t, 3);
        rg.r = lerp(rg.startR, rg.endR, eased);
      }

      for (let i = this.arcs.length - 1; i >= 0; i--) {
        this.arcs[i].life -= rawDt;
        if (this.arcs[i].life <= 0) this.arcs.splice(i, 1);
      }

      for (let i = this.texts.length - 1; i >= 0; i--) {
        const tx = this.texts[i];
        tx.life -= rawDt;
        if (tx.life <= 0) {
          this.texts.splice(i, 1);
          continue;
        }
        tx.y += tx.vy * rawDt;
        tx.vy *= 0.94;
      }

      this.syncHud();
    }

    updateEnemies(dt, prevPX, prevPY) {
      const p = this.player;
      const isDashing = p.dashTimer > 0;
      const maxArena = this.arenaR - 14;

      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (e.flash > 0) e.flash -= dt * 1.4;
        if (e.spawnTimer > 0) {
          e.spawnTimer -= dt * 1.15;
          continue;
        }

        const toPX = p.x - e.x;
        const toPY = p.y - e.y;
        const toPD = Math.hypot(toPX, toPY) || 1;

        if (e.type === "mite") {
          e.angle += e.spin * dt;
          e.vx = lerp(e.vx, (toPX / toPD) * e.speed, clamp(dt * 4.5, 0, 1));
          e.vy = lerp(e.vy, (toPY / toPD) * e.speed, clamp(dt * 4.5, 0, 1));
        } else if (e.type === "pendulum") {
          e.aiTimer -= dt;
          if (e.aiState === "charge") {
            e.aimAngle = Math.atan2(toPY, toPX);
            e.vx *= Math.exp(-6 * dt);
            e.vy *= Math.exp(-6 * dt);
            if (e.aiTimer <= 0) {
              e.aiState = "lunge";
              e.aiTimer = 0.62;
              e.vx = Math.cos(e.aimAngle) * 395;
              e.vy = Math.sin(e.aimAngle) * 395;
              this.spawnParticles(e.x, e.y, 7, COLORS.ruby, 40, 130, 2, 0.28);
            }
          } else if (e.aiState === "lunge") {
            e.angle += 7.5 * dt;
            if (e.aiTimer <= 0) {
              e.aiState = "recover";
              e.aiTimer = 0.85;
            }
          } else {
            e.vx *= Math.exp(-4.5 * dt);
            e.vy *= Math.exp(-4.5 * dt);
            if (e.aiTimer <= 0) {
              e.aiState = "charge";
              e.aiTimer = 0.92;
            }
          }
        } else if (e.type === "turret") {
          e.angle = Math.atan2(toPY, toPX);
          e.fireTimer -= dt;
          e.coilGlow = clamp(1 - e.fireTimer / e.fireCooldown, 0, 1);
          if (e.fireTimer <= 0) {
            e.fireTimer = e.fireCooldown;
            const spd = 215;
            this.projectiles.push({
              x: e.x + Math.cos(e.angle) * (e.r + 4),
              y: e.y + Math.sin(e.angle) * (e.r + 4),
              vx: Math.cos(e.angle) * spd,
              vy: Math.sin(e.angle) * spd,
              r: 7,
              friendly: false,
              life: 4.5,
            });
            this.spawnParticles(e.x + Math.cos(e.angle) * e.r, e.y + Math.sin(e.angle) * e.r, 5, COLORS.amber, 30, 100, 2, 0.25);
          }
        } else if (e.type === "warden") {
          e.shieldAngle = normalizeAngle(e.shieldAngle + e.shieldRotSpeed * dt);
          e.vx = lerp(e.vx, (toPX / toPD) * 44, clamp(dt * 2, 0, 1));
          e.vy = lerp(e.vy, (toPY / toPD) * 44, clamp(dt * 2, 0, 1));
          e.fireTimer -= dt;
          if (e.fireTimer <= 0) {
            e.fireTimer = 2.25;
            const count = 6;
            const baseA = Math.atan2(toPY, toPX);
            for (let k = 0; k < count; k++) {
              const a = baseA + (k / count) * TWO_PI;
              this.projectiles.push({
                x: e.x + Math.cos(a) * (e.r + 8),
                y: e.y + Math.sin(a) * (e.r + 8),
                vx: Math.cos(a) * 185,
                vy: Math.sin(a) * 185,
                r: 7.5,
                friendly: false,
                life: 4.8,
              });
            }
            this.spawnRing(e.x, e.y, e.r, e.r + 34, COLORS.amber, 2.5, 0.3);
          }
        }

        e.x += e.vx * dt;
        e.y += e.vy * dt;

        // Rim containment
        const er = Math.hypot(e.x, e.y);
        if (er > maxArena - e.r) {
          const nx = e.x / er;
          const ny = e.y / er;
          e.x = nx * (maxArena - e.r);
          e.y = ny * (maxArena - e.r);
          const dot = e.vx * nx + e.vy * ny;
          if (dot > 0) {
            e.vx -= 1.8 * dot * nx;
            e.vy -= 1.8 * dot * ny;
          }
        }

        // Player collision (dash-slice OR contact damage)
        if (isDashing && !p.dashHitIds.has(e.id)) {
          const segDist = pointToSegmentDist(e.x, e.y, prevPX, prevPY, p.x, p.y);
          if (segDist <= e.r + p.r + 12) {
            p.dashHitIds.add(e.id);
            if (e.type === "warden") {
              // Check whether dash approaches through an intact brass armor plate
              const approachAngle = normalizeAngle(Math.atan2(prevPY - e.y, prevPX - e.x));
              const rel = normalizeAngle(approachAngle - e.shieldAngle);
              const seg = Math.floor(rel / (TWO_PI / 3)) % 3;
              const localInSeg = rel % (TWO_PI / 3);
              const hitsPlate = e.shields[seg] && localInSeg < (TWO_PI / 3) * 0.64;

              if (hitsPlate) {
                // Bounce sparks off armor, crack it slightly, push player safely away!
                p.vx = Math.cos(approachAngle) * 320;
                p.vy = Math.sin(approachAngle) * 320;
                p.dashTimer = 0;
                p.dashGrace = 0.2;
                this.spawnParticles(p.x, p.y, 12, COLORS.brassBright, 80, 220, 2.5, 0.35);
                this.spawnText(e.x, e.y - 44, "GUARDED · USE GAP", COLORS.amber, 12);
                this.audio.playDeflect();
                this.shake = Math.max(this.shake, 5);
              } else {
                this.spawnArc(prevPX, prevPY, p.x, p.y, COLORS.cyan, 0.2, 3);
                this.damageEnemy(e, 1, "dash");
              }
            } else {
              this.spawnArc(prevPX, prevPY, e.x, e.y, COLORS.cyan, 0.16, 2.4);
              this.damageEnemy(e, 2, "dash");
            }
            continue;
          }
        } else if (!isDashing && p.dashGrace <= 0) {
          const hitDist = e.r + p.r - 5;
          if (toPD < hitDist) {
            this.damagePlayer(e.x, e.y);
          }
        }
      }
    }

    updateProjectiles(dt, prevPX, prevPY) {
      const p = this.player;
      const isDashing = p.dashTimer > 0;

      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const pr = this.projectiles[i];
        pr.life -= dt;
        pr.x += pr.vx * dt;
        pr.y += pr.vy * dt;

        if (pr.life <= 0 || Math.hypot(pr.x, pr.y) > this.arenaR - 2) {
          this.spawnParticles(pr.x, pr.y, 4, pr.friendly ? COLORS.cyan : COLORS.amber, 25, 80, 1.8, 0.2);
          this.projectiles.splice(i, 1);
          continue;
        }

        if (pr.friendly) {
          // Deflected bolt pierces enemies!
          let hit = false;
          for (let j = this.enemies.length - 1; j >= 0; j--) {
            const e = this.enemies[j];
            if (e.spawnTimer > 0) continue;
            if (dist(pr.x, pr.y, e.x, e.y) <= e.r + pr.r + 4) {
              this.damageEnemy(e, 2, "deflect");
              hit = true;
              break;
            }
          }
          if (hit) {
            this.projectiles.splice(i, 1);
          }
        } else {
          // Dash-deflect!
          if (isDashing) {
            const dSeg = pointToSegmentDist(pr.x, pr.y, prevPX, prevPY, p.x, p.y);
            if (dSeg <= pr.r + p.r + 14) {
              pr.friendly = true;
              pr.life = 2.4;
              pr.vx = p.dashDirX * 540;
              pr.vy = p.dashDirY * 540;
              this.audio.playDeflect();
              this.player.charge = Math.min(100, this.player.charge + 12);
              this.addScore(60, pr.x, pr.y - 12, "DEFLECT!", COLORS.cyan);
              this.spawnRing(pr.x, pr.y, 6, 30, COLORS.cyan, 2.5, 0.22);
              continue;
            }
          } else if (dist(pr.x, pr.y, p.x, p.y) < pr.r + p.r - 4) {
            this.projectiles.splice(i, 1);
            this.damagePlayer(pr.x, pr.y);
          }
        }
      }
    }

    updatePickups(rawDt) {
      const p = this.player;
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const pk = this.pickups[i];
        pk.life -= rawDt;
        pk.phase += rawDt * 6;
        if (pk.life <= 0) {
          this.pickups.splice(i, 1);
          continue;
        }

        const dx = p.x - pk.x;
        const dy = p.y - pk.y;
        const d = Math.hypot(dx, dy) || 1;
        const magnetR = pk.kind === "repair" ? 135 : 145;
        if (d < magnetR) {
          const pull = lerp(620, 120, d / magnetR);
          pk.vx += (dx / d) * pull * rawDt * 4.5;
          pk.vy += (dy / d) * pull * rawDt * 4.5;
        }
        const drag = Math.exp(-5.2 * rawDt);
        pk.vx *= drag;
        pk.vy *= drag;
        pk.x += pk.vx * rawDt;
        pk.y += pk.vy * rawDt;

        const maxR = this.arenaR - 14;
        const pr = Math.hypot(pk.x, pk.y);
        if (pr > maxR) {
          pk.x = (pk.x / pr) * maxR;
          pk.y = (pk.y / pr) * maxR;
        }

        if (d < p.r + pk.r + 8) {
          if (pk.kind === "repair") {
            const healed = p.hp < p.maxHp;
            if (healed) p.hp += 1;
            this.audio.playPickup(true);
            this.addScore(healed ? 120 : 200, pk.x, pk.y - 12, healed ? "+1 JEWEL" : "FULL +200", COLORS.emerald);
            this.spawnRing(pk.x, pk.y, 8, 42, COLORS.emerald, 2.5, 0.3);
          } else {
            p.charge = Math.min(100, p.charge + 6);
            this.comboTimer = Math.min(CFG.comboDuration, this.comboTimer + 0.6);
            this.score += 15 * this.combo;
            this.audio.playPickup(false);
            this.spawnParticles(pk.x, pk.y, 5, COLORS.cyan, 40, 110, 1.8, 0.24);
          }
          this.pickups.splice(i, 1);
        }
      }
    }

    // -----------------------------------------------------------------------
    // RENDERING
    // -----------------------------------------------------------------------
    render() {
      const ctx = this.ctx;
      ctx.save();
      ctx.scale(this.dpr, this.dpr);

      // Draw cached 2D hydroelectric turbine pit background & live water/turbine animation
      if (this.pitCache) {
        ctx.drawImage(this.pitCache.canvas, 0, 0, this.width, this.height);
        this.drawHydroPitDynamic(ctx);
      } else {
        const bgGrad = ctx.createRadialGradient(this.cx, this.cy, this.arenaR * 0.35, this.cx, this.cy, Math.max(this.width, this.height) * 0.72);
        bgGrad.addColorStop(0, "#142238");
        bgGrad.addColorStop(0.55, "#09111f");
        bgGrad.addColorStop(1, "#04070e");
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, this.width, this.height);
      }

      // Subtle screen shake
      const sx = this.shake > 0.2 ? (Math.random() * 2 - 1) * this.shake : 0;
      const sy = this.shake > 0.2 ? (Math.random() * 2 - 1) * this.shake : 0;

      ctx.translate(this.cx + sx, this.cy + sy);

      // Draw pre-rendered horological dial face & brushed brass bezel
      if (this.dialCache) {
        const half = this.dialCache.size / 2;
        ctx.drawImage(this.dialCache.canvas, -half, -half, this.dialCache.size, this.dialCache.size);
      }

      // Clip interior for under-glass clockwork & entities
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, this.arenaR * 0.992, 0, TWO_PI);
      ctx.clip();

      this.drawUnderGlassClockwork(ctx);
      this.drawFlywheel(ctx);
      this.drawConnectedCoil(ctx);
      this.drawLiveSubDials(ctx);
      this.drawPhaseGate(ctx);
      this.drawChronographHand(ctx);

      // Shockwave rings
      for (const rg of this.rings) {
        const alpha = clamp(rg.life / rg.maxLife, 0, 1);
        ctx.save();
        ctx.strokeStyle = rg.color;
        ctx.globalAlpha = alpha * 0.88;
        ctx.lineWidth = rg.width * (0.4 + alpha * 0.7);
        ctx.beginPath();
        ctx.arc(rg.x, rg.y, rg.r, 0, TWO_PI);
        ctx.stroke();
        ctx.restore();
      }

      // Pickups
      this.drawPickups(ctx);

      // Enemies
      this.drawEnemies(ctx);

      // Projectiles
      this.drawProjectiles(ctx);

      // Player G1301 Escapement Core
      if (this.state !== "title") {
        this.drawPlayer(ctx);
      }

      // Lightning arcs
      for (const arc of this.arcs) {
        const alpha = clamp(arc.life / arc.maxLife, 0, 1);
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = arc.color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = arc.width;
        ctx.shadowColor = arc.color;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        arc.pts.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        });
        ctx.stroke();
        ctx.restore();
      }

      // Particles
      for (const pt of this.particles) {
        const alpha = clamp(pt.life / pt.maxLife, 0, 1);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = pt.color;
        if (pt.spark) {
          ctx.shadowColor = pt.color;
          ctx.shadowBlur = 8;
        }
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.size * (0.4 + alpha * 0.7), 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }

      // Floating numeric callouts
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const tx of this.texts) {
        const alpha = clamp(tx.life / tx.maxLife, 0, 1);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = `700 ${tx.size}px "Consolas", "Courier New", monospace`;
        ctx.fillStyle = "rgba(5, 9, 16, 0.85)";
        ctx.fillText(tx.text, tx.x + 1, tx.y + 1.5);
        ctx.fillStyle = tx.color;
        ctx.fillText(tx.text, tx.x, tx.y);
        ctx.restore();
      }

      // Quartz Hold time-dilation crystalline inner rim
      if (this.state === "playing" && this.timeScale < 0.55) {
        const holdAmt = clamp((0.55 - this.timeScale) / 0.35, 0, 1);
        const vig = ctx.createRadialGradient(0, 0, this.arenaR * 0.45, 0, 0, this.arenaR);
        vig.addColorStop(0, "rgba(82, 229, 255, 0)");
        vig.addColorStop(1, `rgba(60, 185, 235, ${holdAmt * 0.22})`);
        ctx.fillStyle = vig;
        ctx.fillRect(-this.arenaR, -this.arenaR, this.arenaR * 2, this.arenaR * 2);
      }

      ctx.restore(); // end dial interior clip

      // Subtle center pivot cap hint on title screen
      if (this.state === "title") {
        ctx.beginPath();
        ctx.arc(0, 0, 9, 0, TWO_PI);
        ctx.fillStyle = COLORS.brassBright;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, 0, 4, 0, TWO_PI);
        ctx.fillStyle = COLORS.ruby;
        ctx.fill();
      }

      // Full-screen impact flash
      if (this.screenFlash > 0.01) {
        ctx.save();
        ctx.globalAlpha = this.screenFlash;
        ctx.fillStyle = this.flashColor;
        ctx.beginPath();
        ctx.arc(0, 0, this.arenaR * 1.02, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }

      ctx.restore();
    }

    drawHydroPitDynamic(ctx) {
      const pit = this.pitCache;
      if (!pit) return;
      const { chOffset, chW, turbR, tailY, tailH } = pit;
      const leftChX = this.cx - chOffset - chW * 0.5;
      const rightChX = this.cx + chOffset - chW * 0.5;

      // 1. Animated flowing water streaks in vertical aqueduct channels
      ctx.save();
      ctx.strokeStyle = "rgba(130, 235, 255, 0.24)";
      ctx.lineWidth = 2;
      const drawFlowStreaks = (x) => {
        if (x + chW < 0 || x > this.width) return;
        for (let i = 0; i < 4; i++) {
          const lx = x + ((i + 0.5) / 4) * chW;
          const phase = (this.pitFlow + i * 57) % 90;
          for (let y = -90 + phase; y < this.height; y += 90) {
            ctx.beginPath();
            ctx.moveTo(lx, y);
            ctx.lineTo(lx, y + 34);
            ctx.stroke();
          }
        }
      };
      drawFlowStreaks(leftChX);
      drawFlowStreaks(rightChX);

      // Horizontal flow streaks in lower tailrace channel
      if (tailY < this.height) {
        ctx.strokeStyle = "rgba(130, 235, 255, 0.2)";
        const hPhase = (this.pitFlow * 1.1) % 120;
        for (let row = 0; row < 2; row++) {
          const ry = tailY + ((row + 0.5) / 2) * tailH;
          for (let x = -120 + hPhase + row * 40; x < this.width; x += 120) {
            ctx.beginPath();
            ctx.moveTo(x, ry);
            ctx.lineTo(x + 48, ry);
            ctx.stroke();
          }
        }
      }
      ctx.restore();

      // 2. Spinning submerged hydroelectric runner turbines
      [
        { x: this.cx - chOffset, y: this.cy, dir: 1 },
        { x: this.cx + chOffset, y: this.cy, dir: -1 },
      ].forEach((t) => {
        if (t.x - turbR < -20 || t.x + turbR > this.width + 20) return;
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.rotate(this.pitTurbineAngle * t.dir);
        // 8 curved hydro turbine blades
        for (let b = 0; b < 8; b++) {
          ctx.save();
          ctx.rotate((b / 8) * TWO_PI);
          ctx.fillStyle = "rgba(72, 138, 178, 0.65)";
          ctx.strokeStyle = "rgba(160, 230, 255, 0.35)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(8, -4);
          ctx.quadraticCurveTo(turbR * 0.58, -turbR * 0.32, turbR * 0.9, -6);
          ctx.lineTo(turbR * 0.86, 8);
          ctx.quadraticCurveTo(turbR * 0.5, -4, 8, 5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
        // Central brass-and-steel hub cap
        ctx.fillStyle = "#223447";
        ctx.strokeStyle = "#d4ad5f";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, turbR * 0.24, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      });

      // 3. Pulsing electrical power nodes along conduits feeding the arena
      if (this.width > this.arenaR * 2.9) {
        const pulse = (this.pitFlow * 0.015) % 1;
        const nodes = [
          [this.cx - this.arenaR * 1.48, this.cy - this.arenaR * 0.56, this.cx - this.arenaR * 0.96, this.cy - this.arenaR * 0.34],
          [this.cx + this.arenaR * 1.48, this.cy - this.arenaR * 0.56, this.cx + this.arenaR * 0.96, this.cy - this.arenaR * 0.34],
          [this.cx - this.arenaR * 1.48, this.cy + this.arenaR * 0.58, this.cx - this.arenaR * 0.96, this.cy + this.arenaR * 0.34],
          [this.cx + this.arenaR * 1.48, this.cy + this.arenaR * 0.58, this.cx + this.arenaR * 0.96, this.cy + this.arenaR * 0.34],
        ];
        ctx.save();
        ctx.fillStyle = COLORS.cyan;
        ctx.shadowColor = COLORS.cyan;
        ctx.shadowBlur = 10;
        nodes.forEach(([x1, y1, x2, y2], idx) => {
          const t = (pulse + idx * 0.25) % 1;
          ctx.beginPath();
          ctx.arc(lerp(x1, x2, t), lerp(y1, y2, t), 3.2, 0, TWO_PI);
          ctx.fill();
        });
        ctx.restore();
      }
    }

    updateFlywheel(rawDt) {
      let torque = this.flywheelDrive;
      if (this.keys.has("KeyZ") || this.keys.has("BracketLeft")) torque -= 1;
      if (this.keys.has("KeyX") || this.keys.has("BracketRight")) torque += 1;
      torque = clamp(torque, -1, 1);

      const braking = this.flywheelBrake || this.keys.has("KeyB");

      if (braking) {
        this.flywheelVel *= Math.exp(-6.5 * rawDt);
        if (Math.abs(this.flywheelVel) < 0.03) this.flywheelVel = 0;
      } else if (torque !== 0) {
        // Smooth angular acceleration with high-inertia torque ramp
        this.flywheelVel = clamp(this.flywheelVel + torque * 7.8 * rawDt, -16, 16);
      } else {
        // Gentle coast-down friction
        this.flywheelVel *= Math.exp(-0.55 * rawDt);
      }

      this.flywheelAngle = normalizeAngle(this.flywheelAngle + this.flywheelVel * rawDt);

      // High-RPM flywheel passively feeds a trickle of charge into the Dynamo Coil
      if (this.state === "playing" && Math.abs(this.flywheelVel) > 1.2) {
        const bonus = (Math.abs(this.flywheelVel) / 16) * 6.5 * rawDt;
        this.player.charge = Math.min(100, this.player.charge + bonus);
      }

      // Update RPM readout in widget
      if (this.coilCooldown > 0) this.coilCooldown = Math.max(0, this.coilCooldown - rawDt);
      if (this.coilFlash > 0) this.coilFlash = Math.max(0, this.coilFlash - rawDt * 2.4);

      if (this.fwRpmValue) {
        const rpm = Math.round((Math.abs(this.flywheelVel) / TWO_PI) * 60);
        if (rpm !== this.uiFwRpm) {
          this.uiFwRpm = rpm;
          const dirSign = this.flywheelVel < -0.1 ? "-" : "";
          this.fwRpmValue.textContent = `${dirSign}${rpm} RPM`;
        }
      }
    }

    drawFlywheel(ctx) {
      const r = this.arenaR * 0.62;
      const speedNorm = clamp(Math.abs(this.flywheelVel) / 14, 0, 1);

      ctx.save();
      ctx.rotate(this.flywheelAngle);

      // Subtle kinetic glow aura at higher RPM
      if (speedNorm > 0.12) {
        ctx.save();
        ctx.strokeStyle = `rgba(82, 229, 255, ${speedNorm * 0.22})`;
        ctx.lineWidth = 6 + speedNorm * 6;
        ctx.shadowColor = COLORS.cyan;
        ctx.shadowBlur = 12 * speedNorm;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.94, 0, TWO_PI);
        ctx.stroke();
        ctx.restore();
      }

      // Heavy machined outer inertia rim
      ctx.strokeStyle = "rgba(182, 146, 78, 0.34)";
      ctx.lineWidth = Math.max(8, r * 0.085);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TWO_PI);
      ctx.stroke();

      ctx.strokeStyle = "rgba(246, 219, 160, 0.24)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, r + r * 0.042, 0, TWO_PI);
      ctx.stroke();

      // 6 curved steel-and-brass inertia spokes
      for (let i = 0; i < 6; i++) {
        ctx.save();
        ctx.rotate((i / 6) * TWO_PI);
        ctx.strokeStyle = "rgba(154, 174, 198, 0.22)";
        ctx.lineWidth = Math.max(5, r * 0.042);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(r * 0.16, 0);
        ctx.quadraticCurveTo(r * 0.52, r * 0.18, r * 0.94, 0);
        ctx.stroke();

        // Outer counterweight block on rim
        ctx.fillStyle = speedNorm > 0.5 ? "rgba(82, 229, 255, 0.42)" : "rgba(212, 173, 95, 0.38)";
        ctx.beginPath();
        ctx.arc(r, 0, Math.max(3, r * 0.032), 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }

      // Inner central flywheel hub collar
      ctx.fillStyle = "rgba(22, 34, 52, 0.48)";
      ctx.strokeStyle = "rgba(212, 173, 95, 0.36)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.16, 0, TWO_PI);
      ctx.fill();
      ctx.stroke();

      ctx.restore();
    }

    activateConnectedCoil() {
      if (this.coilCooldown > 0) return;

      const fwR = this.arenaR * 0.62;
      const coilAngle = -Math.PI * 0.25;
      const cx = Math.cos(coilAngle) * (fwR * 1.24);
      const cy = Math.sin(coilAngle) * (fwR * 1.24);
      const rimX = Math.cos(coilAngle) * fwR;
      const rimY = Math.sin(coilAngle) * fwR;

      const speedNorm = clamp(Math.abs(this.flywheelVel) / 14, 0.2, 1);
      const pulseR = this.arenaR * (0.28 + speedNorm * 0.42);

      // Draw kinetic energy from the flywheel to power the coil pulse
      this.flywheelVel *= 0.72;
      this.coilCooldown = 0.55;
      this.coilFlash = 1.0;

      if (this.state === "playing") {
        this.player.charge = Math.min(100, this.player.charge + 14 + speedNorm * 16);
      }

      this.audio.playPulse(speedNorm > 0.7);
      this.shake = Math.max(this.shake, 5 + speedNorm * 6);
      this.spawnArc(rimX, rimY, cx, cy, COLORS.cyanGlow, 0.24, 3.0);
      this.spawnRing(cx, cy, 12, pulseR, COLORS.cyan, 4.5, 0.44);
      this.spawnRing(cx, cy, 6, pulseR * 0.68, COLORS.brassBright, 2.5, 0.34);
      this.spawnParticles(cx, cy, 18, COLORS.cyan, 65, 220, 2.6, 0.42);
      this.spawnText(cx, cy - 26, speedNorm > 0.7 ? "SURGE PULSE!" : "COIL PULSE", COLORS.cyan, 13);

      // Affect active enemies & projectiles when in-game
      if (this.state === "playing") {
        for (let i = this.projectiles.length - 1; i >= 0; i--) {
          const pr = this.projectiles[i];
          if (!pr.friendly && dist(cx, cy, pr.x, pr.y) <= pulseR) {
            this.spawnParticles(pr.x, pr.y, 5, COLORS.cyan, 40, 120, 2, 0.28);
            this.projectiles.splice(i, 1);
          }
        }
        for (let i = this.enemies.length - 1; i >= 0; i--) {
          const e = this.enemies[i];
          if (e.spawnTimer > 0) continue;
          if (dist(cx, cy, e.x, e.y) <= pulseR + e.r) {
            this.spawnArc(cx, cy, e.x, e.y, COLORS.cyan, 0.22, 2.4);
            this.damageEnemy(e, speedNorm > 0.75 ? 2 : 1, "pulse");
          }
        }
      }
    }

    drawConnectedCoil(ctx) {
      const fwR = this.arenaR * 0.62;
      const coilAngle = -Math.PI * 0.25;
      const rimX = Math.cos(coilAngle) * fwR;
      const rimY = Math.sin(coilAngle) * fwR;
      const cx = Math.cos(coilAngle) * (fwR * 1.24);
      const cy = Math.sin(coilAngle) * (fwR * 1.24);
      const speedNorm = clamp(Math.abs(this.flywheelVel) / 14, 0, 1);
      const energy = clamp(speedNorm * 0.8 + this.coilFlash, 0, 1);

      ctx.save();

      // Thick copper coupling busbar linking flywheel rim -> induction coil
      ctx.strokeStyle = "#8a5a32";
      ctx.lineWidth = 7;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(rimX, rimY);
      ctx.lineTo(cx, cy);
      ctx.stroke();

      ctx.strokeStyle = `rgba(82, 229, 255, ${0.22 + energy * 0.65})`;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(rimX, rimY);
      ctx.lineTo(cx, cy);
      ctx.stroke();

      // Induction coil housing oriented along radial axis
      ctx.translate(cx, cy);
      ctx.rotate(coilAngle);

      // Steel core mounting bracket
      ctx.fillStyle = "#1a2636";
      ctx.strokeStyle = "#d4ad5f";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(-14, -17, 28, 34, 4);
      ctx.fill();
      ctx.stroke();

      // Stacked copper winding loops
      for (let i = -2; i <= 2; i++) {
        ctx.fillStyle = i % 2 === 0 ? "#c8753e" : "#9c5528";
        ctx.fillRect(-11, i * 6 - 2, 22, 4);
      }

      // Glowing central cyan energy capacitor filament
      ctx.fillStyle = energy > 0.7 ? COLORS.ivory : COLORS.cyan;
      ctx.shadowColor = COLORS.cyan;
      ctx.shadowBlur = 8 + energy * 16;
      ctx.beginPath();
      ctx.arc(0, 0, 4.5 + energy * 3.2, 0, TWO_PI);
      ctx.fill();

      // Circular cooldown ring around the connected [C] coil
      ctx.shadowBlur = 0;
      const cdFrac = clamp(1 - this.coilCooldown / 0.55, 0, 1);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(0, 0, 23, 0, TWO_PI);
      ctx.stroke();

      if (cdFrac > 0.01) {
        ctx.strokeStyle = cdFrac >= 0.99 ? COLORS.cyanGlow : COLORS.brassBright;
        ctx.shadowColor = cdFrac >= 0.99 ? COLORS.cyan : "transparent";
        ctx.shadowBlur = cdFrac >= 0.99 ? 10 : 0;
        ctx.lineWidth = 2.6;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(0, 0, 23, -HALF_PI, -HALF_PI + cdFrac * TWO_PI);
        ctx.stroke();
      }

      // Subtle key glyph hint beside the coil
      ctx.shadowBlur = 0;
      ctx.rotate(-coilAngle);
      ctx.font = `700 ${Math.max(8, Math.round(this.arenaR * 0.032))}px "Consolas", monospace`;
      ctx.textAlign = "center";
      ctx.fillStyle = `rgba(82, 229, 255, ${0.65 + energy * 0.35})`;
      ctx.fillText("[C]", 0, 29);

      ctx.restore();
    }

    drawUnderGlassClockwork(ctx) {
      for (const g of this.gears) {
        ctx.save();
        ctx.translate(g.ox * this.arenaR, g.oy * this.arenaR);
        ctx.rotate(g.angle);
        ctx.globalAlpha = g.alpha;
        const outerR = g.r * this.arenaR;
        drawGearShape(ctx, g.teeth, outerR, outerR * 0.87, outerR * 0.28);
        ctx.fillStyle = "#b58d46";
        ctx.fill("evenodd");
        ctx.strokeStyle = "rgba(246, 219, 160, 0.5)";
        ctx.lineWidth = 1;
        ctx.stroke();

        // Inner spokes ring
        ctx.beginPath();
        ctx.arc(0, 0, outerR * 0.62, 0, TWO_PI);
        ctx.strokeStyle = "rgba(8, 15, 26, 0.6)";
        ctx.lineWidth = outerR * 0.06;
        ctx.stroke();
        ctx.restore();
      }

      // Ambient drifting luminous brass dust motes
      for (const m of this.dust) {
        ctx.fillStyle = `rgba(244, 216, 149, ${m.alpha})`;
        ctx.beginPath();
        ctx.arc(Math.cos(m.a) * m.d * this.arenaR, Math.sin(m.a) * m.d * this.arenaR, m.s, 0, TWO_PI);
        ctx.fill();
      }
    }

    drawLiveSubDials(ctx) {
      const r = this.arenaR;
      const subR = r * 0.165;
      const subOffset = r * 0.43;
      const startA = Math.PI * 0.78;
      const spanA = Math.PI * 1.44;

      // Left sub-dial: DYNAMO COIL charge
      const chargeFrac = clamp(this.player.charge / 100, 0, 1);
      const coilAngle = startA + chargeFrac * spanA;
      this._drawSubNeedle(
        ctx,
        -subOffset,
        r * 0.05,
        subR,
        coilAngle,
        chargeFrac >= 0.99 ? COLORS.brassBright : chargeFrac >= 0.5 ? COLORS.cyan : COLORS.brass
      );

      // Right sub-dial: TIME SCALE velocity
      const timeFrac = clamp((this.timeScale - 0.15) / 1.15, 0, 1);
      const timeAngle = startA + timeFrac * spanA;
      this._drawSubNeedle(
        ctx,
        subOffset,
        r * 0.05,
        subR,
        timeAngle,
        timeFrac > 0.75 ? COLORS.amber : COLORS.ivory
      );
    }

    _drawSubNeedle(ctx, x, y, subR, angle, color) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, subR * 0.065);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-subR * 0.2, 0);
      ctx.lineTo(subR * 0.76, 0);
      ctx.stroke();
      ctx.fillStyle = COLORS.brassBright;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(2.5, subR * 0.1), 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }

    drawPhaseGate(ctx) {
      if (this.phaseGate.cooldown > 0) return;
      const { start, span, pulse } = this.phaseGate;
      const end = start + span;
      const glow = 0.65 + Math.sin(pulse) * 0.28;

      const pAng = normalizeAngle(Math.atan2(this.player.y, this.player.x));
      const pDist = Math.hypot(this.player.x, this.player.y);
      const playerInside =
        this.state === "playing" && pDist > this.arenaR * 0.24 && angleInArc(pAng, start, span);

      // Soft radial golden wedge zone showing player where to stand
      ctx.save();
      const grad = ctx.createRadialGradient(0, 0, this.arenaR * 0.24, 0, 0, this.arenaR * 0.96);
      grad.addColorStop(0, "rgba(246, 219, 160, 0)");
      grad.addColorStop(
        0.55,
        playerInside ? "rgba(82, 229, 255, 0.14)" : `rgba(246, 219, 160, ${0.075 * glow})`
      );
      grad.addColorStop(
        1,
        playerInside ? "rgba(82, 229, 255, 0.28)" : `rgba(246, 219, 160, ${0.22 * glow})`
      );
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, this.arenaR * 0.96, start, end);
      ctx.arc(0, 0, this.arenaR * 0.24, end, start, true);
      ctx.closePath();
      ctx.fill();

      // Bright outer rim arc indicator
      ctx.strokeStyle = playerInside ? COLORS.cyan : COLORS.brassBright;
      ctx.shadowColor = playerInside ? COLORS.cyan : COLORS.brassBright;
      ctx.shadowBlur = playerInside ? 18 : 12;
      ctx.lineWidth = playerInside ? 7 : 5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(0, 0, this.arenaR * 0.945, start, end);
      ctx.stroke();

      // Tiny "SYNC" badge centered along the arc
      const mid = start + span * 0.5;
      const lr = this.arenaR * 0.72;
      ctx.shadowBlur = 0;
      ctx.font = `700 ${Math.max(9, Math.round(this.arenaR * 0.036))}px "Consolas", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = playerInside ? COLORS.cyanGlow : `rgba(246, 219, 160, ${0.7 + glow * 0.25})`;
      ctx.fillText(playerInside ? "HOLD!" : "SYNC", Math.cos(mid) * lr, Math.sin(mid) * lr);
      ctx.restore();
    }

    drawChronographHand(ctx) {
      ctx.save();
      ctx.rotate(this.sweepAngle);

      // Subtle trailing sweep phosphor wedge
      const trailGrad = ctx.createLinearGradient(this.arenaR * 0.65, -24, this.arenaR * 0.65, 2);
      trailGrad.addColorStop(0, "rgba(255, 90, 82, 0)");
      trailGrad.addColorStop(1, "rgba(255, 90, 82, 0.2)");
      ctx.fillStyle = trailGrad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, this.arenaR * 0.96, -0.18, 0);
      ctx.closePath();
      ctx.fill();

      // Main sweeping needle (brass shaft + ruby tip)
      ctx.strokeStyle = "rgba(246, 219, 160, 0.62)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-this.arenaR * 0.16, 0);
      ctx.lineTo(this.arenaR * 0.95, 0);
      ctx.stroke();

      // Vermilion diamond tip
      ctx.fillStyle = COLORS.ruby;
      ctx.shadowColor = COLORS.ruby;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(this.arenaR * 0.96, 0);
      ctx.lineTo(this.arenaR * 0.87, -4.5);
      ctx.lineTo(this.arenaR * 0.84, 0);
      ctx.lineTo(this.arenaR * 0.87, 4.5);
      ctx.closePath();
      ctx.fill();

      // Counterweight ring
      ctx.shadowBlur = 0;
      ctx.strokeStyle = COLORS.brass;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(-this.arenaR * 0.18, 0, 5.5, 0, TWO_PI);
      ctx.stroke();

      ctx.restore();

      // =====================================================================
      // 2. RPM / TORQUE HAND (Cyan) — clamped to [-120°, +120°] with stop pins
      // =====================================================================
      const rpmR = this.arenaR * 0.68;
      const rpmMin = -HALF_PI - (Math.PI * 2) / 3;
      const rpmMax = -HALF_PI + (Math.PI * 2) / 3;
      const rpmNorm = clamp(this.flywheelVel / 16, -1, 1);
      const rpmAngle = -HALF_PI + rpmNorm * ((Math.PI * 2) / 3);
      const rpmAtLimit = Math.abs(rpmNorm) >= 0.96;

      ctx.save();
      // Dashed range track
      ctx.strokeStyle = rpmAtLimit ? "rgba(255, 90, 82, 0.5)" : "rgba(82, 229, 255, 0.2)";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.arc(0, 0, rpmR, rpmMin, rpmMax);
      ctx.stroke();
      ctx.setLineDash([]);

      // Hard limit stop pins at MIN / MAX
      [rpmMin, rpmMax].forEach((limA) => {
        const lx = Math.cos(limA) * rpmR;
        const ly = Math.sin(limA) * rpmR;
        ctx.fillStyle = rpmAtLimit ? COLORS.ruby : "rgba(255, 90, 82, 0.65)";
        ctx.shadowColor = COLORS.ruby;
        ctx.shadowBlur = rpmAtLimit ? 10 : 0;
        ctx.beginPath();
        ctx.arc(lx, ly, 3.6, 0, TWO_PI);
        ctx.fill();
      });
      ctx.shadowBlur = 0;

      // Cyan Torque Needle
      ctx.rotate(rpmAngle);
      ctx.strokeStyle = rpmAtLimit ? COLORS.ruby : COLORS.cyan;
      ctx.shadowColor = rpmAtLimit ? COLORS.ruby : COLORS.cyan;
      ctx.shadowBlur = 8;
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-this.arenaR * 0.12, 0);
      ctx.lineTo(rpmR * 0.96, 0);
      ctx.stroke();
      ctx.restore();

      // =====================================================================
      // 3. COIL RESERVE HAND (Brass Sword) — clamped to [0%..100%] upper arc
      // =====================================================================
      const coilR = this.arenaR * 0.5;
      const coilStart = -Math.PI * 0.85;
      const coilEnd = -Math.PI * 0.15;
      const coilNorm = clamp(this.player.charge / 100, 0, 1);
      const coilAngle = lerp(coilStart, coilEnd, coilNorm);
      const coilAtMax = coilNorm >= 0.99;

      ctx.save();
      ctx.strokeStyle = coilAtMax ? "rgba(246, 219, 160, 0.65)" : "rgba(212, 173, 95, 0.24)";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, coilR, coilStart, coilEnd);
      ctx.stroke();

      // Active filled progress arc
      ctx.strokeStyle = coilAtMax ? COLORS.cyanGlow : COLORS.brassBright;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(0, 0, coilR, coilStart, coilAngle);
      ctx.stroke();

      // MIN / MAX limit labels
      ctx.font = `700 ${Math.max(8, Math.round(this.arenaR * 0.028))}px "Consolas", monospace`;
      ctx.textAlign = "center";
      ctx.fillStyle = "rgba(212, 173, 95, 0.6)";
      ctx.fillText("0%", Math.cos(coilStart) * (coilR + 14), Math.sin(coilStart) * (coilR + 14));
      ctx.fillStyle = coilAtMax ? COLORS.cyanGlow : "rgba(246, 219, 160, 0.8)";
      ctx.fillText("MAX", Math.cos(coilEnd) * (coilR + 16), Math.sin(coilEnd) * (coilR + 16));

      // Brass Sword Hand
      ctx.rotate(coilAngle);
      ctx.fillStyle = coilAtMax ? COLORS.cyanGlow : COLORS.brassBright;
      ctx.beginPath();
      ctx.moveTo(coilR * 0.95, 0);
      ctx.lineTo(0, -3.5);
      ctx.lineTo(-this.arenaR * 0.08, 0);
      ctx.lineTo(0, 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Central Multi-Hand Pivot Cap
      ctx.save();
      ctx.fillStyle = COLORS.brassBright;
      ctx.beginPath();
      ctx.arc(0, 0, 6.5, 0, TWO_PI);
      ctx.fill();
      ctx.fillStyle = COLORS.ruby;
      ctx.beginPath();
      ctx.arc(0, 0, 2.8, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }

    drawPickups(ctx) {
      for (const pk of this.pickups) {
        const pulse = 1 + Math.sin(pk.phase) * 0.18;
        ctx.save();
        ctx.translate(pk.x, pk.y);
        if (pk.kind === "repair") {
          ctx.shadowColor = COLORS.emerald;
          ctx.shadowBlur = 12;
          ctx.fillStyle = COLORS.emerald;
          ctx.rotate(pk.phase * 0.35);
          ctx.beginPath();
          for (let i = 0; i < 4; i++) {
            const a = i * HALF_PI;
            ctx.lineTo(Math.cos(a) * pk.r * pulse, Math.sin(a) * pk.r * pulse);
            ctx.lineTo(Math.cos(a + Math.PI / 4) * pk.r * 0.45, Math.sin(a + Math.PI / 4) * pk.r * 0.45);
          }
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = COLORS.ivory;
          ctx.beginPath();
          ctx.arc(0, 0, 3, 0, TWO_PI);
          ctx.fill();
        } else {
          ctx.shadowColor = COLORS.cyan;
          ctx.shadowBlur = 8;
          ctx.fillStyle = COLORS.cyanGlow;
          ctx.rotate(Math.PI / 4);
          const s = pk.r * 0.85 * pulse;
          ctx.fillRect(-s, -s, s * 2, s * 2);
        }
        ctx.restore();
      }
    }

    drawEnemies(ctx) {
      for (const e of this.enemies) {
        ctx.save();
        ctx.translate(e.x, e.y);

        // Blueprint spawn telegraph ring
        if (e.spawnTimer > 0) {
          const prog = 1 - e.spawnTimer / e.maxSpawn;
          ctx.strokeStyle = e.type === "warden" ? COLORS.brassBright : COLORS.ruby;
          ctx.globalAlpha = 0.25 + prog * 0.65;
          ctx.setLineDash([5, 5]);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(0, 0, e.r * (1.85 - prog * 0.8), 0, TWO_PI);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(0, 0, e.r * prog, 0, TWO_PI);
          ctx.fillStyle = e.type === "warden" ? "rgba(246,219,160,0.14)" : "rgba(255,90,82,0.16)";
          ctx.fill();
          ctx.restore();
          continue;
        }

        const isFlashing = e.flash > 0;

        if (e.type === "mite") {
          ctx.rotate(e.angle);
          drawGearShape(ctx, 8, e.r + 2, e.r * 0.72, e.r * 0.3);
          ctx.fillStyle = isFlashing ? COLORS.ivory : COLORS.brass;
          ctx.fill("evenodd");
          ctx.strokeStyle = COLORS.brassDark;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          // Glowing ruby jewel core
          ctx.fillStyle = isFlashing ? COLORS.cyan : COLORS.ruby;
          ctx.shadowColor = COLORS.ruby;
          ctx.shadowBlur = 8;
          ctx.beginPath();
          ctx.arc(0, 0, e.r * 0.32, 0, TWO_PI);
          ctx.fill();
        } else if (e.type === "pendulum") {
          // Draw telegraph line during charge state
          if (e.aiState === "charge") {
            ctx.save();
            ctx.rotate(e.aimAngle);
            ctx.strokeStyle = "rgba(255, 90, 82, 0.58)";
            ctx.setLineDash([6, 6]);
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(e.r + 4, 0);
            ctx.lineTo(this.arenaR * 0.72, 0);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
          }

          ctx.rotate(e.aiState === "charge" ? e.aimAngle : e.angle);
          ctx.fillStyle = isFlashing ? COLORS.ivory : "#251a22";
          ctx.strokeStyle = e.aiState === "lunge" ? COLORS.ruby : COLORS.copper;
          ctx.lineWidth = 3;
          ctx.shadowColor = e.aiState === "lunge" ? COLORS.ruby : "transparent";
          ctx.shadowBlur = e.aiState === "lunge" ? 14 : 0;
          ctx.beginPath();
          ctx.moveTo(e.r + 5, 0);
          ctx.lineTo(-e.r * 0.7, -e.r * 0.9);
          ctx.lineTo(-e.r * 0.35, 0);
          ctx.lineTo(-e.r * 0.7, e.r * 0.9);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          // Hot core
          ctx.fillStyle = COLORS.ruby;
          ctx.beginPath();
          ctx.arc(0, 0, 5, 0, TWO_PI);
          ctx.fill();
        } else if (e.type === "turret") {
          // Heavy octagonal brass coil base
          ctx.beginPath();
          for (let k = 0; k < 8; k++) {
            const a = (k / 8) * TWO_PI + Math.PI / 8;
            const px = Math.cos(a) * e.r;
            const py = Math.sin(a) * e.r;
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle = isFlashing ? COLORS.ivory : "#1f2735";
          ctx.fill();
          ctx.strokeStyle = COLORS.copper;
          ctx.lineWidth = 2.5;
          ctx.stroke();

          // Barrel aiming at player
          ctx.rotate(e.angle);
          ctx.fillStyle = COLORS.brass;
          ctx.fillRect(0, -4.5, e.r + 6, 9);
          ctx.strokeStyle = COLORS.brassDark;
          ctx.lineWidth = 1;
          ctx.strokeRect(0, -4.5, e.r + 6, 9);

          // Glowing charge filament core
          ctx.fillStyle = e.coilGlow > 0.72 ? COLORS.ivory : COLORS.amber;
          ctx.shadowColor = COLORS.amber;
          ctx.shadowBlur = 6 + e.coilGlow * 14;
          ctx.beginPath();
          ctx.arc(0, 0, 5 + e.coilGlow * 4, 0, TWO_PI);
          ctx.fill();
        } else if (e.type === "warden") {
          // Outer rotating segmented brass armor plates (3 slots with open gaps)
          ctx.save();
          ctx.rotate(e.shieldAngle);
          for (let s = 0; s < 3; s++) {
            if (!e.shields[s]) continue;
            const a0 = s * (TWO_PI / 3);
            const a1 = a0 + (TWO_PI / 3) * 0.62;
            ctx.strokeStyle = isFlashing ? COLORS.ivory : COLORS.brassBright;
            ctx.lineWidth = 9;
            ctx.lineCap = "round";
            ctx.shadowColor = "rgba(246, 219, 160, 0.45)";
            ctx.shadowBlur = 8;
            ctx.beginPath();
            ctx.arc(0, 0, e.r + 4, a0, a1);
            ctx.stroke();
            ctx.strokeStyle = COLORS.brassDark;
            ctx.lineWidth = 2;
            ctx.stroke();
          }
          ctx.restore();

          // Counter-rotating inner gear crown
          ctx.save();
          ctx.rotate(-e.shieldAngle * 1.4);
          drawGearShape(ctx, 12, e.r - 4, e.r - 11, e.r * 0.36);
          ctx.fillStyle = isFlashing ? COLORS.ivory : "#2c3442";
          ctx.fill("evenodd");
          ctx.strokeStyle = COLORS.copper;
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();

          // Exposed pulsing ruby/cyan core
          ctx.shadowColor = COLORS.ruby;
          ctx.shadowBlur = 16;
          ctx.fillStyle = isFlashing ? COLORS.ivory : COLORS.ruby;
          ctx.beginPath();
          ctx.arc(0, 0, e.r * 0.34, 0, TWO_PI);
          ctx.fill();

          // Mini HP pips arc underneath Warden
          ctx.shadowBlur = 0;
          for (let h = 0; h < e.maxHp; h++) {
            const ang = HALF_PI + (h - (e.maxHp - 1) / 2) * 0.24;
            ctx.fillStyle = h < e.hp ? COLORS.ruby : "rgba(255,255,255,0.18)";
            ctx.beginPath();
            ctx.arc(Math.cos(ang) * (e.r + 16), Math.sin(ang) * (e.r + 16), 3.2, 0, TWO_PI);
            ctx.fill();
          }
        }

        ctx.restore();
      }
    }

    drawProjectiles(ctx) {
      for (const pr of this.projectiles) {
        ctx.save();
        ctx.translate(pr.x, pr.y);
        const color = pr.friendly ? COLORS.cyan : COLORS.amber;
        ctx.shadowColor = color;
        ctx.shadowBlur = 12;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(0, 0, pr.r, 0, TWO_PI);
        ctx.fill();
        ctx.fillStyle = COLORS.ivory;
        ctx.beginPath();
        ctx.arc(0, 0, pr.r * 0.45, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }
    }

    drawPlayer(ctx) {
      const p = this.player;

      // Energy trail
      for (let i = 1; i < p.trail.length; i++) {
        const a = p.trail[i - 1];
        const b = p.trail[i];
        const frac = i / p.trail.length;
        ctx.strokeStyle = b.dash
          ? `rgba(82, 229, 255, ${frac * 0.85})`
          : `rgba(82, 229, 255, ${frac * 0.3})`;
        ctx.lineWidth = (b.dash ? 16 : 9) * frac;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }

      // Diegetic charge halo & dash pips
      ctx.save();
      ctx.translate(p.x, p.y);

      const chargeFrac = clamp(p.charge / 100, 0, 1);
      ctx.strokeStyle = "rgba(255,255,255,0.12)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, p.r + 11, 0, TWO_PI);
      ctx.stroke();

      if (chargeFrac > 0.01) {
        ctx.strokeStyle = chargeFrac >= 0.99 ? COLORS.brassBright : COLORS.cyan;
        ctx.shadowColor = chargeFrac >= 0.99 ? COLORS.brassBright : COLORS.cyan;
        ctx.shadowBlur = chargeFrac >= 0.5 ? 10 : 4;
        ctx.lineWidth = chargeFrac >= 0.99 ? 3.8 : 3;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(0, 0, p.r + 11, -HALF_PI, -HALF_PI + chargeFrac * TWO_PI);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;

      // 2 diegetic dash pips beneath core
      for (let i = 0; i < CFG.dashCharges; i++) {
        const px = (i - 0.5) * 14;
        const py = p.r + 20;
        const full = i < p.dashCharges;
        ctx.fillStyle = full ? COLORS.cyanGlow : "rgba(82, 229, 255, 0.2)";
        ctx.strokeStyle = "rgba(10, 20, 34, 0.85)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(px, py, full ? 3.2 : 2.6, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();
      }

      // Blink softly when invulnerable
      if (p.invuln > 0 && Math.floor(p.invuln * 18) % 2 === 0) {
        ctx.globalAlpha = 0.45;
      }

      // Animated Mechanical Energy Token (outer toothed gear + orbiting coil nodes)
      const tokenSpin = this.elapsed * (1.8 + this.timeScale * 2.6);
      const tokenPulse = 1 + Math.sin(this.elapsed * 7.5) * 0.08;

      if (p.dashTimer > 0) {
        ctx.save();
        ctx.rotate(p.angle);
        ctx.scale(1.28, 0.8);
        ctx.rotate(-p.angle);
      }

      // Outer counter-rotating toothed brass gear ring
      ctx.save();
      ctx.rotate(-tokenSpin);
      drawGearShape(ctx, 10, p.r + 3.5, p.r + 0.2, p.r * 0.72);
      ctx.fillStyle = p.dashTimer > 0 ? COLORS.cyanGlow : "#a8833d";
      ctx.fill("evenodd");
      ctx.strokeStyle = "rgba(25, 18, 8, 0.78)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      // Dual orbiting magnetic energy nodes
      for (let k = 0; k < 2; k++) {
        const oa = tokenSpin * 1.45 + k * Math.PI;
        const ox = Math.cos(oa) * (p.r + 6.5);
        const oy = Math.sin(oa) * (p.r + 6.5);
        ctx.fillStyle = k === 0 ? COLORS.cyan : COLORS.brassBright;
        ctx.shadowColor = k === 0 ? COLORS.cyan : COLORS.brassBright;
        ctx.shadowBlur = 9;
        ctx.beginPath();
        ctx.arc(ox, oy, 2.7, 0, TWO_PI);
        ctx.fill();
      }
      ctx.shadowBlur = 0;

      // Rotating directional aim prow (tracks mouse or keyboard movement)
      ctx.rotate(p.angle);
      ctx.fillStyle = p.dashTimer > 0 ? COLORS.cyanGlow : COLORS.brassBright;
      ctx.beginPath();
      ctx.moveTo(p.r + 9, 0);
      ctx.lineTo(p.r * 0.2, -p.r * 0.52);
      ctx.lineTo(p.r * 0.2, p.r * 0.52);
      ctx.closePath();
      ctx.fill();

      // Main machined brass token coin body
      const bodyGrad = ctx.createRadialGradient(-4, -4, 2, 0, 0, p.r);
      bodyGrad.addColorStop(0, "#fff2cf");
      bodyGrad.addColorStop(0.55, "#c99d4a");
      bodyGrad.addColorStop(1, "#5c4119");
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.arc(0, 0, p.r * 0.92, 0, TWO_PI);
      ctx.fill();
      ctx.strokeStyle = "#3a2810";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Recessed inner mechanical rivets
      ctx.fillStyle = "#4d3515";
      for (let rIdx = 0; rIdx < 4; rIdx++) {
        const ra = (rIdx / 4) * TWO_PI + Math.PI / 4;
        ctx.beginPath();
        ctx.arc(Math.cos(ra) * (p.r * 0.7), Math.sin(ra) * (p.r * 0.7), 1.35, 0, TWO_PI);
        ctx.fill();
      }

      // Pulsing glowing cyan energy core aperture
      ctx.fillStyle = COLORS.cyan;
      ctx.shadowColor = COLORS.cyan;
      ctx.shadowBlur = p.dashTimer > 0 ? 22 : 12;
      ctx.beginPath();
      ctx.arc(0, 0, p.r * 0.48 * tokenPulse, 0, TWO_PI);
      ctx.fill();

      ctx.fillStyle = COLORS.ivory;
      ctx.beginPath();
      ctx.arc(-1.2, -1.2, p.r * 0.2, 0, TWO_PI);
      ctx.fill();

      if (p.dashTimer > 0) {
        ctx.restore();
      }

      ctx.restore();
    }
  }

  // Boot the game
  window.addEventListener("DOMContentLoaded", () => {
    window.g1301Game = new DynamoChronographGame();
  });
})();
