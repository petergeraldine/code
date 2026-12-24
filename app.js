const GRID_COUNT = 24;
const RESET_MS = 15 * 60 * 1000;
const LONG_PRESS_MS = 3000;

/* ---------------------------------------------------------
   Adaptive DDMMYY Date & Trick Triple Helpers
   - target < 30000: unpadded [1..9999]
   - target in [30000, 299997]: 5-digit padded [10000..99999]
   - target > 299997: 6-digit padded [100000..999999]
--------------------------------------------------------- */
function getTodayDDMMYYTarget() {
  const active =
    typeof window !== "undefined" && typeof window.getQRCodeDate === "function"
      ? window.getQRCodeDate()
      : null;

  let dd;
  let mm;
  let yy;

  if (active && active.isoDate && /^\d{4}-\d{2}-\d{2}$/.test(active.isoDate)) {
    const [yyyy, month, day] = active.isoDate.split("-");
    dd = day;
    mm = month;
    yy = yyyy.slice(-2);
  } else {
    const now = new Date();
    dd = String(now.getDate()).padStart(2, "0");
    mm = String(now.getMonth() + 1).padStart(2, "0");
    yy = String(now.getFullYear()).slice(-2);
  }

  return parseInt(`${dd}${mm}${yy}`, 10);
}

function randomFive() {
  return String(Math.floor(10000 + Math.random() * 90000));
}

function generateTrickTripleForDate(target, existingCodes = []) {
  const used = new Set(existingCodes);

  const pickRange = () => {
    if (target < 30000) return { minVal: 1, maxVal: 9999, pad: 0 };
    if (target > 299997) return { minVal: 100000, maxVal: 999999, pad: 6 };
    return { minVal: 10000, maxVal: 99999, pad: 5 };
  };

  const { minVal, maxVal, pad } = pickRange();
  const fmt = (n) => (pad ? String(n).padStart(pad, "0") : String(n));

  for (let i = 0; i < 2000; i++) {
    const lowA = Math.max(minVal, target - 2 * maxVal);
    const highA = Math.min(maxVal, target - 2 * minVal);
    if (lowA > highA) break;

    const a = Math.floor(Math.random() * (highA - lowA + 1)) + lowA;
    const rem = target - a;

    const lowB = Math.max(minVal, rem - maxVal);
    const highB = Math.min(maxVal, rem - minVal);
    if (lowB > highB) continue;

    const b = Math.floor(Math.random() * (highB - lowB + 1)) + lowB;
    const c = target - a - b;
    if (c < minVal || c > maxVal) continue;

    const triple = [fmt(a), fmt(b), fmt(c)];
    if (new Set(triple).size === 3 && triple.every((v) => !used.has(v))) {
      return triple;
    }
  }

  const a = Math.max(minVal, Math.min(maxVal, Math.floor(target / 3)));
  const b = Math.max(minVal, Math.min(maxVal, Math.floor((target - a) / 2)));
  const c = target - a - b;
  return [fmt(a), fmt(b), fmt(c)];
}

const state = {
  selected: null,
  codes: [],
  tapCount: 0,
  locked: false,
  allSelectedIndices: [],
  lastReset: Date.now(),
  logoRed: false,
  forcedTriple: ["00000", "00000", "00000"],
  isDuplicateSelection: false,
};

const gridEl = document.getElementById("grid");
const logoOrangeEl = document.getElementById("logo-orange");
const logoRedEl = document.getElementById("logo-red");
const overlayEl = document.getElementById("overlay");
const overlayCanvasEl = document.getElementById("overlay-canvas");
const duplicateMsgEl = document.getElementById("duplicate-msg");

