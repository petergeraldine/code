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

  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    ctx.clearRect(0, 0, sizePx, sizePx);
    ctx.drawImage(img, 0, 0, sizePx, sizePx);
  };
  img.src = `https://api.qrserver.com/v1/create-qr-code/?size=${sizePx}x${sizePx}&data=${encodeURIComponent(value)}`;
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
