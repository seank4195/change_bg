/* 배경 교체 카메라 - 모바일 PWA
 * 사람 인식: MediaPipe Tasks Vision ImageSegmenter (selfie_segmenter)
 * 처리는 모두 기기 안에서 이루어지며 사진은 외부로 전송되지 않습니다.
 */
const MP_VER = "0.10.14";
const MP_CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}`;
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite";
const SEG_LONG = 384;          // 인식용 축소 이미지의 긴 변(px). 작을수록 빠름
const TIMERS = [0, 3, 10];

const $ = (id) => document.getElementById(id);
const video = $("video"), out = $("out"), octx = out.getContext("2d");

// ------------------------------------------------------------ 설정
const DEFAULTS = { threshold: 0.5, mirror: true, preview: true, hq: false, color: "#00b140",
  saveMode: "gallery", bg: "preset:sunset", invert: false, timer: 0, facing: "user" };
const S = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("bgcam.settings") || "{}") }; }
  catch { return { ...DEFAULTS }; }
})();
const saveSettings = () => localStorage.setItem("bgcam.settings", JSON.stringify(S));

// ------------------------------------------------------------ IndexedDB
let dbP;
const db = () => dbP ??= new Promise((res, rej) => {
  const r = indexedDB.open("bgcam", 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("photos", { keyPath: "id" });
    r.result.createObjectStore("backgrounds", { keyPath: "id" });
  };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function idb(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => res(req?.result);
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
}
const dbPut = (s, v) => idb(s, "readwrite", (st) => st.put(v));
const dbDel = (s, k) => idb(s, "readwrite", (st) => st.delete(k));
const dbAll = (s) => idb(s, "readonly", (st) => st.getAll());
const dbClear = (s) => idb(s, "readwrite", (st) => st.clear());

// ------------------------------------------------------------ UI 도우미
let toastTimer;
function toast(msg, ms = 2200) {
  const t = $("toast"); t.textContent = msg; t.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), ms);
}
const setStatus = (msg) => { $("status").textContent = msg || ""; };
const pad = (n) => String(n).padStart(2, "0");
function fileName(d = new Date()) {
  return `photo_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.jpg`;
}
function loadImage(blob) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(blob), img = new Image();
    img.onload = () => res(Object.assign(img, { _url: url }));
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("이미지를 열 수 없어요")); };
    img.src = url;
  });
}
function downloadBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function mulberry32(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ------------------------------------------------------------ 기본 제공 배경
function lin(c, w, h, stops, vertical = true) {
  const g = vertical ? c.createLinearGradient(0, 0, 0, h) : c.createLinearGradient(0, 0, w, h);
  stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
  c.fillStyle = g; c.fillRect(0, 0, w, h);
}

const PRESETS = [
  { id: "preset:sunset", name: "노을", draw(c, w, h) {
    lin(c, w, h, ["#2b1055", "#d53369", "#ff8c42", "#ffd194"]);
    const r = Math.min(w, h) * 0.18, g = c.createRadialGradient(w / 2, h * 0.72, 0, w / 2, h * 0.72, r * 2.2);
    g.addColorStop(0, "rgba(255,240,200,1)"); g.addColorStop(0.45, "rgba(255,200,120,.6)"); g.addColorStop(1, "rgba(255,200,120,0)");
    c.fillStyle = g; c.fillRect(0, 0, w, h);
    lin2(c, 0, h * 0.8, w, h * 0.2, ["rgba(30,10,50,.0)", "rgba(30,10,50,.85)"]);
  } },
  { id: "preset:ocean", name: "바다", draw(c, w, h) {
    lin(c, w, h * 0.55, ["#56ccf2", "#bde9fb"]);
    lin2(c, 0, h * 0.55, w, h * 0.45, ["#1c92d2", "#0b4f8a"]);
    const rnd = mulberry32(7); c.strokeStyle = "rgba(255,255,255,.25)"; c.lineWidth = Math.max(1, h / 400);
    for (let i = 0; i < 40; i++) { const y = h * (0.57 + rnd() * 0.42), x = rnd() * w, l = w * (0.03 + rnd() * 0.08);
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + l, y); c.stroke(); }
  } },
  { id: "preset:studio", name: "스튜디오", draw(c, w, h) {
    const g = c.createRadialGradient(w / 2, h * 0.4, 0, w / 2, h * 0.4, Math.max(w, h) * 0.75);
    g.addColorStop(0, "#9a9ea6"); g.addColorStop(1, "#2a2c31"); c.fillStyle = g; c.fillRect(0, 0, w, h);
  } },
  { id: "preset:night", name: "밤하늘", draw(c, w, h) {
    lin(c, w, h, ["#020111", "#191970", "#3a2c6b"]);
    const rnd = mulberry32(42), n = Math.round((w * h) / 2500);
    for (let i = 0; i < n; i++) { c.globalAlpha = 0.3 + rnd() * 0.7; c.fillStyle = "#fff";
      c.beginPath(); c.arc(rnd() * w, rnd() * h * 0.85, rnd() * Math.max(1, w / 700) + 0.4, 0, 7); c.fill(); }
    c.globalAlpha = 1;
  } },
  { id: "preset:bokeh", name: "보케", draw(c, w, h) {
    lin(c, w, h, ["#141e30", "#243b55"], false);
    const rnd = mulberry32(3), cols = ["255,214,10", "255,140,66", "120,200,255", "255,255,255"];
    for (let i = 0; i < 38; i++) { const r = Math.min(w, h) * (0.03 + rnd() * 0.09), x = rnd() * w, y = rnd() * h;
      const g = c.createRadialGradient(x, y, 0, x, y, r), col = cols[i % cols.length];
      g.addColorStop(0, `rgba(${col},.55)`); g.addColorStop(0.8, `rgba(${col},.25)`); g.addColorStop(1, `rgba(${col},0)`);
      c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); }
  } },
  { id: "preset:pastel", name: "파스텔", draw(c, w, h) { lin(c, w, h, ["#fbc2eb", "#a6c1ee", "#c2e9fb"], false); } },
];

function lin2(c, x, y, w, h, stops) {
  const g = c.createLinearGradient(0, y, 0, y + h);
  stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
  c.fillStyle = g; c.fillRect(x, y, w, h);
}

// ------------------------------------------------------------ 배경 목록
const userBgs = new Map();     // id -> { id, name, blob, url, img }
let bgCache = null, bgCacheKey = "";

function modeOf(id) {
  if (id === "mode:off") return "off";
  if (id === "mode:blur") return "blur";
  if (id === "mode:color") return "color";
  return "image";
}
async function selectBg(id) {
  if (!id.startsWith("mode:") && !PRESETS.some((p) => p.id === id) && !userBgs.has(id)) id = DEFAULTS.bg;
  S.bg = id; saveSettings(); bgCacheKey = "";
  const u = userBgs.get(id);
  if (u && !u.img) { try { u.img = await loadImage(u.blob); } catch (e) { toast(e.message); } bgCacheKey = ""; }
  renderStrip();
}
function getBgCanvas(W, H) {
  const key = `${S.bg}|${W}x${H}`;
  if (key === bgCacheKey && bgCache) return bgCache;
  const preset = PRESETS.find((p) => p.id === S.bg), u = userBgs.get(S.bg);
  if (!preset && !(u && u.img)) return null;
  const c = bgCache && bgCache.width === W && bgCache.height === H ? bgCache : document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d"); x.clearRect(0, 0, W, H);
  if (preset) preset.draw(x, W, H);
  else {                                   // 비율 유지 + 화면 꽉 채우기(가운데 크롭)
    const iw = u.img.naturalWidth, ih = u.img.naturalHeight, s = Math.max(W / iw, H / ih);
    x.imageSmoothingQuality = "high";
    x.drawImage(u.img, (W - iw * s) / 2, (H - ih * s) / 2, iw * s, ih * s);
  }
  bgCache = c; bgCacheKey = key; return c;
}
const presetThumbs = {};
function presetThumb(p) {
  if (!presetThumbs[p.id]) { const c = document.createElement("canvas"); c.width = 116; c.height = 116;
    p.draw(c.getContext("2d"), 116, 116); presetThumbs[p.id] = c.toDataURL("image/jpeg", 0.8); }
  return presetThumbs[p.id];
}
function renderStrip() {
  const strip = $("bgStrip"), keepScroll = strip.scrollLeft;
  strip.textContent = "";
  const add = (id, label, opts = {}) => {
    const b = document.createElement("button");
    b.className = "bg-item" + (S.bg === id ? " sel" : ""); b.type = "button";
    const sw = document.createElement("span"); sw.className = "sw";
    if (opts.img) sw.style.backgroundImage = `url("${opts.img}")`;
    if (opts.color) sw.style.background = opts.color;
    if (opts.icon) sw.textContent = opts.icon;
    const lb = document.createElement("span"); lb.className = "lb"; lb.textContent = label;
    b.append(sw, lb);
    b.onclick = opts.onclick || (() => {
      if (id === "mode:color" && S.bg === "mode:color") { $("colorPick").value = S.color; $("colorPick").click(); return; }
      selectBg(id);
    });
    if (opts.removable && S.bg === id) {
      const x = document.createElement("button"); x.className = "x"; x.type = "button"; x.textContent = "✕";
      x.setAttribute("aria-label", "배경 삭제");
      x.onclick = async (e) => { e.stopPropagation();
        if (!confirm("이 배경을 목록에서 지울까요?")) return;
        const u = userBgs.get(id); if (u?.img?._url) URL.revokeObjectURL(u.img._url); if (u?.url) URL.revokeObjectURL(u.url);
        userBgs.delete(id); await dbDel("backgrounds", id); selectBg(DEFAULTS.bg); };
      b.append(x);
    }
    strip.append(b);
  };
  add("add", "추가", { icon: "＋", onclick: () => $("fileBg").click() });
  add("mode:blur", "흐림", { icon: "◌" });
  add("mode:color", "단색", { color: S.color });
  PRESETS.forEach((p) => add(p.id, p.name, { img: presetThumb(p) }));
  [...userBgs.values()].sort((a, b) => b.created - a.created)
    .forEach((u) => add(u.id, u.name || "내 사진", { img: u.url, removable: true }));
  add("mode:off", "원본", { icon: "📷" });
  strip.scrollLeft = keepScroll;
}
async function importBackgrounds(files) {
  let last = null;
  for (const f of files) {
    try {
      const img = await loadImage(f), max = 2560, s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      let blob = f;
      if (s < 1 || !/^image\/(jpeg|png|webp)$/.test(f.type)) {         // 큰 사진은 줄여서 저장(메모리 절약)
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
      }
      URL.revokeObjectURL(img._url);
      const id = "user:" + Date.now() + Math.random().toString(36).slice(2, 6);
      const rec = { id, name: (f.name || "내 사진").replace(/\.[^.]+$/, ""), blob, created: Date.now() };
      await dbPut("backgrounds", rec);
      userBgs.set(id, { ...rec, url: URL.createObjectURL(blob) });
      last = id;
    } catch (e) { toast("배경을 추가하지 못했어요: " + (e.message || e)); }
  }
  if (last) { await selectBg(last); toast("배경을 추가했어요"); }
}

// ------------------------------------------------------------ 사람 인식
let segmenter = null, segW = 0, segH = 0, prob = null, maskReady = false, lastTs = 0;
const segCanvas = document.createElement("canvas"), sctx = segCanvas.getContext("2d", { willReadFrequently: true });
const maskCanvas = document.createElement("canvas"), mctx = maskCanvas.getContext("2d");
const person = document.createElement("canvas"), pctx = person.getContext("2d");
const tiny = document.createElement("canvas"), tctx = tiny.getContext("2d");
let maskImg = null;

async function initSegmenter() {
  setStatus("AI 모델 불러오는 중…");
  try {
    const { FilesetResolver, ImageSegmenter } = await import(`${MP_CDN}/vision_bundle.mjs`);
    const fileset = await FilesetResolver.forVisionTasks(`${MP_CDN}/wasm`);
    const opts = (delegate) => ({ baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO", outputCategoryMask: false, outputConfidenceMasks: true });
    try { segmenter = await ImageSegmenter.createFromOptions(fileset, opts("GPU")); }
    catch (e) { console.warn("GPU 사용 불가, CPU로 전환", e); segmenter = await ImageSegmenter.createFromOptions(fileset, opts("CPU")); }
    setStatus("");
  } catch (e) {
    console.error(e);
    setStatus("AI 모델을 불러오지 못했어요");
    toast("처음 한 번은 인터넷 연결이 필요해요. 연결을 확인하고 새로고침해 주세요.", 5000);
  }
}
function onMask(result) {
  const masks = result.confidenceMasks;
  if (!masks || !masks.length) return;
  const m = masks.length > 1 ? masks[masks.length - 1] : masks[0];   // 사람(person) 확률
  const data = m.getAsFloat32Array();
  if (data.length !== segW * segH) return;
  if (!prob || prob.length !== data.length) prob = new Float32Array(data);
  else for (let i = 0; i < data.length; i++) prob[i] = 0.6 * data[i] + 0.4 * prob[i];  // 깜빡임 완화
  const lo = Math.max(0, S.threshold - 0.15), hi = Math.min(1, S.threshold + 0.15), k = 255 / (hi - lo);
  const px = maskImg.data, inv = S.invert;
  for (let i = 0, j = 3; i < prob.length; i++, j += 4) {
    let v = inv ? 1 - prob[i] : prob[i];
    v = (v - lo) * k; px[j] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  mctx.putImageData(maskImg, 0, 0);
  maskReady = true;
}

// canvas filter(blur) 지원 여부를 실제로 그려서 확인 (Safari 구버전은 미지원)
const filterOK = (() => {
  try { const c = document.createElement("canvas"); c.width = c.height = 9; const x = c.getContext("2d");
    x.filter = "blur(2px)"; x.fillStyle = "#fff"; x.fillRect(4, 4, 1, 1);
    return x.getImageData(1, 4, 1, 1).data[3] > 0; } catch { return false; }
})();

// ------------------------------------------------------------ 카메라 & 렌더링
let stream = null, running = false, started = false, W = 0, H = 0, wakeLock = null;

async function startCamera() {
  stopCamera();
  if (!window.isSecureContext) throw new Error("HTTPS 주소에서만 카메라를 쓸 수 있어요.");
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("이 브라우저는 카메라를 지원하지 않아요.");
  const size = S.hq ? { width: { ideal: 1920 }, height: { ideal: 1080 } } : { width: { ideal: 1280 }, height: { ideal: 720 } };
  stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: S.facing }, ...size } });
  video.srcObject = stream;
  await video.play();
  running = true; prob = null; maskReady = false;
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* 선택 기능 */ }
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
  $("btnFlip").hidden = cams.length < 2;
}
function stopCamera() {
  running = false;
  stream?.getTracks().forEach((t) => t.stop()); stream = null;
  wakeLock?.release?.().catch(() => {}); wakeLock = null;
}
function ensureSizes() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return false;
  if (vw !== W || vh !== H) {
    W = vw; H = vh;
    out.width = person.width = W; out.height = person.height = H;
    const s = SEG_LONG / Math.max(W, H);
    segW = Math.round(W * s); segH = Math.round(H * s);
    segCanvas.width = maskCanvas.width = segW; segCanvas.height = maskCanvas.height = segH;
    maskImg = mctx.createImageData(segW, segH); maskImg.data.fill(255);
    tiny.width = Math.max(8, Math.round(W / 12)); tiny.height = Math.max(8, Math.round(H / 12));
    prob = null; maskReady = false; bgCacheKey = "";
  }
  return true;
}
function drawVideo(ctx, mirror, w = W, h = H) {
  ctx.save();
  if (mirror) { ctx.translate(w, 0); ctx.scale(-1, 1); }
  ctx.drawImage(video, 0, 0, w, h);
  ctx.restore();
}
function renderFrame() {
  if (!running || video.readyState < 2 || !ensureSizes()) return;
  const mode = modeOf(S.bg), mirror = S.mirror && S.facing === "user";

  if (mode !== "off" && segmenter) {
    sctx.drawImage(video, 0, 0, segW, segH);
    let ts = performance.now(); if (ts <= lastTs) ts = lastTs + 1; lastTs = ts;
    try { segmenter.segmentForVideo(segCanvas, ts, onMask); } catch (e) { console.warn(e); }
  }
  octx.globalCompositeOperation = "source-over";
  if (mode === "off" || !maskReady) { drawVideo(octx, mirror); return; }

  // 1) 배경
  if (mode === "color") { octx.fillStyle = S.color; octx.fillRect(0, 0, W, H); }
  else if (mode === "blur") {
    if (filterOK) { drawVideo(octx, mirror); octx.filter = `blur(${Math.round(Math.max(W, H) / 70)}px)`; drawVideo(octx, mirror); octx.filter = "none"; }
    else { drawVideo(tctx, mirror, tiny.width, tiny.height); octx.imageSmoothingQuality = "high"; octx.drawImage(tiny, 0, 0, W, H); }
  } else {
    const bg = getBgCanvas(W, H);
    if (bg) octx.drawImage(bg, 0, 0); else { octx.fillStyle = "#000"; octx.fillRect(0, 0, W, H); }
  }
  // 2) 사람만 오려내기 (마스크를 원본 크기로 확대하면 경계가 자연스럽게 부드러워짐)
  pctx.globalCompositeOperation = "source-over"; pctx.clearRect(0, 0, W, H);
  pctx.save(); if (mirror) { pctx.translate(W, 0); pctx.scale(-1, 1); }
  pctx.drawImage(video, 0, 0, W, H);
  pctx.globalCompositeOperation = "destination-in";
  pctx.imageSmoothingQuality = "high";
  pctx.drawImage(maskCanvas, 0, 0, W, H);
  pctx.restore(); pctx.globalCompositeOperation = "source-over";
  // 3) 합성
  octx.drawImage(person, 0, 0);
}
// 카메라 전환 시에도 끊기지 않도록 requestAnimationFrame 사용
let loopStarted = false;
function loop() {
  loopStarted = true;
  try { renderFrame(); } catch (e) { console.error(e); }
  requestAnimationFrame(loop);
}

// ------------------------------------------------------------ 촬영
let countdownTimer = null;
function flash() { const f = $("flash"); f.classList.add("on"); requestAnimationFrame(() => requestAnimationFrame(() => f.classList.remove("on"))); }
function onShutter() {
  if (countdownTimer) { cancelCountdown(); toast("타이머 취소"); return; }
  if (!S.timer) { capture(); return; }
  let n = S.timer; const cd = $("countdown");
  cd.hidden = false; cd.textContent = n; $("btnShutter").classList.add("counting");
  countdownTimer = setInterval(() => {
    n -= 1;
    if (n <= 0) { cancelCountdown(); capture(); } else cd.textContent = n;
  }, 1000);
}
function cancelCountdown() { clearInterval(countdownTimer); countdownTimer = null; $("countdown").hidden = true; $("btnShutter").classList.remove("counting"); }

async function capture() {
  if (!running || !W) { toast("카메라가 준비되지 않았어요"); return; }
  flash();
  navigator.vibrate?.(30);
  const blob = await new Promise((r) => out.toBlob(r, "image/jpeg", 0.92));
  if (!blob) { toast("사진을 만들지 못했어요"); return; }
  const now = new Date();
  const item = { id: String(now.getTime()), created: now.getTime(), name: fileName(now), blob, w: W, h: H };
  try { await dbPut("photos", item); }
  catch (e) { toast("저장 공간이 부족해요. 앱 갤러리를 정리해 주세요."); console.error(e); }
  setLastThumb(item);
  if (S.saveMode === "download") downloadBlob(blob, item.name);
  if (S.preview) openPreview(item);
  else toast(S.saveMode === "download" ? "다운로드했어요" : "앱 갤러리에 저장했어요");
}

// ------------------------------------------------------------ 미리보기
let pvItem = null, pvUrl = null, lastThumbUrl = null;
function setLastThumb(item) {
  const img = $("lastThumb");
  if (lastThumbUrl) URL.revokeObjectURL(lastThumbUrl);
  lastThumbUrl = item ? URL.createObjectURL(item.blob) : null;
  img.hidden = !item; if (item) img.src = lastThumbUrl; else img.removeAttribute("src");
}
async function refreshLastThumb() {
  const all = await dbAll("photos").catch(() => []);
  all.sort((a, b) => b.created - a.created);
  setLastThumb(all[0] || null);
  return all;
}
function openPreview(item) {
  pvItem = item;
  if (pvUrl) URL.revokeObjectURL(pvUrl);
  pvUrl = URL.createObjectURL(item.blob);
  $("previewImg").src = pvUrl;
  $("previewInfo").textContent = `${item.name} · ${item.w}×${item.h} · 앱 갤러리에 보관 중`;
  $("preview").hidden = false;
}
function closePreview() {
  $("preview").hidden = true; pvItem = null;
  if (pvUrl) { URL.revokeObjectURL(pvUrl); pvUrl = null; }
}
async function sharePhoto(item) {
  const file = new File([item.blob], item.name, { type: "image/jpeg" });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: item.name }); return; }
    catch (e) { if (e.name === "AbortError") return; console.warn(e); }
  }
  downloadBlob(item.blob, item.name);
  toast("공유를 지원하지 않아 다운로드했어요");
}

// ------------------------------------------------------------ 앱 갤러리
const galUrls = [];
async function openGallery() {
  const grid = $("galGrid"); grid.textContent = "";
  galUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const all = await refreshLastThumb();
  $("galCount").textContent = all.length ? `(${all.length})` : "";
  $("galEmpty").hidden = all.length > 0;
  for (const it of all) {
    const b = document.createElement("button"), img = document.createElement("img"), u = URL.createObjectURL(it.blob);
    galUrls.push(u); img.src = u; img.alt = it.name; img.loading = "lazy";
    b.append(img); b.onclick = () => openPreview(it); grid.append(b);
  }
  $("gallery").hidden = false;
}
function closeGallery() { $("gallery").hidden = true; galUrls.splice(0).forEach((u) => URL.revokeObjectURL(u)); }

// ------------------------------------------------------------ 설정 화면
function bindSettings() {
  const thr = $("setThreshold"), thrVal = $("thrVal");
  const showThr = () => (thrVal.textContent = Number(S.threshold).toFixed(2));
  thr.value = S.threshold; showThr();
  thr.oninput = () => { S.threshold = Number(thr.value); showThr(); saveSettings(); };
  const chk = (id, key, after) => { const el = $(id); el.checked = !!S[key];
    el.onchange = () => { S[key] = el.checked; saveSettings(); after?.(); }; };
  chk("setMirror", "mirror");
  chk("setPreview", "preview");
  chk("setInvert", "invert");
  chk("setHQ", "hq", () => started && startCamera().catch((e) => toast(e.message)));
  const col = $("setColor"); col.value = S.color;
  const setColor = (v) => { S.color = v; col.value = v; $("colorPick").value = v; saveSettings(); renderStrip(); };
  col.oninput = () => setColor(col.value);
  $("colorPick").oninput = (e) => setColor(e.target.value);
  document.querySelectorAll('input[name="saveMode"]').forEach((r) => {
    r.checked = r.value === S.saveMode;
    r.onchange = () => { if (r.checked) { S.saveMode = r.value; saveSettings(); } };
  });
  $("setClearGallery").onclick = async () => {
    if (!confirm("앱 갤러리의 사진을 모두 지울까요? (이미 내보낸 사진은 지워지지 않아요)")) return;
    await dbClear("photos"); setLastThumb(null); toast("앱 갤러리를 비웠어요");
  };
}
function timerLabel() { $("btnTimer").textContent = S.timer ? `⏱ ${S.timer}초` : "⏱ 끔"; }

// ------------------------------------------------------------ 시작
async function boot() {
  bindSettings(); timerLabel();
  try {
    for (const rec of await dbAll("backgrounds")) userBgs.set(rec.id, { ...rec, url: URL.createObjectURL(rec.blob) });
  } catch (e) { console.warn("IndexedDB 사용 불가", e); }
  await selectBg(S.bg);
  refreshLastThumb();
  navigator.storage?.persist?.().catch(() => {});

  $("btnStart").onclick = async () => {
    $("startMsg").textContent = "카메라 권한을 허용해 주세요…";
    try {
      await startCamera();
      started = true; $("startScreen").hidden = true;
      if (!loopStarted) loop();
      if (!segmenter) initSegmenter();
    } catch (e) {
      console.error(e);
      $("startMsg").textContent = e.name === "NotAllowedError"
        ? "카메라 권한이 거부됐어요. 브라우저 설정에서 카메라를 허용해 주세요."
        : (e.message || "카메라를 시작하지 못했어요.");
    }
  };
  $("btnShutter").onclick = onShutter;
  $("btnFlip").onclick = async () => {
    S.facing = S.facing === "user" ? "environment" : "user"; saveSettings();
    try { await startCamera(); } catch (e) { toast(e.message); }
  };
  $("btnTimer").onclick = () => { S.timer = TIMERS[(TIMERS.indexOf(S.timer) + 1) % TIMERS.length]; saveSettings(); timerLabel(); };
  $("btnGallery").onclick = openGallery;
  $("galClose").onclick = closeGallery;
  $("btnSettings").onclick = () => { $("settings").hidden = false; };
  $("setClose").onclick = () => { $("settings").hidden = true; };
  $("fileBg").onchange = async (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) importBackgrounds(files); };

  $("pvShare").onclick = () => pvItem && sharePhoto(pvItem);
  $("pvDownload").onclick = () => { if (pvItem) { downloadBlob(pvItem.blob, pvItem.name); toast("다운로드했어요"); } };
  $("pvClose").onclick = closePreview;
  $("pvDelete").onclick = async () => {
    if (!pvItem || !confirm("이 사진을 삭제할까요?")) return;
    await dbDel("photos", pvItem.id); closePreview(); await refreshLastThumb();
    if (!$("gallery").hidden) openGallery();
    toast("삭제했어요");
  };

  document.addEventListener("visibilitychange", () => {
    if (!started) return;
    if (document.hidden) { cancelCountdown(); stopCamera(); }
    else startCamera().catch((e) => toast(e.message));
  });
  if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("sw.js").catch(console.warn);
}
boot();
