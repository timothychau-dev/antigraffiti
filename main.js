(() => {
  "use strict";

  // === CONFIGURATION & STATE ===
  const GRID_COLS = 48;
  const GRID_ROWS = 32;
  const GHOST_SHIFT_Y = -16; // Buffed tags leave a ghost shifted upward
  const MURAL_REVEAL_THRESHOLD = 0.28; // Fraction of buff coat worn to trigger once-only reaction

  const state = {
    mode: "spray", // "spray" | "clean"
    color: "#ff2e88",
    width: 0,
    height: 0,
    dpr: 1,
    isPointerDown: false,
    activePointerId: null,
    lastX: 0,
    lastY: 0,
    dwellAccum: 0,
    hasSprayedEver: false,
    sprayedSinceClean: false,
    muralReacted: false,
    muralEyeOpened: false,
    lastWhisperTime: -Infinity,
    whisperIndex: 0,
    muralFirstPeekShown: false,
    muralRect: { x: 0, y: 0, w: 0, h: 0 },
    muralAnchors: {
      eyeX: 0,
      eyeY: 0,
      eyeR: 16,
      stars: [],
      petalOrigins: []
    },
    paintGrid: new Float32Array(GRID_COLS * GRID_ROWS),
    buffGrid: new Float32Array(GRID_COLS * GRID_ROWS),
    buffTotalCells: 1,
    activeDrips: [],
    mistParticles: [],
    muralAnim: null
  };

  // === DOM & CANVAS SETUP ===
  const stage = document.getElementById("wall-stage");
  const cursorEl = document.getElementById("custom-cursor");
  const whisperEl = document.getElementById("wall-whisper");
  const swatchesWrap = document.querySelector(".swatches");
  const modeButtons = Array.from(document.querySelectorAll(".mode-btn"));
  const swatchButtons = Array.from(document.querySelectorAll(".swatch"));

  const layers = {
    brick: document.getElementById("layer-brick"),
    mural: document.getElementById("layer-mural"),
    buff: document.getElementById("layer-buff"),
    ghost: document.getElementById("layer-ghost"),
    paint: document.getElementById("layer-paint"),
    fx: document.getElementById("layer-fx"),
    lighting: document.getElementById("layer-lighting")
  };

  const ctx = {
    brick: layers.brick.getContext("2d"),
    mural: layers.mural.getContext("2d"),
    buff: layers.buff.getContext("2d"),
    ghost: layers.ghost.getContext("2d"),
    paint: layers.paint.getContext("2d"),
    fx: layers.fx.getContext("2d"),
    lighting: layers.lighting.getContext("2d")
  };

  // Reusable small offscreen scratch canvas for extracting chalky buffed ghosts
  const scratchCanvas = document.createElement("canvas");
  const scratchCtx = scratchCanvas.getContext("2d", { willReadFrequently: true });
  const SCRATCH_W = 104;
  const SCRATCH_H = 72;

  // Deterministic PRNG for consistent wall bricks & mural composition across resizes
  function createRng(seed) {
    let a = seed >>> 0;
    return function next() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hexToRgb(hex) {
    const clean = hex.replace("#", "");
    const n = parseInt(clean, 16);
    return {
      r: (n >> 16) & 255,
      g: (n >> 8) & 255,
      b: n & 255
    };
  }

  function rgbaStr(rgb, alpha) {
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function computeMuralRect(w, h) {
    const padTop = w < 640 ? 94 : 88;
    const padBottom = Math.max(38, h * 0.06);
    const availH = Math.max(200, h - padTop - padBottom);
    const mw = Math.min(w * 0.78, 920);
    const mh = Math.min(availH * 0.88, 620);
    return {
      x: Math.round((w - mw) * 0.5),
      y: Math.round(padTop + (availH - mh) * 0.48),
      w: Math.round(mw),
      h: Math.round(mh)
    };
  }

  // === PROCEDURAL BRICK WALL (LAYER 1) ===
  function drawBrickWall(targetCtx, w, h) {
    const rng = createRng(40917);

    // Deep mortar base
    targetCtx.fillStyle = "#141115";
    targetCtx.fillRect(0, 0, w, h);

    const brickH = clamp(Math.round(h / 24), 20, 29);
    const brickW = Math.round(brickH * 2.55);
    const mortar = 3;

    const palette = [
      [68, 34, 29],
      [79, 39, 31],
      [58, 31, 28],
      [90, 46, 35],
      [51, 32, 34],
      [64, 38, 36]
    ];

    let row = 0;
    for (let y = -4; y < h + brickH; y += brickH + mortar) {
      const stagger = (row % 2) * (brickW * 0.5);
      let x = -stagger - rng() * 14;
      while (x < w + brickW) {
        const bw = brickW + Math.round((rng() - 0.5) * 6);
        const bh = brickH + (rng() > 0.7 ? 1 : 0);
        const base = palette[Math.floor(rng() * palette.length)];
        const shade = (rng() - 0.5) * 16;

        // Slight warm sodium lift on left, cool slate tint on right
        const nx = clamp(x / Math.max(1, w), 0, 1);
        const ny = clamp(y / Math.max(1, h), 0, 1);
        const sodiumBoost = Math.pow(1 - nx, 1.8) * Math.pow(1 - ny * 0.7, 1.3) * 32;
        const moonBoost = Math.pow(nx, 1.8) * Math.pow(1 - ny * 0.65, 1.3) * 22;

        const r = clamp(Math.round(base[0] + shade + sodiumBoost), 16, 155);
        const g = clamp(Math.round(base[1] + shade * 0.8 + sodiumBoost * 0.55 + moonBoost * 0.55), 14, 120);
        const b = clamp(Math.round(base[2] + shade * 0.7 + moonBoost * 1.15), 14, 128);

        targetCtx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        targetCtx.fillRect(x, y, bw, bh);

        // Subtle brick bevel: top/side highlight and bottom recessed edge
        targetCtx.fillStyle = "rgba(255, 226, 195, 0.045)";
        targetCtx.fillRect(x, y, bw, 2);
        targetCtx.fillStyle = "rgba(0, 0, 0, 0.28)";
        targetCtx.fillRect(x, y + bh - 2, bw, 2);

        // Weathered pitting / soot flecks on brick surface
        const flecks = 3 + Math.floor(rng() * 5);
        for (let i = 0; i < flecks; i++) {
          const fx = x + 3 + rng() * Math.max(2, bw - 6);
          const fy = y + 3 + rng() * Math.max(2, bh - 6);
          targetCtx.fillStyle = rng() > 0.45 ? "rgba(10, 8, 12, 0.22)" : "rgba(180, 145, 125, 0.08)";
          targetCtx.fillRect(fx, fy, 1 + rng() * 3, 1 + rng() * 2);
        }

        x += bw + mortar;
      }
      row++;
    }

    // Subtle alley dampness & grime near the ground
    const groundGrad = targetCtx.createLinearGradient(0, h * 0.78, 0, h);
    groundGrad.addColorStop(0, "rgba(8, 9, 13, 0)");
    groundGrad.addColorStop(0.75, "rgba(8, 9, 13, 0.42)");
    groundGrad.addColorStop(1, "rgba(5, 6, 9, 0.85)");
    targetCtx.fillStyle = groundGrad;
    targetCtx.fillRect(0, h * 0.78, w, h * 0.22);

    // Environmental detail 1: Faded torn wheatpaste poster corner (lower left)
    drawTornPoster(targetCtx, w, h, rng);

    // Environmental detail 2: Rusted vertical drainpipe along right wall edge
    drawDrainpipe(targetCtx, w, h, rng);
  }

  function drawTornPoster(targetCtx, w, h, rng) {
    const px = Math.round(Math.max(14, w * 0.025));
    const pw = Math.round(clamp(w * 0.095, 58, 108));
    const ph = Math.round(pw * 1.32);
    const py = Math.round(h - ph - Math.max(28, h * 0.06));

    targetCtx.save();

    // Dried wheatpaste halo on the brick
    targetCtx.fillStyle = "rgba(195, 182, 145, 0.09)";
    targetCtx.beginPath();
    targetCtx.roundRect(px - 6, py - 5, pw + 12, ph + 10, 4);
    targetCtx.fill();

    // Torn paper silhouette
    targetCtx.beginPath();
    targetCtx.moveTo(px, py);
    targetCtx.lineTo(px + pw * 0.82, py + 2);
    targetCtx.lineTo(px + pw * 0.72, py + ph * 0.24);
    targetCtx.lineTo(px + pw * 0.94, py + ph * 0.42);
    targetCtx.lineTo(px + pw * 0.62, py + ph * 0.68);
    targetCtx.lineTo(px + pw * 0.48, py + ph * 0.96);
    targetCtx.lineTo(px, py + ph * 0.91);
    targetCtx.closePath();

    const paperGrad = targetCtx.createLinearGradient(px, py, px + pw, py + ph);
    paperGrad.addColorStop(0, "rgba(196, 182, 152, 0.48)");
    paperGrad.addColorStop(1, "rgba(132, 120, 102, 0.32)");
    targetCtx.fillStyle = paperGrad;
    targetCtx.fill();

    // Faded poster ink remnants (clipped inside torn silhouette)
    targetCtx.clip();
    targetCtx.fillStyle = "rgba(42, 34, 38, 0.35)";
    targetCtx.fillRect(px + 8, py + 12, pw * 0.56, 7);
    targetCtx.fillRect(px + 8, py + 24, pw * 0.4, 4);
    targetCtx.beginPath();
    targetCtx.arc(px + pw * 0.34, py + ph * 0.56, pw * 0.2, 0, Math.PI * 2);
    targetCtx.strokeStyle = "rgba(155, 68, 48, 0.32)";
    targetCtx.lineWidth = 2.5;
    targetCtx.stroke();

    // Slight paper fold shadow
    targetCtx.strokeStyle = "rgba(255, 240, 210, 0.22)";
    targetCtx.lineWidth = 1;
    for (let i = 0; i < 6; i++) {
      const sy = py + rng() * ph;
      targetCtx.beginPath();
      targetCtx.moveTo(px, sy);
      targetCtx.lineTo(px + pw * 0.8, sy + (rng() - 0.5) * 8);
      targetCtx.stroke();
    }

    targetCtx.restore();
  }

  function drawDrainpipe(targetCtx, w, h, rng) {
    const pipeW = w < 640 ? 15 : 22;
    const pipeX = w - (w < 640 ? 22 : 44);

    // Pipe cast shadow on bricks
    targetCtx.fillStyle = "rgba(5, 6, 10, 0.55)";
    targetCtx.fillRect(pipeX - 7, 0, pipeW + 10, h);

    // Cylindrical pipe body (dark cast iron with cool moonlight rim on left & subtle rust)
    const pipeGrad = targetCtx.createLinearGradient(pipeX, 0, pipeX + pipeW, 0);
    pipeGrad.addColorStop(0, "#3f4c5c");
    pipeGrad.addColorStop(0.24, "#242933");
    pipeGrad.addColorStop(0.7, "#16181f");
    pipeGrad.addColorStop(1, "#0b0c10");
    targetCtx.fillStyle = pipeGrad;
    targetCtx.fillRect(pipeX, 0, pipeW, h);

    // Rust patches & streaks
    for (let i = 0; i < 16; i++) {
      const ry = rng() * h;
      const rh = 18 + rng() * 54;
      const rx = pipeX + rng() * (pipeW * 0.65);
      targetCtx.fillStyle = `rgba(116, 56, 28, ${0.18 + rng() * 0.22})`;
      targetCtx.fillRect(rx, ry, 2 + rng() * 4, rh);
    }

    // Iron mounting brackets along wall
    const step = Math.round(h / 4.2);
    for (let by = Math.round(step * 0.55); by < h - 40; by += step) {
      targetCtx.fillStyle = "#1b1d24";
      targetCtx.fillRect(pipeX - 5, by, pipeW + 10, 7);
      targetCtx.fillStyle = "rgba(134, 179, 232, 0.22)";
      targetCtx.fillRect(pipeX - 5, by, pipeW + 10, 1.5);
    }
  }

  // === PROCEDURAL HIDDEN MURAL (LAYER 2) ===
  function drawMural(targetCtx, w, h) {
    targetCtx.clearRect(0, 0, w, h);
    const rect = state.muralRect;
    const cx = rect.x + rect.w * 0.5;
    const cy = rect.y + rect.h * 0.47;
    const scale = Math.min(rect.w / 700, rect.h / 460);
    const rng = createRng(88213);

    targetCtx.save();

    // Organic painted mural silhouette (softly weathered border onto brick)
    targetCtx.beginPath();
    const borderPts = 36;
    for (let i = 0; i <= borderPts; i++) {
      const t = (i / borderPts) * Math.PI * 2;
      const jitter = 0.94 + Math.sin(t * 5) * 0.03 + Math.cos(t * 9) * 0.02;
      const rx = cx + Math.cos(t) * (rect.w * 0.51) * jitter;
      const ry = rect.y + rect.h * 0.5 + Math.sin(t) * (rect.h * 0.51) * jitter;
      if (i === 0) targetCtx.moveTo(rx, ry);
      else targetCtx.lineTo(rx, ry);
    }
    targetCtx.closePath();
    targetCtx.clip();

    // Deep night-indigo to smoky teal mural backdrop
    const skyGrad = targetCtx.createRadialGradient(cx, cy - 20 * scale, 20 * scale, cx, cy, rect.w * 0.58);
    skyGrad.addColorStop(0, "#1d314d");
    skyGrad.addColorStop(0.55, "#111c30");
    skyGrad.addColorStop(1, "#0b111e");
    targetCtx.fillStyle = skyGrad;
    targetCtx.fillRect(rect.x - 10, rect.y - 10, rect.w + 20, rect.h + 20);

    // Celestial concentric halo rings behind the moth
    targetCtx.strokeStyle = "rgba(226, 186, 108, 0.2)";
    targetCtx.lineWidth = 1.4 * scale;
    [125, 168, 212].forEach((radius, idx) => {
      targetCtx.beginPath();
      if (idx === 1) targetCtx.setLineDash([6 * scale, 6 * scale]);
      else targetCtx.setLineDash([]);
      targetCtx.arc(cx, cy, radius * scale, 0, Math.PI * 2);
      targetCtx.stroke();
    });
    targetCtx.setLineDash([]);

    // Crescent moon nestled in upper left
    const moonX = cx - 148 * scale;
    const moonY = cy - 96 * scale;
    const moonR = 38 * scale;
    targetCtx.save();
    targetCtx.fillStyle = "#ebd399";
    targetCtx.beginPath();
    targetCtx.arc(moonX, moonY, moonR, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.globalCompositeOperation = "destination-out";
    targetCtx.beginPath();
    targetCtx.arc(moonX + 14 * scale, moonY - 9 * scale, moonR * 0.88, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.restore();
    // Soft moon glow back over backdrop
    const moonGlow = targetCtx.createRadialGradient(moonX, moonY, 4, moonX, moonY, moonR * 2.5);
    moonGlow.addColorStop(0, "rgba(235, 211, 153, 0.22)");
    moonGlow.addColorStop(1, "rgba(235, 211, 153, 0)");
    targetCtx.fillStyle = moonGlow;
    targetCtx.fillRect(moonX - moonR * 2.6, moonY - moonR * 2.6, moonR * 5.2, moonR * 5.2);

    // Background stardust flecks
    for (let i = 0; i < 85; i++) {
      const sx = rect.x + rng() * rect.w;
      const sy = rect.y + rng() * rect.h * 0.86;
      const sr = (0.7 + rng() * 1.6) * scale;
      targetCtx.fillStyle = `rgba(244, 232, 198, ${0.25 + rng() * 0.55})`;
      targetCtx.beginPath();
      targetCtx.arc(sx, sy, sr, 0, Math.PI * 2);
      targetCtx.fill();
    }

    // Upside-down sky garden / botanical wildflowers growing upward from bottom edges
    state.muralAnchors.petalOrigins = [];
    drawSkyGarden(targetCtx, cx, rect.y + rect.h, scale, rng);

    // Giant Lunar Moth with Constellation Wings
    state.muralAnchors.stars = [];
    drawLunarMoth(targetCtx, cx, cy + 4 * scale, scale);

    // Painted poetic lettering at base of mural
    targetCtx.save();
    targetCtx.font = `600 ${Math.round(clamp(16 * scale, 11, 20))}px ${getComputedStyle(document.documentElement).getPropertyValue("--font-mono")}`;
    targetCtx.textAlign = "center";
    targetCtx.textBaseline = "middle";
    const textY = rect.y + rect.h - 32 * scale;
    targetCtx.fillStyle = "rgba(8, 10, 16, 0.65)";
    targetCtx.fillText("WHAT RISES STILL REMEMBERS", cx + 1.5, textY + 1.5);
    targetCtx.fillStyle = "#e8d5ab";
    targetCtx.fillText("WHAT RISES STILL REMEMBERS", cx, textY);
    targetCtx.restore();

    // Gentle aged paint weathering / subtle surface scuffs
    for (let i = 0; i < 48; i++) {
      const wx = rect.x + rng() * rect.w;
      const wy = rect.y + rng() * rect.h;
      targetCtx.fillStyle = "rgba(18, 16, 20, 0.16)";
      targetCtx.fillRect(wx, wy, 2 + rng() * 12, 1 + rng() * 2);
    }

    targetCtx.restore();
  }

  function drawSkyGarden(targetCtx, cx, bottomY, scale, rng) {
    const stems = [
      { x: cx - 220 * scale, h: 128 * scale, lean: -24 * scale, color: "#d16a64" },
      { x: cx - 175 * scale, h: 98 * scale, lean: 14 * scale, color: "#e3b354" },
      { x: cx + 178 * scale, h: 108 * scale, lean: -16 * scale, color: "#58b0a3" },
      { x: cx + 225 * scale, h: 136 * scale, lean: 22 * scale, color: "#d16a64" },
      { x: cx - 110 * scale, h: 74 * scale, lean: -12 * scale, color: "#e8d5ab" },
      { x: cx + 114 * scale, h: 78 * scale, lean: 12 * scale, color: "#e3b354" }
    ];

    stems.forEach((stem) => {
      const baseY = bottomY - 12 * scale;
      const tipX = stem.x + stem.lean;
      const tipY = baseY - stem.h;

      targetCtx.strokeStyle = "#487c72";
      targetCtx.lineWidth = 2.2 * scale;
      targetCtx.beginPath();
      targetCtx.moveTo(stem.x, baseY);
      targetCtx.quadraticCurveTo(stem.x - stem.lean * 0.4, baseY - stem.h * 0.55, tipX, tipY);
      targetCtx.stroke();

      // Leaves along stem
      for (let l = 0.35; l <= 0.7; l += 0.32) {
        const lx = stem.x + stem.lean * l * 0.5;
        const ly = baseY - stem.h * l;
        const dir = l > 0.5 ? 1 : -1;
        targetCtx.fillStyle = "#35665d";
        targetCtx.beginPath();
        targetCtx.ellipse(lx + dir * 10 * scale, ly, 11 * scale, 4 * scale, dir * 0.45, 0, Math.PI * 2);
        targetCtx.fill();
      }

      // Blooming night flower at tip
      for (let p = 0; p < 5; p++) {
        const ang = (p / 5) * Math.PI * 2 - Math.PI * 0.5;
        const px = tipX + Math.cos(ang) * 9 * scale;
        const py = tipY + Math.sin(ang) * 9 * scale;
        targetCtx.fillStyle = stem.color;
        targetCtx.beginPath();
        targetCtx.ellipse(px, py, 7.5 * scale, 4.2 * scale, ang, 0, Math.PI * 2);
        targetCtx.fill();
      }
      targetCtx.fillStyle = "#f7e6b7";
      targetCtx.beginPath();
      targetCtx.arc(tipX, tipY, 3.6 * scale, 0, Math.PI * 2);
      targetCtx.fill();

      state.muralAnchors.petalOrigins.push({ x: tipX, y: tipY, color: stem.color });
    });

    // Subtle dark silhouette ridge at very bottom
    targetCtx.fillStyle = "rgba(8, 12, 20, 0.72)";
    targetCtx.beginPath();
    targetCtx.moveTo(cx - 340 * scale, bottomY);
    for (let x = -340; x <= 340; x += 40) {
      const hill = (10 + rng() * 14) * scale;
      targetCtx.lineTo(cx + x * scale, bottomY - hill);
    }
    targetCtx.lineTo(cx + 340 * scale, bottomY);
    targetCtx.closePath();
    targetCtx.fill();
  }

  function drawLunarMoth(targetCtx, cx, cy, scale) {
    // Draw left & right symmetrical wing pairs
    [-1, 1].forEach((side) => {
      targetCtx.save();
      targetCtx.translate(cx, cy);
      targetCtx.scale(side, 1);

      // Upper forewing
      const upperGrad = targetCtx.createLinearGradient(0, -40 * scale, 215 * scale, -110 * scale);
      upperGrad.addColorStop(0, "#1f4e68");
      upperGrad.addColorStop(0.55, "#2d8280");
      upperGrad.addColorStop(1, "#c89549");

      targetCtx.fillStyle = upperGrad;
      targetCtx.beginPath();
      targetCtx.moveTo(8 * scale, -22 * scale);
      targetCtx.bezierCurveTo(64 * scale, -116 * scale, 184 * scale, -138 * scale, 224 * scale, -82 * scale);
      targetCtx.bezierCurveTo(234 * scale, -34 * scale, 168 * scale, 12 * scale, 92 * scale, 18 * scale);
      targetCtx.bezierCurveTo(50 * scale, 20 * scale, 20 * scale, 10 * scale, 8 * scale, -4 * scale);
      targetCtx.closePath();
      targetCtx.fill();

      // Cream/gold outer edge accent on forewing
      targetCtx.strokeStyle = "#ecdab2";
      targetCtx.lineWidth = 2.4 * scale;
      targetCtx.stroke();

      // Lower swallowtail hindwing
      const lowerGrad = targetCtx.createLinearGradient(10 * scale, 0, 145 * scale, 132 * scale);
      lowerGrad.addColorStop(0, "#1c3d59");
      lowerGrad.addColorStop(0.65, "#286e70");
      lowerGrad.addColorStop(1, "#b85c56");

      targetCtx.fillStyle = lowerGrad;
      targetCtx.beginPath();
      targetCtx.moveTo(8 * scale, 2 * scale);
      targetCtx.bezierCurveTo(72 * scale, 6 * scale, 146 * scale, 32 * scale, 140 * scale, 86 * scale);
      targetCtx.bezierCurveTo(134 * scale, 118 * scale, 96 * scale, 122 * scale, 78 * scale, 154 * scale);
      targetCtx.bezierCurveTo(62 * scale, 130 * scale, 30 * scale, 96 * scale, 8 * scale, 48 * scale);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.strokeStyle = "rgba(236, 218, 178, 0.8)";
      targetCtx.lineWidth = 2 * scale;
      targetCtx.stroke();

      // Wing eyespot ornament
      const spotX = 114 * scale;
      const spotY = -44 * scale;
      targetCtx.fillStyle = "#111b2b";
      targetCtx.beginPath();
      targetCtx.arc(spotX, spotY, 19 * scale, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.strokeStyle = "#e6b963";
      targetCtx.lineWidth = 2.4 * scale;
      targetCtx.stroke();
      targetCtx.fillStyle = "#e6b963";
      targetCtx.beginPath();
      targetCtx.arc(spotX, spotY, 6 * scale, 0, Math.PI * 2);
      targetCtx.fill();

      // Constellation star map across forewing & hindwing
      const localStars = [
        [48, -42],
        [86, -74],
        [146, -86],
        [184, -62],
        [152, -22],
        [62, 42],
        [102, 74],
        [82, 118]
      ];

      targetCtx.strokeStyle = "rgba(247, 224, 166, 0.65)";
      targetCtx.lineWidth = 1.2 * scale;
      targetCtx.beginPath();
      [[0, 1], [1, 2], [2, 3], [3, 4], [1, 4], [0, 5], [5, 6], [6, 7]].forEach(([a, b]) => {
        const [x1, y1] = localStars[a];
        const [x2, y2] = localStars[b];
        targetCtx.moveTo(x1 * scale, y1 * scale);
        targetCtx.lineTo(x2 * scale, y2 * scale);
      });
      targetCtx.stroke();

      localStars.forEach(([sx, sy]) => {
        targetCtx.fillStyle = "#fff1c7";
        targetCtx.beginPath();
        targetCtx.arc(sx * scale, sy * scale, 2.5 * scale, 0, Math.PI * 2);
        targetCtx.fill();

        // Store world-space star coordinates for the once-only twinkle animation
        state.muralAnchors.stars.push({
          x: cx + side * sx * scale,
          y: cy + sy * scale,
          r: 2.5 * scale
        });
      });

      targetCtx.restore();
    });

    // Moth velvet body & thorax
    targetCtx.fillStyle = "#171c26";
    targetCtx.beginPath();
    targetCtx.ellipse(cx, cy + 12 * scale, 13 * scale, 48 * scale, 0, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.strokeStyle = "#d9af5f";
    targetCtx.lineWidth = 1.6 * scale;
    targetCtx.stroke();

    // Feathered golden antennae
    [-1, 1].forEach((side) => {
      targetCtx.strokeStyle = "#e8c476";
      targetCtx.lineWidth = 2 * scale;
      targetCtx.beginPath();
      targetCtx.moveTo(cx + side * 5 * scale, cy - 34 * scale);
      targetCtx.quadraticCurveTo(cx + side * 22 * scale, cy - 68 * scale, cx + side * 44 * scale, cy - 76 * scale);
      targetCtx.stroke();
    });

    // Crown Third-Eye above the moth (starts gently sleeping/closed until mural is revealed)
    const eyeX = cx;
    const eyeY = cy - 72 * scale;
    const eyeR = 16 * scale;
    state.muralAnchors.eyeX = eyeX;
    state.muralAnchors.eyeY = eyeY;
    state.muralAnchors.eyeR = eyeR;

    drawMuralCrownEye(targetCtx, eyeX, eyeY, eyeR, state.muralEyeOpened ? 1 : 0);
  }

  function drawMuralCrownEye(targetCtx, ex, ey, er, openness) {
    targetCtx.save();

    // Halo behind the crown eye
    targetCtx.fillStyle = "#121a29";
    targetCtx.beginPath();
    targetCtx.arc(ex, ey, er * 1.25, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.strokeStyle = "#d8ab54";
    targetCtx.lineWidth = 1.8;
    targetCtx.stroke();

    if (openness <= 0.05) {
      // Sleeping closed eyelid arc + delicate lashes
      targetCtx.strokeStyle = "#f2dfb3";
      targetCtx.lineWidth = 2.2;
      targetCtx.beginPath();
      targetCtx.arc(ex, ey - er * 0.15, er * 0.72, 0.18 * Math.PI, 0.82 * Math.PI);
      targetCtx.stroke();
      for (let i = -2; i <= 2; i++) {
        const ang = Math.PI * 0.5 + i * 0.25;
        targetCtx.beginPath();
        targetCtx.moveTo(ex + Math.cos(ang) * er * 0.7, ey - er * 0.15 + Math.sin(ang) * er * 0.7);
        targetCtx.lineTo(ex + Math.cos(ang) * er * 0.96, ey - er * 0.15 + Math.sin(ang) * er * 0.96);
        targetCtx.stroke();
      }
    } else {
      // Open almond eye with glowing golden iris
      const lidH = er * 0.68 * openness;
      targetCtx.fillStyle = "#f6ebd0";
      targetCtx.beginPath();
      targetCtx.moveTo(ex - er * 0.9, ey);
      targetCtx.quadraticCurveTo(ex, ey - lidH, ex + er * 0.9, ey);
      targetCtx.quadraticCurveTo(ex, ey + lidH, ex - er * 0.9, ey);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.save();
      targetCtx.clip();
      targetCtx.fillStyle = "#d99732";
      targetCtx.beginPath();
      targetCtx.arc(ex, ey, er * 0.42, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.fillStyle = "#101622";
      targetCtx.beginPath();
      targetCtx.arc(ex, ey, er * 0.2, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.fillStyle = "#ffffff";
      targetCtx.beginPath();
      targetCtx.arc(ex - er * 0.12, ey - er * 0.12, er * 0.09, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();

      targetCtx.strokeStyle = "#e6bd6b";
      targetCtx.lineWidth = 1.6;
      targetCtx.stroke();
    }

    targetCtx.restore();
  }

  // === MUNICIPAL BUFF COAT (LAYER 3) ===
  function drawBuffCoat(targetCtx, w, h) {
    targetCtx.clearRect(0, 0, w, h);
    const rect = state.muralRect;
    const rng = createRng(19773);

    // Buff coat overlaps the mural with irregular municipal paint-roller edges
    const padX = 22;
    const padY = 18;
    const bx = Math.max(8, rect.x - padX);
    const by = Math.max(14, rect.y - padY);
    const bw = Math.min(w - bx - 8, rect.w + padX * 2);
    const bh = Math.min(h - by - 14, rect.h + padY * 2);

    targetCtx.save();

    // Base municipal grey-beige coat
    const buffGrad = targetCtx.createLinearGradient(bx, by, bx + bw, by + bh);
    buffGrad.addColorStop(0, "#75736c");
    buffGrad.addColorStop(0.5, "#6b6963");
    buffGrad.addColorStop(1, "#5d5b56");
    targetCtx.fillStyle = buffGrad;

    targetCtx.beginPath();
    targetCtx.roundRect(bx, by, bw, bh, 6);
    targetCtx.fill();

    // Vertical & horizontal roller-nap streaks so it reads like rolled municipal paint
    for (let x = bx + 6; x < bx + bw - 6; x += 18) {
      const stripH = bh - rng() * 14;
      const stripY = by + (rng() - 0.5) * 10;
      targetCtx.fillStyle = rng() > 0.5 ? "rgba(132, 130, 122, 0.22)" : "rgba(74, 72, 68, 0.2)";
      targetCtx.fillRect(x, stripY, 12 + rng() * 8, stripH);
    }

    // Subtle roller-edge texture around perimeter
    for (let i = 0; i < 65; i++) {
      const edgeX = rng() > 0.5 ? bx + (rng() - 0.5) * 18 : bx + bw + (rng() - 0.5) * 18;
      const edgeY = by + rng() * bh;
      targetCtx.fillStyle = "rgba(108, 106, 100, 0.55)";
      targetCtx.fillRect(edgeX, edgeY, 14 + rng() * 20, 8 + rng() * 14);
    }

    // Fine chalky grit specks
    for (let i = 0; i < 240; i++) {
      const gx = bx + rng() * bw;
      const gy = by + rng() * bh;
      targetCtx.fillStyle = rng() > 0.5 ? "rgba(210, 206, 196, 0.07)" : "rgba(32, 31, 30, 0.08)";
      targetCtx.fillRect(gx, gy, 1.5, 1.5);
    }

    targetCtx.restore();
    initBuffGrid();
  }

  function initBuffGrid() {
    const rect = state.muralRect;
    let total = 0;
    for (let r = 0; r < GRID_ROWS; r++) {
      const cy = ((r + 0.5) / GRID_ROWS) * state.height;
      for (let c = 0; c < GRID_COLS; c++) {
        const cx = ((c + 0.5) / GRID_COLS) * state.width;
        const idx = r * GRID_COLS + c;
        const inside =
          cx >= rect.x + 12 &&
          cx <= rect.x + rect.w - 12 &&
          cy >= rect.y + 12 &&
          cy <= rect.y + rect.h - 12;
        state.buffGrid[idx] = inside ? 1 : 0;
        if (inside) total++;
      }
    }
    state.buffTotalCells = Math.max(1, total);
  }

  // === NIGHT LIGHTING & MORTAR RELIEF (OVERLAY) ===
  function drawLightingOverlay(targetCtx, w, h) {
    targetCtx.clearRect(0, 0, w, h);

    // Faint brick mortar grooves so paint, buff coat, and mural all sit on real brick relief
    const brickH = clamp(Math.round(h / 24), 20, 29);
    const brickW = Math.round(brickH * 2.55);
    const mortar = 3;

    targetCtx.fillStyle = "rgba(8, 7, 11, 0.24)";
    let row = 0;
    for (let y = -4; y < h + brickH; y += brickH + mortar) {
      targetCtx.fillRect(0, y + brickH, w, 1.6);
      const stagger = (row % 2) * (brickW * 0.5);
      for (let x = -stagger; x < w + brickW; x += brickW) {
        targetCtx.fillRect(x, y, 1.4, brickH);
      }
      row++;
    }

    // Warm sodium streetlight wash from upper-left
    const sodium = targetCtx.createRadialGradient(w * 0.08, h * 0.08, 10, w * 0.14, h * 0.18, Math.max(w, h) * 0.72);
    sodium.addColorStop(0, "rgba(255, 152, 56, 0.16)");
    sodium.addColorStop(0.45, "rgba(255, 130, 40, 0.05)");
    sodium.addColorStop(1, "rgba(255, 120, 30, 0)");
    targetCtx.fillStyle = sodium;
    targetCtx.fillRect(0, 0, w, h);

    // Cool moonlight wash from upper-right
    const moon = targetCtx.createRadialGradient(w * 0.92, h * 0.07, 10, w * 0.85, h * 0.16, Math.max(w, h) * 0.68);
    moon.addColorStop(0, "rgba(130, 176, 232, 0.14)");
    moon.addColorStop(0.45, "rgba(96, 138, 198, 0.05)");
    moon.addColorStop(1, "rgba(80, 120, 180, 0)");
    targetCtx.fillStyle = moon;
    targetCtx.fillRect(0, 0, w, h);

    // Subtle alley perimeter vignette
    const vignette = targetCtx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * 0.34,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.76
    );
    vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
    vignette.addColorStop(1, "rgba(4, 5, 10, 0.52)");
    targetCtx.fillStyle = vignette;
    targetCtx.fillRect(0, 0, w, h);
  }

  // === GRID HELPERS ===
  function markPaintGrid(x, y, amount) {
    const c = clamp(Math.floor((x / state.width) * GRID_COLS), 0, GRID_COLS - 1);
    const r = clamp(Math.floor((y / state.height) * GRID_ROWS), 0, GRID_ROWS - 1);
    const idx = r * GRID_COLS + c;
    state.paintGrid[idx] = Math.min(1, state.paintGrid[idx] + amount);
  }

  function scrubGridAt(x, y) {
    const minC = clamp(Math.floor(((x - 36) / state.width) * GRID_COLS), 0, GRID_COLS - 1);
    const maxC = clamp(Math.floor(((x + 36) / state.width) * GRID_COLS), 0, GRID_COLS - 1);
    const minR = clamp(Math.floor(((y - 18) / state.height) * GRID_ROWS), 0, GRID_ROWS - 1);
    const maxR = clamp(Math.floor(((y + 18) / state.height) * GRID_ROWS), 0, GRID_ROWS - 1);

    let hadFreshPaint = false;
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const idx = r * GRID_COLS + c;
        if (state.paintGrid[idx] > 0.08) {
          hadFreshPaint = true;
        }
        state.paintGrid[idx] = Math.max(0, state.paintGrid[idx] - 0.65);
        if (state.buffGrid[idx] > 0) {
          const wear = hadFreshPaint ? 0.22 : 0.42;
          state.buffGrid[idx] = Math.max(0, state.buffGrid[idx] - wear);
        }
      }
    }
    return hadFreshPaint;
  }

  function getMuralRevealRatio() {
    let remaining = 0;
    for (let i = 0; i < state.buffGrid.length; i++) {
      remaining += state.buffGrid[i];
    }
    return 1 - remaining / state.buffTotalCells;
  }

  // === SPRAY ENGINE & ANTIGRAVITY DRIPS (LAYER 5) ===
  function sprayStamp(x, y, speed) {
    const rgb = hexToRgb(state.color);
    const pCtx = ctx.paint;
    const radius = 21;

    // Softer coverage when moving fast, denser when lingering
    const density = clamp(1.15 - speed * 0.025, 0.35, 1.0);

    // Soft radial aerosol core
    const grad = pCtx.createRadialGradient(x, y, 0, x, y, radius);
    grad.addColorStop(0, rgbaStr(rgb, 0.22 * density));
    grad.addColorStop(0.45, rgbaStr(rgb, 0.1 * density));
    grad.addColorStop(1, rgbaStr(rgb, 0));
    pCtx.fillStyle = grad;
    pCtx.beginPath();
    pCtx.arc(x, y, radius, 0, Math.PI * 2);
    pCtx.fill();

    // Stippled overspray flecks
    const specks = Math.round(44 * density);
    pCtx.fillStyle = rgbaStr(rgb, 0.72);
    for (let i = 0; i < specks; i++) {
      const angle = Math.random() * Math.PI * 2;
      // Bias distribution toward center with feathery outer overspray
      const dist = Math.pow(Math.random(), 1.55) * (radius + 9);
      const sx = x + Math.cos(angle) * dist;
      const sy = y + Math.sin(angle) * dist;
      const dotSize = dist < radius * 0.45 ? 0.9 + Math.random() * 1.4 : 0.6 + Math.random() * 0.9;
      pCtx.fillRect(sx, sy, dotSize, dotSize);
    }

    // Subtle airborne antigravity overspray flecks rising off the nozzle cone
    if (Math.random() < 0.45) {
      state.mistParticles.push({
        x: x + (Math.random() - 0.5) * 18,
        y: y + (Math.random() - 0.5) * 14,
        vx: (Math.random() - 0.5) * 0.45,
        vy: -(0.7 + Math.random() * 1.3),
        size: 1 + Math.random() * 1.5,
        alpha: 0.75,
        rgb
      });
    }

    markPaintGrid(x, y, 0.22 * density);
    state.hasSprayedEver = true;
    state.sprayedSinceClean = true;
  }

  function maybeSpawnDrip(x, y, distMoved) {
    // Lingering or slow thick strokes trigger upward drips
    if (distMoved < 6) {
      state.dwellAccum += 1.45;
    } else {
      state.dwellAccum += 0.32;
    }

    if (state.dwellAccum >= 4.2 && state.activeDrips.length < 75) {
      state.dwellAccum = 0;
      const rgb = hexToRgb(state.color);
      state.activeDrips.push({
        x: x + (Math.random() - 0.5) * 12,
        y: y - 2,
        vx: (Math.random() - 0.5) * 0.18,
        vy: -(0.45 + Math.random() * 1.1),
        radius: 2.0 + Math.random() * 2.2,
        fuel: 42 + Math.random() * 95,
        age: 0,
        rgb
      });
    }
  }

  function updateDrips() {
    if (state.activeDrips.length === 0) return;

    const pCtx = ctx.paint;
    for (let i = state.activeDrips.length - 1; i >= 0; i--) {
      const d = state.activeDrips[i];
      d.age++;
      d.fuel -= 0.75;

      // Subtle brick-mortar micro-wobble as the drip climbs upward
      const wobble = Math.sin(d.age * 0.22 + d.x * 0.1) * 0.22;
      d.x += d.vx + wobble;
      d.y += d.vy;

      // Slight upward acceleration early, then thinning slowdown near tip
      if (d.age < 18) {
        d.vy = Math.max(-2.1, d.vy - 0.03);
      } else {
        d.vy *= 0.992;
      }

      const lifeRatio = clamp(d.fuel / 70, 0.12, 1);
      const r = Math.max(0.75, d.radius * lifeRatio);

      // Paint body of climbing drip
      pCtx.fillStyle = rgbaStr(d.rgb, 0.88);
      pCtx.beginPath();
      pCtx.arc(d.x, d.y, r, 0, Math.PI * 2);
      pCtx.fill();

      // Glossy wet bead highlight near tip
      if (r > 1.25) {
        pCtx.fillStyle = "rgba(255, 255, 255, 0.28)";
        pCtx.beginPath();
        pCtx.arc(d.x - r * 0.28, d.y - r * 0.28, r * 0.34, 0, Math.PI * 2);
        pCtx.fill();
      }

      markPaintGrid(d.x, d.y, 0.06);

      // Occasional upward bloom / micro-spit at the tip
      if (d.fuel <= 1.2 && Math.random() < 0.85) {
        for (let s = 0; s < 3; s++) {
          state.mistParticles.push({
            x: d.x + (Math.random() - 0.5) * 4,
            y: d.y - 2,
            vx: (Math.random() - 0.5) * 0.6,
            vy: -(0.9 + Math.random() * 1.1),
            size: 1.2 + Math.random() * 1.3,
            alpha: 0.85,
            rgb: d.rgb,
            deposit: true
          });
        }
      }

      if (d.fuel <= 0 || d.y < 3) {
        state.activeDrips.splice(i, 1);
      }
    }
  }

  // === CLEAN ENGINE & UPWARD GHOSTS (LAYER 4) ===
  function createRollerBristles(w, h) {
    const bristles = [];
    for (let i = 0; i < 10; i++) {
      bristles.push({
        ox: (Math.random() - 0.5) * w * 0.62,
        oy: (Math.random() - 0.5) * h * 0.42,
        rx: 11 + Math.random() * 8,
        ry: 5 + Math.random() * 4,
        alpha: 0.45 + Math.random() * 0.4
      });
    }
    return bristles;
  }

  function clipRollerPath(targetCtx, cx, cy, w, h, bristles) {
    targetCtx.beginPath();
    targetCtx.ellipse(cx, cy, w * 0.44, h * 0.38, 0, 0, Math.PI * 2);
    for (let i = 0; i < bristles.length; i++) {
      const b = bristles[i];
      targetCtx.moveTo(cx + b.ox + b.rx, cy + b.oy);
      targetCtx.ellipse(cx + b.ox, cy + b.oy, b.rx, b.ry, 0, 0, Math.PI * 2);
    }
    targetCtx.clip();
  }

  function drawRollerMask(targetCtx, cx, cy, w, h, bristles = createRollerBristles(w, h)) {
    targetCtx.save();
    targetCtx.fillStyle = "#000000";
    targetCtx.beginPath();
    targetCtx.ellipse(cx, cy, w * 0.44, h * 0.38, 0, 0, Math.PI * 2);
    targetCtx.fill();

    // Bristle / textured scrub strokes for organic edges
    for (let i = 0; i < bristles.length; i++) {
      const b = bristles[i];
      targetCtx.globalAlpha = b.alpha;
      targetCtx.beginPath();
      targetCtx.ellipse(cx + b.ox, cy + b.oy, b.rx, b.ry, 0, 0, Math.PI * 2);
      targetCtx.fill();
    }
    targetCtx.restore();
  }

  function cleanStamp(x, y) {
    const sx = Math.round(x - SCRATCH_W * 0.5);
    const sy = Math.round(y - SCRATCH_H * 0.5);

    const hadFreshPaint = scrubGridAt(x, y);
    const paintBristles = createRollerBristles(64, 24);

    // 1. Copy only the fresh paint inside the roller footprint into scratchCanvas (clip first; avoid destination-in)
    const srcX = Math.max(0, sx);
    const srcY = Math.max(0, sy);
    const srcRight = Math.min(state.width, sx + SCRATCH_W);
    const srcBottom = Math.min(state.height, sy + SCRATCH_H);
    const copyW = srcRight - srcX;
    const copyH = srcBottom - srcY;

    if (copyW > 0 && copyH > 0 && scratchCanvas.width > 0 && scratchCanvas.height > 0) {
      scratchCtx.globalCompositeOperation = "source-over";
      scratchCtx.clearRect(0, 0, SCRATCH_W, SCRATCH_H);

      scratchCtx.save();
      clipRollerPath(scratchCtx, SCRATCH_W * 0.5, SCRATCH_H * 0.5, 64, 24, paintBristles);
      const srcPxX = srcX * state.dpr;
      const srcPxY = srcY * state.dpr;
      const srcPxW = Math.min(copyW * state.dpr, layers.paint.width - srcPxX);
      const srcPxH = Math.min(copyH * state.dpr, layers.paint.height - srcPxY);
      if (srcPxW > 0 && srcPxH > 0) {
        scratchCtx.drawImage(
          layers.paint,
          srcPxX,
          srcPxY,
          srcPxW,
          srcPxH,
          srcX - sx,
          srcY - sy,
          copyW,
          copyH
        );
      }
      scratchCtx.restore();

      // 2. Wash copied paint into a chalky stain that keeps a desaturated tint of its original hue
      const imgData = scratchCtx.getImageData(0, 0, scratchCanvas.width, scratchCanvas.height);
      const data = imgData.data;
      let hasPaintPixels = false;

      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        hasPaintPixels = true;

        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;

        const desatR = r + (luma - r) * 0.38;
        const desatG = g + (luma - g) * 0.38;
        const desatB = b + (luma - b) * 0.38;

        data[i] = Math.round(desatR + (248 - desatR) * 0.44);
        data[i + 1] = Math.round(desatG + (246 - desatG) * 0.44);
        data[i + 2] = Math.round(desatB + (242 - desatB) * 0.44);
      }

      // 3. Only stamp a ghost onto Layer 4 (shifted upward) where there was actually paint
      if (hasPaintPixels) {
        scratchCtx.putImageData(imgData, 0, 0);
        ctx.ghost.save();
        ctx.ghost.globalAlpha = 0.56;
        ctx.ghost.drawImage(scratchCanvas, sx, sy + GHOST_SHIFT_Y, SCRATCH_W, SCRATCH_H);
        ctx.ghost.restore();
      }
    }

    // 4. Erase fresh spray paint from Layer 5
    ctx.paint.save();
    ctx.paint.globalCompositeOperation = "destination-out";
    drawRollerMask(ctx.paint, x, y, 64, 24, paintBristles);
    ctx.paint.restore();

    // Cancel active upward drips caught under the cleaner roller
    for (let i = state.activeDrips.length - 1; i >= 0; i--) {
      const d = state.activeDrips[i];
      if (Math.abs(d.x - x) < 34 && Math.abs(d.y - y) < 16) {
        state.activeDrips.splice(i, 1);
      }
    }

    // 6. Wear away the municipal grey buff coat (Layer 3) to reveal the older mural
    ctx.buff.save();
    ctx.buff.globalCompositeOperation = "destination-out";
    ctx.buff.globalAlpha = hadFreshPaint ? 0.34 : 0.62;
    drawRollerMask(ctx.buff, x, y, 60, 22);
    ctx.buff.restore();

    // Trigger tasteful commentary or once-only mural reaction if milestones hit
    if (hadFreshPaint) {
      maybeShowCleanWhisper(x, y);
    }

    const revealRatio = getMuralRevealRatio();
    if (revealRatio >= 0.08 && !state.muralFirstPeekShown) {
      state.muralFirstPeekShown = true;
      showWhisper('wall whispers: "oh — you found the old one."', x, y - 28, false);
    }
    if (revealRatio >= MURAL_REVEAL_THRESHOLD && !state.muralReacted) {
      triggerMuralReaction();
    }
  }

  // === SURPRISING INTERACTIONS (WHISPERS & MURAL REACTION) ===
  const CLEAN_WHISPERS = [
    { text: "WET PAINT / STILL CLIMBING", stencil: true },
    { text: 'wall whispers: "leave it."', stencil: false },
    { text: 'can hisses: "you can\'t buff gravity."', stencil: false },
    { text: 'buff crew: "municipal grey #402, standard issue."', stencil: false },
    { text: 'wall whispers: "paint remembers the sky."', stencil: false }
  ];

  let whisperTimer = null;

  function showWhisper(text, x, y, isStencil) {
    const now = performance.now();
    if (now - state.lastWhisperTime < 11000) return;
    state.lastWhisperTime = now;

    const clampedX = clamp(x, 140, Math.max(140, state.width - 140));
    const clampedY = clamp(y, 118, Math.max(120, state.height - 54));

    whisperEl.textContent = text;
    whisperEl.style.left = `${clampedX}px`;
    whisperEl.style.top = `${clampedY}px`;
    whisperEl.classList.toggle("is-stencil", Boolean(isStencil));

    // Restart transition cleanly
    whisperEl.classList.remove("is-visible");
    void whisperEl.offsetWidth;
    whisperEl.classList.add("is-visible");

    clearTimeout(whisperTimer);
    whisperTimer = setTimeout(() => {
      whisperEl.classList.remove("is-visible");
    }, 3200);
  }

  function maybeShowCleanWhisper(x, y) {
    const entry = CLEAN_WHISPERS[state.whisperIndex % CLEAN_WHISPERS.length];
    const prevTime = state.lastWhisperTime;
    showWhisper(entry.text, x, y - 34, entry.stencil);
    if (state.lastWhisperTime !== prevTime) {
      state.whisperIndex++;
    }
  }

  function triggerMuralReaction() {
    state.muralReacted = true;
    const petals = [];
    const origins = state.muralAnchors.petalOrigins;
    const fallbackColors = ["#e3b354", "#d16a64", "#58b0a3", "#f6ebd0"];

    for (let i = 0; i < 24; i++) {
      const origin = origins.length > 0 ? origins[i % origins.length] : {
        x: state.muralRect.x + state.muralRect.w * (0.2 + Math.random() * 0.6),
        y: state.muralRect.y + state.muralRect.h * 0.72,
        color: fallbackColors[i % fallbackColors.length]
      };
      petals.push({
        x: origin.x + (Math.random() - 0.5) * 28,
        y: origin.y + (Math.random() - 0.5) * 16,
        vx: (Math.random() - 0.5) * 0.55,
        vy: -(0.65 + Math.random() * 1.15),
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.05,
        size: 3.5 + Math.random() * 4.5,
        color: origin.color,
        delay: Math.random() * 500
      });
    }

    state.muralAnim = {
      start: performance.now(),
      duration: 3400,
      petals
    };

    // Bypass cooldown once for this milestone
    state.lastWhisperTime = -Infinity;
    showWhisper('mural: "what rises still remembers."', state.muralAnchors.eyeX, state.muralAnchors.eyeY - 46, false);
  }

  function updateFxLayer(now) {
    const fxCtx = ctx.fx;
    const hasMist = state.mistParticles.length > 0;
    const hasMuralAnim = state.muralAnim !== null;

    if (!hasMist && !hasMuralAnim) {
      return;
    }

    fxCtx.clearRect(0, 0, state.width, state.height);

    // Airborne antigravity spray flecks & drip-tip spits
    for (let i = state.mistParticles.length - 1; i >= 0; i--) {
      const p = state.mistParticles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.alpha -= 0.028;

      if (p.alpha <= 0.05 || p.y < 0) {
        // Spit flecks occasionally settle onto the wall as tiny upper speckles
        if (p.deposit && p.y > 4) {
          ctx.paint.fillStyle = rgbaStr(p.rgb, 0.55);
          ctx.paint.fillRect(p.x, p.y, p.size, p.size);
        }
        state.mistParticles.splice(i, 1);
        continue;
      }

      fxCtx.fillStyle = rgbaStr(p.rgb, p.alpha);
      fxCtx.fillRect(p.x, p.y, p.size, p.size);
    }

    // Once-only mural reaction beat (constellation twinkle, eye opens, petals drift upward)
    if (hasMuralAnim) {
      const anim = state.muralAnim;
      const elapsed = now - anim.start;
      const t = clamp(elapsed / anim.duration, 0, 1);

      // 1. Constellation stars twinkle along the wings
      state.muralAnchors.stars.forEach((star, idx) => {
        const wave = Math.sin(t * Math.PI * 3 - idx * 0.35);
        if (wave > 0) {
          const glowR = star.r * (2.1 + wave * 2.2);
          fxCtx.save();
          fxCtx.globalAlpha = wave * (1 - t * 0.5) * 0.85;
          fxCtx.fillStyle = "#fff4cf";
          fxCtx.beginPath();
          fxCtx.arc(star.x, star.y, glowR, 0, Math.PI * 2);
          fxCtx.fill();
          fxCtx.restore();
        }
      });

      // 2. Crown eye opens smoothly onto the mural layer during the first 1.1s
      if (!state.muralEyeOpened) {
        const eyeOpen = clamp(elapsed / 1100, 0, 1);
        drawMuralCrownEye(ctx.mural, state.muralAnchors.eyeX, state.muralAnchors.eyeY, state.muralAnchors.eyeR, eyeOpen);
        if (eyeOpen >= 1) {
          state.muralEyeOpened = true;
        }
      }

      // 3. Petals drift upward into the night air and fade out
      anim.petals.forEach((petal) => {
        if (elapsed < petal.delay) return;
        const pLife = clamp((elapsed - petal.delay) / (anim.duration - petal.delay), 0, 1);
        petal.x += petal.vx + Math.sin(elapsed * 0.004 + petal.rot) * 0.25;
        petal.y += petal.vy;
        petal.rot += petal.vRot;

        fxCtx.save();
        fxCtx.globalAlpha = Math.sin(pLife * Math.PI) * 0.9;
        fxCtx.translate(petal.x, petal.y);
        fxCtx.rotate(petal.rot);
        fxCtx.fillStyle = petal.color;
        fxCtx.beginPath();
        fxCtx.ellipse(0, 0, petal.size, petal.size * 0.52, 0, 0, Math.PI * 2);
        fxCtx.fill();
        fxCtx.restore();
      });

      if (t >= 1) {
        state.muralAnim = null;
        fxCtx.clearRect(0, 0, state.width, state.height);
      }
    }
  }

  // === ANIMATION LOOP & POINTER INPUT ===
  function tick(now) {
    updateDrips();
    updateFxLayer(now);
    requestAnimationFrame(tick);
  }

  function getPointerPos(e) {
    const rect = stage.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    };
  }

  function updateCursor(x, y, visible) {
    if (!visible) {
      cursorEl.classList.remove("is-visible");
      return;
    }
    cursorEl.classList.add("is-visible");
    cursorEl.style.transform = `translate(${x}px, ${y}px)`;
  }

  function applyToolAlongSegment(x0, y0, x1, y1) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    const stepSize = state.mode === "spray" ? 5 : 7;
    const steps = Math.max(1, Math.ceil(dist / stepSize));

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const px = x0 + dx * t;
      const py = y0 + dy * t;

      if (state.mode === "spray") {
        sprayStamp(px, py, dist / steps);
        maybeSpawnDrip(px, py, dist);
      } else {
        cleanStamp(px, py);
      }
    }
  }

  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();

    stage.setPointerCapture(e.pointerId);
    state.isPointerDown = true;
    state.activePointerId = e.pointerId;

    const pos = getPointerPos(e);
    state.lastX = pos.x;
    state.lastY = pos.y;
    state.dwellAccum = 1.8;

    updateCursor(pos.x, pos.y, e.pointerType === "mouse");
    applyToolAlongSegment(pos.x, pos.y, pos.x, pos.y);
  });

  stage.addEventListener("pointermove", (e) => {
    const pos = getPointerPos(e);
    if (e.pointerType === "mouse") {
      updateCursor(pos.x, pos.y, true);
    }

    if (!state.isPointerDown || e.pointerId !== state.activePointerId) return;
    e.preventDefault();

    applyToolAlongSegment(state.lastX, state.lastY, pos.x, pos.y);
    state.lastX = pos.x;
    state.lastY = pos.y;
  });

  function endPointer(e) {
    if (e.pointerId === state.activePointerId) {
      state.isPointerDown = false;
      state.activePointerId = null;
      state.dwellAccum = 0;
    }
  }

  stage.addEventListener("pointerup", endPointer);
  stage.addEventListener("pointercancel", endPointer);
  stage.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") {
      updateCursor(0, 0, false);
    }
  });

  // === HUD & INITIALIZATION ===
  function setMode(nextMode) {
    if (state.mode === nextMode) return;
    state.mode = nextMode;

    modeButtons.forEach((btn) => {
      const active = btn.dataset.mode === nextMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const isClean = nextMode === "clean";
    swatchesWrap.classList.toggle("is-disabled", isClean);
    swatchButtons.forEach((btn) => {
      btn.disabled = isClean;
    });

    cursorEl.classList.toggle("is-spray", !isClean);
    cursorEl.classList.toggle("is-clean", isClean);

    // Tasteful playful beat when switching from Spray to Clean after tagging
    if (isClean && state.sprayedSinceClean) {
      state.sprayedSinceClean = false;
      const line = Math.random() > 0.5
        ? 'can hisses: "it wants to stay."'
        : 'wall whispers: "leave it."';
      showWhisper(line, state.width * 0.5, state.height * 0.28, false);
    }
  }

  function setColor(hex) {
    state.color = hex;
    document.documentElement.style.setProperty("--active-color", hex);
    swatchButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.color === hex);
    });
  }

  modeButtons.forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.mode));
  });

  swatchButtons.forEach((btn) => {
    btn.addEventListener("click", () => setColor(btn.dataset.color));
  });

  function resizeAll(preserveArtwork) {
    const rect = stage.getBoundingClientRect();
    const newW = Math.max(320, Math.round(rect.width));
    const newH = Math.max(240, Math.round(rect.height));
    const newDpr = Math.min(window.devicePixelRatio || 1, 2);

    // Snapshot dynamic layers before resizing if artwork already exists
    let prevBuff = null;
    let prevGhost = null;
    let prevPaint = null;
    const oldW = state.width;
    const oldH = state.height;

    if (preserveArtwork && oldW > 0 && oldH > 0) {
      prevBuff = snapshotCanvas(layers.buff);
      prevGhost = snapshotCanvas(layers.ghost);
      prevPaint = snapshotCanvas(layers.paint);
    }

    state.width = newW;
    state.height = newH;
    state.dpr = newDpr;
    state.muralRect = computeMuralRect(newW, newH);

    Object.keys(layers).forEach((key) => {
      const c = layers[key];
      c.width = Math.round(newW * newDpr);
      c.height = Math.round(newH * newDpr);
      ctx[key].setTransform(newDpr, 0, 0, newDpr, 0, 0);
    });

    scratchCanvas.width = Math.round(SCRATCH_W * newDpr);
    scratchCanvas.height = Math.round(SCRATCH_H * newDpr);
    scratchCtx.setTransform(newDpr, 0, 0, newDpr, 0, 0);

    drawBrickWall(ctx.brick, newW, newH);
    drawMural(ctx.mural, newW, newH);
    drawLightingOverlay(ctx.lighting, newW, newH);

    if (preserveArtwork && prevBuff && prevGhost && prevPaint) {
      ctx.buff.drawImage(prevBuff, 0, 0, newW, newH);
      ctx.ghost.drawImage(prevGhost, 0, 0, newW, newH);
      ctx.paint.drawImage(prevPaint, 0, 0, newW, newH);
    } else {
      drawBuffCoat(ctx.buff, newW, newH);
    }
  }

  function snapshotCanvas(sourceCanvas) {
    const copy = document.createElement("canvas");
    copy.width = sourceCanvas.width;
    copy.height = sourceCanvas.height;
    copy.getContext("2d").drawImage(sourceCanvas, 0, 0);
    return copy;
  }

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => resizeAll(true), 120);
  });

  // Boot
  setColor(state.color);
  resizeAll(false);
  requestAnimationFrame(tick);
})();