/* ---------------------------------------------------------
   Offline Fallback QR Renderer (Version 1 / L-level Byte Mode)
   Used only if window.QRCode.toCanvas is unavailable.
--------------------------------------------------------- */
function buildOfflineQRMatrix(text) {
  const bytes = new TextEncoder().encode(String(text));
  const size = 21;
  const matrix = Array.from({ length: size }, () => Array(size).fill(null));
  const reserved = Array.from({ length: size }, () => Array(size).fill(false));

  const placeFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        matrix[rr][cc] = inBox && (border || center);
        reserved[rr][cc] = true;
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    const bit = i % 2 === 0;
    matrix[6][i] = bit;
    reserved[6][i] = true;
    matrix[i][6] = bit;
    reserved[i][6] = true;
  }

  matrix[size - 8][8] = true;
  reserved[size - 8][8] = true;

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    if (i < size) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }

  // Build data bits (mode 0100 + length + payload + pad)
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const totalDataBits = 19 * 8;
  const termLen = Math.min(4, totalDataBits - bits.length);
  if (termLen > 0) pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < totalDataBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx++;
  }

  // Reed-Solomon GF(256) ECC (7 bytes for V1-L)
  const gfExp = new Array(512).fill(0);
  const gfLog = new Array(256).fill(0);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    gfExp[i] = x;
    gfLog[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) gfExp[i] = gfExp[i - 255];

  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : gfExp[gfLog[a] + gfLog[b]]);

  const genPoly = [1];
  for (let i = 0; i < 7; i++) {
    const next = new Array(genPoly.length + 1).fill(0);
    for (let j = 0; j < genPoly.length; j++) {
      next[j] ^= genPoly[j];
      next[j + 1] ^= gfMul(genPoly[j], gfExp[i]);
    }
    genPoly.splice(0, genPoly.length, ...next);
  }

  const dataBytes = [];
  for (let i = 0; i < totalDataBits; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
    dataBytes.push(byte);
  }

  const ecc = new Array(7).fill(0);
  for (const d of dataBytes) {
    const factor = d ^ ecc[0];
    ecc.shift();
    ecc.push(0);
    for (let i = 0; i < 7; i++) ecc[i] ^= gfMul(genPoly[i + 1], factor);
  }

  const codewordBits = [];
  for (const b of [...dataBytes, ...ecc]) {
    for (let i = 7; i >= 0; i--) codewordBits.push((b >> i) & 1);
  }

  // Zigzag placement with mask 0 ((r + c) % 2 === 0)
  let bitIdx = 0;
  let dirUp = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col = 5;
    for (let i = 0; i < size; i++) {
      const r = dirUp ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (reserved[r][c]) continue;
        const bit = bitIdx < codewordBits.length ? codewordBits[bitIdx++] : 0;
        const masked = (r + c) % 2 === 0 ? bit ^ 1 : bit;
        matrix[r][c] = masked === 1;
      }
    }
    dirUp = !dirUp;
  }

  // Format bits for EC level L (01) and mask 0 (000) -> 0x77c0
  const formatBits = 0x77c0;
  for (let i = 0; i < 15; i++) {
    const dark = ((formatBits >> (14 - i)) & 1) === 1;
    if (i < 6) matrix[i][8] = dark;
    else if (i === 6) matrix[7][8] = dark;
    else if (i === 7) matrix[8][8] = dark;
    else if (i === 8) matrix[8][7] = dark;
    else matrix[8][14 - i] = dark;

    if (i < 8) {
      matrix[8][size - 1 - i] = dark;
    } else {
      matrix[size - 15 + i][8] = dark;
    }
  }

  return matrix;
}

function renderQRToCanvas(canvas, value, sizePx) {
  canvas.width = sizePx;
  canvas.height = sizePx;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, sizePx, sizePx);

  if (window.QRCode && typeof window.QRCode.toCanvas === "function") {
    window.QRCode.toCanvas(canvas, String(value), {
      width: sizePx,
      margin: 2,
      color: { dark: "#000000", light: "#ffffff" },
    }).catch(() => {});
    return;
  }

  // Offline-safe local QR render (no external network fallback)
  try {
    const matrix = buildOfflineQRMatrix(value);
    const quiet = 2;
    const total = matrix.length + quiet * 2;
    const cell = sizePx / total;
    ctx.fillStyle = "#000000";
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix.length; c++) {
        if (matrix[r][c]) {
          ctx.fillRect(
            Math.floor((c + quiet) * cell),
            Math.floor((r + quiet) * cell),
            Math.ceil(cell),
            Math.ceil(cell)
          );
        }
      }
    }
  } catch {
    // Keep white canvas if encoding fails
  }
}

function syncLogo() {
  logoOrangeEl.classList.toggle("is-visible", !state.logoRed);
  logoRedEl.classList.toggle("is-visible", state.logoRed);
}

