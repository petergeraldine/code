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
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const yy = String(now.getFullYear()).slice(-2);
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

/* ---------------------------------------------------------
   Self-Contained Offline QR Encoder (Versions 1-4, EC Level L)
   Zero external requests or extra files.
--------------------------------------------------------- */
const QR_GF_EXP = new Uint8Array(512);
const QR_GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    QR_GF_EXP[i] = x;
    QR_GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
})();

function qrGfMul(a, b) {
  return a === 0 || b === 0 ? 0 : QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
}

function qrRsGeneratorPoly(nsym) {
  let poly = [1];
  for (let i = 0; i < nsym; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = QR_GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= qrGfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly.slice(1);
}

function qrRsEncode(data, nsym) {
  const gen = qrRsGeneratorPoly(nsym);
  const ecc = new Array(nsym).fill(0);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ ecc[0];
    ecc.shift();
    ecc.push(0);
    for (let j = 0; j < nsym; j++) {
      ecc[j] ^= qrGfMul(gen[j], factor);
    }
  }
  return ecc;
}

const QR_SPECS = {
  1: { size: 21, totalCw: 26, ecCw: 7, align: [] },
  2: { size: 25, totalCw: 44, ecCw: 10, align: [6, 18] },
  3: { size: 29, totalCw: 70, ecCw: 15, align: [6, 22] },
  4: { size: 33, totalCw: 100, ecCw: 20, align: [6, 26] },
};

function buildQRMatrix(text) {
  const bytes = new TextEncoder().encode(String(text));
  let version = 0;
  for (const v of [1, 2, 3, 4]) {
    const spec = QR_SPECS[v];
    const dataCap = spec.totalCw - spec.ecCw;
    if (bytes.length + 2 <= dataCap) {
      version = v;
      break;
    }
  }
  if (!version) throw new Error("QR payload too long for embedded v1-v4 encoder");

  const spec = QR_SPECS[version];
  const size = spec.size;
  const dataCwCount = spec.totalCw - spec.ecCw;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  pushBits(0, Math.min(4, dataCwCount * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let p = 0;
  while (codewords.length < dataCwCount) {
    codewords.push(padBytes[p % 2]);
    p++;
  }

  const ecc = qrRsEncode(codewords, spec.ecCw);
  const stream = codewords.concat(ecc);

  const matrix = Array.from({ length: size }, () => new Array(size).fill(null));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));

  const placeFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        matrix[rr][cc] = inBox && (border || center) ? 1 : 0;
        reserved[rr][cc] = true;
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    const val = i % 2 === 0 ? 1 : 0;
    if (!reserved[6][i]) {
      matrix[6][i] = val;
      reserved[6][i] = true;
    }
    if (!reserved[i][6]) {
      matrix[i][6] = val;
      reserved[i][6] = true;
    }
  }

  if (spec.align.length) {
    for (const r of spec.align) {
      for (const c of spec.align) {
        if (reserved[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            matrix[r + dr][c + dc] = dist === 0 || dist === 2 ? 1 : 0;
            reserved[r + dr][c + dc] = true;
          }
        }
      }
    }
  }

  matrix[size - 8][8] = 1;
  reserved[size - 8][8] = true;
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

  let bitIdx = 0;
  let dirUp = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const row = dirUp ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (reserved[row][c]) continue;
        const bit =
          bitIdx < stream.length * 8
            ? (stream[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1
            : 0;
        matrix[row][c] = bit;
        bitIdx++;
      }
    }
    dirUp = !dirUp;
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && (r + c) % 2 === 0) {
        matrix[r][c] ^= 1;
      }
    }
  }

  const formatBits = 0x77c0;
  const getFmtBit = (k) => (formatBits >> (14 - k)) & 1;
  const aroundCoords = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
    [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  ];
  for (let k = 0; k < 15; k++) {
    const [r, c] = aroundCoords[k];
    matrix[r][c] = getFmtBit(k);
  }
  for (let k = 0; k < 8; k++) matrix[8][size - 1 - k] = getFmtBit(k);
  for (let k = 8; k < 15; k++) matrix[size - 15 + k][8] = getFmtBit(k);

  return matrix;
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

function renderQRToCanvas(canvas, value, sizePx) {
  canvas.width = sizePx;
  canvas.height = sizePx;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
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

  try {
    const matrix = buildQRMatrix(value);
    const quiet = 2;
    const totalModules = matrix.length + quiet * 2;
    const cell = sizePx / totalModules;

    ctx.fillStyle = "#000000";
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix.length; c++) {
        if (matrix[r][c]) {
          const x = Math.round((c + quiet) * cell);
          const y = Math.round((r + quiet) * cell);
          const w = Math.ceil((c + quiet + 1) * cell) - x;
          const h = Math.ceil((r + quiet + 1) * cell) - y;
          ctx.fillRect(x, y, w, h);
        }
      }
    }
  } catch {
    // Keep white canvas if payload exceeds embedded encoder capacity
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