function syncOverlay() {
  if (state.selected === null) {
    overlayEl.classList.add("hidden");
    duplicateMsgEl.classList.add("hidden");
    return;
  }

  renderQRToCanvas(overlayCanvasEl, state.selected, 600);
  duplicateMsgEl.classList.toggle("hidden", !state.isDuplicateSelection);
  overlayEl.classList.remove("hidden");
}

function renderTileCanvas(index, value) {
  const canvas = gridEl.querySelector(`canvas[data-index="${index}"]`);
  if (canvas) renderQRToCanvas(canvas, value, 120);
}

function buildGrid() {
  gridEl.innerHTML = "";

  state.codes.forEach((num, index) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "qr-tile";
    btn.setAttribute("aria-label", `QR tile ${index + 1}`);

    const canvas = document.createElement("canvas");
    canvas.className = "qr-canvas";
    canvas.dataset.index = String(index);
    btn.appendChild(canvas);

    let pressTimer = null;
    let longPressed = false;

    const clearPress = () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };

    const startPress = () => {
      longPressed = false;
      if (index === GRID_COUNT - 1) {
        pressTimer = setTimeout(() => {
          longPressed = true;
          generateCodes();
        }, LONG_PRESS_MS);
      }
    };

    btn.addEventListener("pointerdown", startPress);
    btn.addEventListener("pointerup", clearPress);
    btn.addEventListener("pointercancel", clearPress);
    btn.addEventListener("pointerleave", clearPress);

    btn.addEventListener("click", () => {
      if (longPressed) return;
      handleTilePress(index, num);
    });

    gridEl.appendChild(btn);
    renderQRToCanvas(canvas, num, 120);
  });
}

function handleTilePress(index, num) {
  if (state.allSelectedIndices.includes(index)) {
    state.isDuplicateSelection = true;
    state.selected = state.codes[index];
    syncOverlay();
    return;
  }

  if (state.locked || state.tapCount >= 5) {
    state.allSelectedIndices.push(index);
    state.isDuplicateSelection = false;
    state.selected = state.codes[index];
    syncOverlay();
    return;
  }

  if (state.tapCount === 0) {
    state.logoRed = true;
    syncLogo();
    state.codes[index] = randomFive();
    state.tapCount = 1;
    state.allSelectedIndices.push(index);
    state.isDuplicateSelection = false;
    state.selected = state.codes[index];
    renderTileCanvas(index, state.codes[index]);
    syncOverlay();
    return;
  }

  if (state.tapCount === 1) {
    state.codes[index] = randomFive();
    state.tapCount = 2;
    state.allSelectedIndices.push(index);
    state.isDuplicateSelection = false;
    state.selected = state.codes[index];
    renderTileCanvas(index, state.codes[index]);
    syncOverlay();
    return;
  }

  if (state.tapCount >= 2 && state.tapCount <= 4) {
    const forcedIndex = state.tapCount - 2;
    state.codes[index] = state.forcedTriple[forcedIndex];
    state.allSelectedIndices.push(index);

    const nextCount = state.tapCount + 1;
    if (nextCount >= 5) state.locked = true;
    state.tapCount = nextCount;
    state.isDuplicateSelection = false;
    state.selected = state.codes[index];
    renderTileCanvas(index, state.codes[index]);
    syncOverlay();
    return;
  }

  state.allSelectedIndices.push(index);
  state.isDuplicateSelection = false;
  state.selected = num;
  syncOverlay();
}

function generateCodes() {
  const arr = Array.from({ length: GRID_COUNT }, randomFive);
  const target = getTodayDDMMYYTarget();

  state.codes = arr;
  state.forcedTriple = generateTrickTripleForDate(target, arr);
  state.allSelectedIndices = [];
  state.tapCount = 0;
  state.locked = false;
  state.selected = null;
  state.lastReset = Date.now();
  state.logoRed = false;
  state.isDuplicateSelection = false;

  syncLogo();
  syncOverlay();
  buildGrid();
}

overlayEl.addEventListener("click", () => {
  state.selected = null;
  state.isDuplicateSelection = false;
  syncOverlay();
});

window.addEventListener("qrcode:datechange", () => {
  if (state.tapCount === 0 && !state.locked) {
    generateCodes();
  }
});

setInterval(() => {
  if (Date.now() - state.lastReset > RESET_MS) {
    generateCodes();
  }
}, 10000);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

generateCodes();
