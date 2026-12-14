import { parseEpub } from "./epub.mjs";
import { installNavigation } from "./navigation.mjs";
import { installShelf, pdfCover, epubCover } from "./shelf.mjs";
import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { getDocument, PDFDataRangeTransport } from "pdfjs-dist/build/pdf.mjs";
import { WorkerMessageHandler } from "pdfjs-dist/build/pdf.worker.mjs";
import "@openai/mcp-extensions/app/styles.css";
import "./reader.css";
import { createLocalization } from "./localization.mjs";

const setLocale = createLocalization(document, navigator.language);

const app = new App({ name: "codex-reader", version: "0.7.1" }, {}, { autoResize: false });
globalThis.pdfjsWorker = { WorkerMessageHandler };
const root = document.documentElement;
const title = document.querySelector("#book-title");
const content = document.querySelector("#book-content");
const readingArea = document.querySelector("#reading-area");
const readingArticle = readingArea.querySelector("article");
const status = document.querySelector("#status");
const theme = document.querySelector("#theme");
const fileInput = document.querySelector("#file");
let hostTheme = "dark";
let currentBook = "";
let activeBook = null;
let bookReady = false;
let libraryBooks = [];
let saveTimer;
let preferenceTimer;
let libraryWrites = Promise.resolve();
let restoringPosition = false;
let zoomPercent = 100;
// Manual percentages use the panel width at the start of a zoom session.
let zoomBaseWidth = null;
let loadSequence = 0;
let pdfDocument = null;
let pdfLoadingTask = null;
let pdfActiveTask = null;
let pdfRenderTask = null;
let pdfPage = 1;
let pdfRenderSequence = 0;
let progressWrites = Promise.resolve();
let lastSavedPdfPosition = "";
let pdfPositionTimer;
let pdfProgressAvailable = true;
let resizeTimer;
let continuousObserver = null;
let continuousVersion = 0;
let continuousJobs = new Map();
let continuousWidth = 0;
let scrollFrame = 0;
const pdfOptions = document.querySelector("#pdf-options");
const pdfContent = document.querySelector("#pdf-content");
const pageInput = document.querySelector("#pdf-page");
const pdfMode = document.querySelector("#pdf-mode");
const toolbarSettings = document.querySelector("#toolbar-settings");
const toolbarToggle = document.querySelector("#toolbar-toggle");

let epub = null, toastTimer;
function toast(text) {
  const el = document.querySelector("#reader-toast");
  el.textContent = text; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.hidden = true, 2600);
}
const shelf = installShelf(rpc, openLibraryBook, () => libraryBooks, generateCover);
const navigation = installNavigation({
  navigate:navigatePdfPage, toggleSettings:setToolbarExpanded, save:queueLibraryPosition, toast,
  state:() => ({
    app, rpc, book:bookReady ? activeBook : null, pdf:pdfDocument, epub,
    get position() {
      const pos = currentPdfPosition() || currentTextPosition() || {};
      const label = pos.page ? "PDF · " + pos.page + " / " + pdfDocument.numPages : document.querySelector("#progress").textContent;
      return {...pos, label, top:readingArea.scrollTop === 0};
    },
  }),
});

function setToolbarExpanded(expanded) {
  toolbarSettings.hidden = !expanded;
  toolbarToggle.setAttribute("aria-expanded", String(expanded));

}

function startReading() {
  if (!toolbarSettings.hidden) setToolbarExpanded(false);
}

function stopContinuous() {
  continuousVersion += 1;
  continuousObserver?.disconnect();
  continuousObserver = null;
  for (const job of continuousJobs.values()) job.cancel();
  continuousJobs.clear();
  continuousWidth = 0;
}

function setCurrentPdfPage(page) {
  if (!pdfDocument) return;
  pdfPage = Math.max(1, Math.min(pdfDocument.numPages, page));
  pageInput.value = pdfPage;
  document.querySelector("#pdf-prev").disabled = pdfPage <= 1;
  document.querySelector("#pdf-next").disabled = pdfPage >= pdfDocument.numPages;
  updatePdfStatus();
  updateProgress();
  queueLibraryPosition();
}

function updatePdfStatus() {
  const label = document.createElement("span");
  if (pdfProgressAvailable) label.className = "page-summary";
  label.textContent = `PDF · 第 ${pdfPage} / ${pdfDocument.numPages} 页${pdfProgressAvailable ? "" : " · 阅读位置暂不可用"}`;
  status.replaceChildren(label);
}

function pdfDisplayWidth() {
  const panel = zoomBaseWidth ?? readingArea.clientWidth;
  const width = Number(document.querySelector("#reading-width").value) / 100;
  return Math.max(120, (panel - 48) * width) * zoomPercent / 100;
}

function scrollToPdfPage(page, fraction = 0) {
  const target = continuousObserver ? pdfContent.children[page - 1] : pdfContent.querySelector("#pdf-canvas");
  if (!target) return;
  const rect = target.getBoundingClientRect();
  readingArea.scrollTop += rect.top - readingArea.getBoundingClientRect().top + rect.height * fraction;
}

function currentPdfPosition() {
  if (!pdfDocument || readingArea.hidden) return null;
  const top = readingArea.getBoundingClientRect().top;
  let page = pdfPage;
  let target;
  if (continuousObserver) {
    const pages = pdfContent.children;
    let low = 0;
    let high = pages.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (pages[middle].getBoundingClientRect().top <= top + 1) low = middle;
      else high = middle - 1;
    }
    target = pages[low];
    page = low + 1;
  } else {
    target = pdfContent.querySelector(`#pdf-canvas[data-page="${page}"]`);
  }
  if (!target) return null;
  const rect = target.getBoundingClientRect();
  if (!rect.height) return null;
  const fraction = Math.max(0, Math.min(1, (top - rect.top) / rect.height));
  return { page, fraction: Math.round(fraction * 10000) / 10000 };
}

async function renderContinuousPage(element, version) {
  const pdf = pdfDocument;
  const pageNumber = Number(element.dataset.page);
  if (!pdf || element.querySelector("canvas") || continuousJobs.has(pageNumber)) return;
  const marker = { cancel() {} };
  continuousJobs.set(pageNumber, marker);
  let task;
  try {
    const page = await pdf.getPage(pageNumber);
    if (version !== continuousVersion || continuousJobs.get(pageNumber) !== marker) return;
    const base = page.getViewport({ scale: 1 });
    const scale = pdfDisplayWidth() / base.width;
    const viewport = page.getViewport({ scale });
    element.style.width = `${Math.floor(viewport.width)}px`;
    element.style.setProperty("--page-height", `${Math.floor(viewport.height)}px`);
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-label", `PDF 第 ${pageNumber} 页`);
    const outputScale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16777216 / (viewport.width * viewport.height)));
    canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
    canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    task = page.render({ canvas, viewport, transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null });
    continuousJobs.set(pageNumber, task);
    await task.promise;
    if (version === continuousVersion && continuousJobs.get(pageNumber) === task) {
      element.replaceChildren(canvas);
      navigation.attachText(element, page, viewport);
    }
  } catch (error) {
    if (version === continuousVersion && error.name !== "RenderingCancelledException") status.textContent = `PDF 第 ${pageNumber} 页显示失败 · ${error.message}`;
  } finally {
    const active = continuousJobs.get(pageNumber);
    if (active === marker || active === task) continuousJobs.delete(pageNumber);
  }
}

async function showContinuousPdf(page, fraction = 0) {
  const pdf = pdfDocument;
  if (!pdf) return;
  stopContinuous();
  pdfRenderSequence += 1;
  pdfRenderTask?.cancel();
  pdfRenderTask = null;
  const version = continuousVersion;
  const firstPage = await pdf.getPage(page);
  if (version !== continuousVersion || pdf !== pdfDocument) return;
  const base = firstPage.getViewport({ scale: 1 });
  const width = pdfDisplayWidth();
  const height = width * base.height / base.width;
  continuousWidth = readingArea.clientWidth;
  const fragment = document.createDocumentFragment();
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const element = document.createElement("div");
    element.className = "pdf-page";
    element.dataset.page = number;
    element.style.width = `${Math.floor(width)}px`;
    element.style.setProperty("--page-height", `${Math.floor(height)}px`);
    fragment.append(element);
  }
  pdfContent.replaceChildren(fragment);
  continuousObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const number = Number(entry.target.dataset.page);
      if (entry.isIntersecting) renderContinuousPage(entry.target, version);
      else {
        continuousJobs.get(number)?.cancel();
        continuousJobs.delete(number);
        entry.target.replaceChildren();
      }
    }
  }, { root: readingArea, rootMargin: "500px 0px" });
  for (const element of pdfContent.children) continuousObserver.observe(element);
  setCurrentPdfPage(page);
  scrollToPdfPage(pdfPage, fraction);
}

function navigatePdfPage(page, fraction = 0) {
  if (!pdfDocument) return;
  const target = Math.max(1, Math.min(pdfDocument.numPages, page));
  if (pdfMode.value === "continuous") {
    setCurrentPdfPage(target);
    scrollToPdfPage(target, fraction);
    queuePdfPosition();
  } else {
    renderPdfPage(target, fraction);
  }
}

function updateContinuousPage() {
  scrollFrame = 0;
  if (!pdfDocument || pdfMode.value !== "continuous" || !continuousObserver) return;
  const position = currentPdfPosition();
  if (position && position.page !== pdfPage) setCurrentPdfPage(position.page);
}

class BundledPdfResources {
  async fetch({ kind, filename }) {
    const data = PDF_RESOURCES[kind]?.[filename];
    if (!data) throw new Error(`PDF 资源无法读取：${filename}`);
    return base64ToBytes(data);
  }
}

function pdfFingerprint(document) {
  return document.fingerprints[0];
}

async function loadPdfPosition(document) {
  const fingerprint = pdfFingerprint(document);
  await progressWrites;
  if (window.parent === window) {
    const stored = JSON.parse(localStorage.getItem(`reader-page-${fingerprint}`) || "1");
    return typeof stored === "number" ? { page: stored } : stored;
  }
  const result = await app.callServerTool({ name: "reader_get_progress", arguments: { fingerprint } });
  if (result.isError) throw new Error("无法读取阅读位置");
  return result.structuredContent || { page: 1 };
}

function savePdfPosition(document, position) {
  if (!document || !position) return progressWrites;
  const fingerprint = pdfFingerprint(document);
  const key = `${fingerprint}:${position.page}:${position.fraction}`;
  if (key === lastSavedPdfPosition) return progressWrites;
  lastSavedPdfPosition = key;
  progressWrites = progressWrites.catch(() => {}).then(async () => {
    if (window.parent === window) {
      localStorage.setItem(`reader-page-${fingerprint}`, JSON.stringify(position));
      return;
    }
    const result = await app.callServerTool({ name: "reader_save_progress", arguments: { fingerprint, ...position } });
    if (result.isError) throw new Error("无法保存阅读位置");
  }).catch(() => {
    if (lastSavedPdfPosition === key) lastSavedPdfPosition = "";
    if (document === pdfDocument) status.textContent = "PDF 已打开 · 阅读位置保存失败";
  });
  return progressWrites;
}

function flushPdfPosition() {
  if (pdfPositionTimer === undefined) return progressWrites;
  clearTimeout(pdfPositionTimer);
  pdfPositionTimer = undefined;
  return savePdfPosition(pdfDocument, currentPdfPosition());
}

function queuePdfPosition() {
  if (!pdfDocument || readingArea.hidden) return;
  clearTimeout(pdfPositionTimer);
  pdfPositionTimer = setTimeout(flushPdfPosition, 350);
}

function closePdf() {
  clearTimeout(pdfPositionTimer);
  pdfPositionTimer = undefined;
  lastSavedPdfPosition = "";
  stopContinuous();
  pdfRenderSequence += 1;
  pdfRenderTask?.cancel();
  pdfRenderTask = null;
  pdfActiveTask?.destroy().catch(() => {});
  pdfActiveTask = null;
  pdfDocument = null;
  pdfOptions.hidden = true;
  pdfContent.hidden = true;
  content.hidden = false;
  document.querySelector("#text-options").hidden = false;
  readingArticle.classList.remove("pdf-book");
  pdfContent.replaceChildren();
}

async function renderPdfPage(page, fraction = 0) {
  const document = pdfDocument;
  if (!document) return;
  const renderId = ++pdfRenderSequence;
  pdfRenderTask?.cancel();
  pdfPage = Math.max(1, Math.min(document.numPages, page));
  pageInput.value = pdfPage;
  documentQuery("#pdf-prev").disabled = pdfPage <= 1;
  documentQuery("#pdf-next").disabled = pdfPage >= document.numPages;
  status.textContent = "PDF 页面加载中…";
  try {
    const pdfPageObject = await document.getPage(pdfPage);
    if (renderId !== pdfRenderSequence) return;
    const naturalViewport = pdfPageObject.getViewport({ scale: 1 });
    const scale = pdfDisplayWidth() / naturalViewport.width;
    const viewport = pdfPageObject.getViewport({ scale });
    const canvas = window.document.createElement("canvas");
    canvas.id = "pdf-canvas";
    canvas.dataset.page = pdfPage;
    canvas.setAttribute("aria-label", `PDF 第 ${pdfPage} 页`);
    const outputScale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16777216 / (viewport.width * viewport.height)));
    canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
    canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const task = pdfPageObject.render({ canvas, viewport, transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null });
    pdfRenderTask = task;
    await task.promise;
    if (renderId !== pdfRenderSequence) return;
    pdfRenderTask = null;
    const sheet = window.document.createElement("div");
    sheet.className = "single-sheet";
    sheet.append(canvas);
    pdfContent.replaceChildren(sheet);
    navigation.attachText(sheet, pdfPageObject, viewport);
    if (fraction) scrollToPdfPage(pdfPage, fraction);
    else readingArea.scrollTop = 0;
    updatePdfStatus();
    updateProgress();
    queuePdfPosition();
    queueLibraryPosition();
  } catch (error) {
    if (renderId === pdfRenderSequence && error.name !== "RenderingCancelledException") {
      status.textContent = `PDF 显示失败 · ${error.message}`;
    }
  }
}

function documentQuery(selector) {
  return window.document.querySelector(selector);
}

const PDF_RANGE_SIZE = 1024 * 1024;
function pdfRangeSource(length, initialData, readRange) {
  const range = new PDFDataRangeTransport(length, initialData);
  let cancelled = false;
  range.abort = () => { cancelled = true; };
  range.requestDataRange = (begin, end) => {
    readRange(begin, end).then((bytes) => {
      if (cancelled) return;
      if (bytes.length !== end - begin) throw new Error("PDF 数据不完整");
      range.onDataRange(begin, bytes);
    }).catch((error) => {
      if (!cancelled) range.onFailure?.(error);
    });
  };
  return range;
}
function pdfLoadingOptions(range) {
  return { range, rangeChunkSize: PDF_RANGE_SIZE, disableAutoFetch: true, disableStream: true,
    BinaryDataFactory: BundledPdfResources, useWorkerFetch: false, useSystemFonts: true, useWasm: false, isEvalSupported: false };
}
async function openPdf(file, range, requestId) {
  const loadingTask = getDocument({
    ...pdfLoadingOptions(range),
  });
  range.onFailure = (error) => { status.textContent = `PDF 读取失败 · ${error.message}`; loadingTask.destroy().catch(() => {}); };
  pdfLoadingTask = loadingTask;
  let loaded;
  try {
    loaded = await loadingTask.promise;
    if (requestId !== loadSequence) { await loadingTask.destroy(); return; }
    let saved = { page: activeBook?.page || 1 };
    let progressAvailable = true;
    try {
      saved = await loadPdfPosition(loaded);
    } catch {
      progressAvailable = false;
    }
    if (requestId !== loadSequence) { await loadingTask.destroy(); return; }
    closePdf();
    pdfDocument = loaded;
    pdfActiveTask = loadingTask;
    pdfProgressAvailable = progressAvailable;
    pdfLoadingTask = null;
    currentBook = file.name;
    documentQuery("#current-book").textContent = file.name;
    title.textContent = file.name;
    content.hidden = true;
    pdfContent.hidden = false;
    pdfOptions.hidden = false;
    documentQuery("#text-options").hidden = true;
    readingArticle.classList.add("pdf-book");
    documentQuery("#pdf-total").textContent = `/ ${loaded.numPages} 页`;
    pageInput.max = loaded.numPages;
    const initialPage = Number.isInteger(saved?.page) ? Math.max(1, Math.min(loaded.numPages, saved.page)) : 1;
    const fraction = saved?.page === initialPage && saved.fraction >= 0 && saved.fraction <= 1 ? saved.fraction : 0;
    if (pdfMode.value === "continuous") await showContinuousPdf(initialPage, fraction);
    else await renderPdfPage(initialPage, fraction);
    if (requestId === loadSequence) readingArea.focus({ preventScroll: true });
  } catch (error) {
    await loadingTask.destroy().catch(() => {});
    if (pdfActiveTask === loadingTask) { pdfActiveTask = null; pdfDocument = null; }
    if (pdfLoadingTask === loadingTask) pdfLoadingTask = null;
    throw error;
  }
}

function applyHostContext(context) {
  if (context?.locale) setLocale(context.locale);
  if (context?.theme) hostTheme = context.theme;
  applyDocumentTheme(hostTheme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  for (const side of ["top", "right", "bottom", "left"]) {
    root.style.setProperty(`--safe-${side}`, `${context?.safeAreaInsets?.[side] ?? 0}px`);
  }
  applyReadingTheme();
}

function applyReadingTheme() {
  root.dataset.readingTheme = theme.value;
  if (theme.value === "auto") applyDocumentTheme(hostTheme);
}

function updateProgress() {
  if (pdfDocument) {
    document.querySelector("#progress").textContent = `${Math.round(pdfPage / pdfDocument.numPages * 100)}%`;
    return;
  }
  const maximum = readingArea.scrollHeight - readingArea.clientHeight;
  const percentage = maximum > 0 ? Math.round(readingArea.scrollTop / maximum * 100) : 100;
  document.querySelector("#progress").textContent = `${percentage}%`;
}

function displayBook(name, text, format) {
  closePdf();
  title.textContent = name;
  currentBook = name;
  document.querySelector("#current-book").textContent = name;
  if (format === "epub") {
    content.replaceChildren(epub.fragment);
  } else if (format === "md" || format === "markdown") {
    content.innerHTML = DOMPurify.sanitize(marked.parse(text), {
      FORBID_TAGS: ["iframe", "style", "script", "form", "input", "button"],
      FORBID_ATTR: ["style", "id", "name"],
    });
  } else {
    const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n\s*\n/);
    const fragment = document.createDocumentFragment();
    for (const paragraph of paragraphs) {
      const element = document.createElement("p");
      element.style.whiteSpace = "pre-wrap";
      const chapters = /^\s*(?:第[零〇一二三四五六七八九十百千万两\d]{1,12}[章节回卷篇部集]|(?:chapter|part|book)\s+[\divxlcdm]+\b|序章|楔子|尾声|后记|引言|前言|番外)[^\n]{0,76}$/gim;
      let offset = 0;
      for (const match of paragraph.matchAll(chapters)) {
        const heading = document.createElement("span");
        heading.className = "txt-heading";
        heading.setAttribute("role","heading"); heading.setAttribute("aria-level","2");
        heading.textContent = match[0];
        element.append(paragraph.slice(offset,match.index), heading);
        offset = match.index + match[0].length;
      }
      element.append(paragraph.slice(offset));
      fragment.append(element);
    }
    content.replaceChildren(fragment);
  }
  readingArea.scrollTop = 0;
  status.textContent = `已打开 · ${format.toUpperCase()}`;
  requestAnimationFrame(updateProgress);
}

function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
  }
}

// The host-backed library is the source of truth; IndexedDB is only for standalone preview.
const localUploads = new Map();
let localDatabase;
async function previewStore(mode, key, value) {
  if (!localDatabase) localDatabase = await new Promise((resolve, reject) => {
    const request = indexedDB.open("margio-preview-v1", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("items");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const tx = localDatabase.transaction("items", mode === "get" ? "readonly" : "readwrite");
    const store = tx.objectStore("items");
    const request = mode === "get" ? store.get(key) : mode === "put" ? store.put(value, key) : store.delete(key);
    let result; request.onsuccess = () => { result = request.result; };
    tx.oncomplete = () => resolve(result); tx.onerror = () => reject(tx.error);
  });
}
async function previewRpc(name, args) {
  const index = await previewStore("get", "index") || { books: [], preferences: {} };
  if (name === "reader_library_list") return index;
  if (name === "reader_cover") return {image:await previewStore("get","cover-"+args.id)};
  if (name === "reader_set_cover") { await previewStore("put","cover-"+args.id,args.image); return {}; }
  if (name === "reader_marks" || name === "reader_edit_mark") {
    const key = "marks-"+args.id;
    let marks = await previewStore("get",key) || [];
    if (name === "reader_edit_mark") {
      marks = marks.filter(mark => mark.key !== args.key);
      if (args.mark) marks.push(args.mark);
      await previewStore("put",key,marks);
    }
    return {marks};
  }
  if (name === "reader_import_begin") { const id = crypto.randomUUID(); localUploads.set(id, { ...args, parts: [] }); return { id, chunkSize: PDF_RANGE_SIZE }; }
  if (name === "reader_import_chunk") { localUploads.get(args.id).parts.push(base64ToBytes(args.data)); return {}; }
  if (name === "reader_import_cancel") { localUploads.delete(args.id); return {}; }
  if (name === "reader_import_finish") {
    const upload = localUploads.get(args.id); const blob = new Blob(upload.parts); const bytes = await blob.arrayBuffer();
    const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((v) => v.toString(16).padStart(2,"0")).join("");
    localUploads.delete(args.id);
    const existing = index.books.find((book) => book.id === id);
    if (existing) return { duplicate: true, book: existing };
    const book = { id, name: upload.name, format: upload.format, size: upload.size, addedAt: Date.now(), lastReadAt: 0, progress: 0, position: null };
    await previewStore("put", id, bytes); index.books.push(book); await previewStore("put", "index", index); return { duplicate: false, book };
  }
  if (name === "reader_book_chunk") { const buffer = await previewStore("get", args.id); if (!buffer) throw new Error("书籍副本不存在"); const bytes = new Uint8Array(buffer, args.offset, Math.min(PDF_RANGE_SIZE, buffer.byteLength - args.offset)); return { data: bytesToBase64(bytes), size: buffer.byteLength }; }
  if (name === "reader_library_update") { const book = index.books.find((item) => item.id === args.id); if (!book) throw new Error("书籍已移除"); Object.assign(book, args, { lastReadAt: Date.now() }); await previewStore("put", "index", index); return { saved: true }; }
  if (name === "reader_library_remove") { index.books = index.books.filter((book) => book.id !== args.id); await previewStore("put", "index", index); await previewStore("delete", args.id); await previewStore("delete","cover-"+args.id); return { removed: true }; }
  if (name === "reader_set_current") { index.activeBookId = args.id; await previewStore("put", "index", index); return { saved: true }; }
  if (name === "reader_save_preferences") { index.preferences = args; await previewStore("put", "index", index); return { saved: true }; }
  throw new Error("不支持的操作");
}
// The standalone preview, like the MCP server, must serialize index updates.
let previewQueue = Promise.resolve();
async function rpc(name, args) {
  if (window.parent === window) {
    const request = previewQueue.then(() => previewRpc(name, args));
    previewQueue = request.then(() => {}, () => {});
    return request;
  }
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) throw new Error(result.content?.map((item) => item.text).filter(Boolean).join(" ") || "操作失败");
  return result.structuredContent || {};
}
function bytesToBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let value = "";
  for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(value);
}
function base64ToBytes(value) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
function currentTextPosition() {
  if (pdfDocument || !activeBook) return null;
  const children = content.children;
  if (!children.length) return { block: 0, fraction: 0 };
  const top = readingArea.getBoundingClientRect().top;
  // Find the first visible block without measuring every preceding paragraph.
  let index = 0;
  let high = children.length - 1;
  while (index < high) {
    const middle = Math.floor((index + high) / 2);
    if (children[middle].getBoundingClientRect().bottom <= top) index = middle + 1;
    else high = middle;
  }
  const rect = children[index].getBoundingClientRect();
  return { block: index, fraction: Math.max(0, Math.min(1, (top - rect.top) / Math.max(1, rect.height))) };
}
function restoreTextPosition(position) {
  if (!position || pdfDocument) return;
  const element = content.children[position.block];
  if (!element) return;
  const requestId = loadSequence;
  restoringPosition = true;
  const rect = element.getBoundingClientRect();
  readingArea.scrollTop += rect.top - readingArea.getBoundingClientRect().top + rect.height * position.fraction;
  requestAnimationFrame(() => {
    if (requestId !== loadSequence) return;
    restoringPosition = false;
    updateProgress();
    queueLibraryPosition();
  });
}
function capturePosition() {
  if (!activeBook || !bookReady) return null;
  const max = readingArea.scrollHeight - readingArea.clientHeight;
  return { id: activeBook.id, progress: pdfDocument ? pdfPage / pdfDocument.numPages : max > 0 ? Math.max(0, Math.min(1, readingArea.scrollTop / max)) : 1,
    position: currentTextPosition(), ...(pdfDocument ? { page: pdfPage } : {}) };
}
function savePosition(position) {
  if (!position) return libraryWrites;
  const local = libraryBooks.find((item) => item.id === position.id);
  if (local) Object.assign(local, position, { lastReadAt: Date.now() });
  libraryWrites = libraryWrites.catch(() => {}).then(() => rpc("reader_library_update", position)).catch((error) => { status.textContent = `阅读进度保存失败 · ${error.message}`; });
  return libraryWrites;
}
function flushLibraryPosition() {
  if (saveTimer === undefined) return libraryWrites;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  return savePosition(capturePosition());
}
function queueLibraryPosition() {
  if (restoringPosition || !bookReady) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushLibraryPosition, 500);
}
let preferenceWrites = Promise.resolve();
function flushPreferences() {
  if (preferenceTimer === undefined) return preferenceWrites;
  clearTimeout(preferenceTimer);
  preferenceTimer = undefined;
  const prefs = {
    theme: theme.value, width: Number(document.querySelector("#reading-width").value),
    fontSize: Number(document.querySelector("#font-size").value), mode: pdfMode.value,
    colors: document.querySelector("#pdf-colors").value,
  };
  preferenceWrites = preferenceWrites.then(() => rpc("reader_save_preferences", prefs))
    .catch((error) => { status.textContent = `设置保存失败 · ${error.message}`; });
  return preferenceWrites;
}
function queuePreferences() {
  clearTimeout(preferenceTimer);
  preferenceTimer = setTimeout(flushPreferences, 350);
}
function flushPendingWrites() {
  return Promise.all([flushPdfPosition(), flushLibraryPosition(), flushPreferences()]);
}
function applyPreferences(preferences = {}) {
  if (["auto", "dark", "light", "paper"].includes(preferences.theme)) theme.value = preferences.theme;
  if (["page", "continuous"].includes(preferences.mode)) pdfMode.value = preferences.mode;
  if (["original", "night"].includes(preferences.colors)) document.querySelector("#pdf-colors").value = preferences.colors;
  const width = Math.max(50, Math.min(100, Number(preferences.width) || 100));
  const size = Math.max(14, Math.min(28, Number(preferences.fontSize) || 18));
  document.querySelector("#reading-width").value = width; document.querySelector("#reading-width-value").textContent = `${width}%`;
  root.style.setProperty("--reading-width", `${width}%`); document.querySelector("#font-size").value = size;
  document.querySelector("#font-size-value").textContent = size; root.style.setProperty("--reader-font-size", `${size}px`);
  pdfContent.dataset.colors = document.querySelector("#pdf-colors").value; applyReadingTheme();
}
function renderShelf() {
  const hasBooks = libraryBooks.length > 0;
  document.querySelector("#library-empty").hidden = hasBooks; document.querySelector("#library-filled").hidden = !hasBooks;
  document.querySelector("#open-file").hidden = !hasBooks;
  document.querySelector("#book-count").textContent = String(libraryBooks.length);
  const query = document.querySelector("#library-search").value.trim().toLocaleLowerCase();
  shelf.update(query);
  const books = libraryBooks.filter((book) => book.name.toLocaleLowerCase().includes(query));
  if (document.querySelector("#library-sort").value === "title") books.sort((a,b) => a.name.localeCompare(b.name, "zh-CN"));
  else books.sort((a,b) => (b.lastReadAt || 0) - (a.lastReadAt || 0) || (b.addedAt || 0) - (a.addedAt || 0));
  document.querySelector("#no-results").hidden = books.length > 0;
  shelf.clearVisible();
  const grid = document.querySelector("#book-list"); grid.replaceChildren();
  const colors = ["#4b5968", "#62635f", "#6b5e59", "#515862", "#62675f"];
  for (const book of books) {
    const card = document.createElement("article"); card.className = "book";
    const cover = document.createElement("button"); cover.className = "book-cover"; cover.type = "button"; cover.style.background = colors[parseInt(book.id.slice(0,2),16) % colors.length]; cover.setAttribute("aria-label", `阅读 ${book.name}`); cover.textContent = book.name.replace(/\.[^.]+$/, "");
    const name = document.createElement("button"); name.className = "book-title"; name.type = "button"; name.textContent = book.name.replace(/\.[^.]+$/, ""); name.title = book.name;
    const meta = document.createElement("div"); meta.className = "book-meta"; meta.textContent = book.format.toUpperCase();
    const progress = document.createElement("div"); progress.className = "book-progress";
    const track = document.createElement("div"); track.className = "progress-track"; const fill = document.createElement("div"); fill.className = "progress-fill"; fill.style.width = `${Math.round((book.progress || 0) * 100)}%`; track.append(fill);
    const percent = document.createElement("span"); percent.textContent = book.lastReadAt ? `${Math.round((book.progress || 0) * 100)}%` : "未开始"; progress.append(track, percent);
    const remove = document.createElement("button"); remove.className = "remove-book"; remove.type = "button"; remove.textContent = "×"; remove.setAttribute("aria-label", `移除 ${book.name}`);
    cover.addEventListener("click", () => openLibraryBook(book)); name.addEventListener("click", () => openLibraryBook(book)); remove.addEventListener("click", () => { pendingRemoval = book; document.querySelector("#remove-description").textContent = `“${book.name}”将从书架中移除。`; document.querySelector("#remove-dialog").showModal(); });
    card.append(cover,name,meta,progress,remove); grid.append(card);
    shelf.show(book, cover);
  }
}
let pendingRemoval;
async function showLibrary() {
  status.removeAttribute("title");
  loadSequence += 1;
  restoringPosition = false;
  queueLibraryPosition();
  const pending = flushPendingWrites();
  bookReady = false;
  navigation.reset();
  epub?.dispose(); epub = null;
  document.querySelector("#reading-tools").hidden = true;
  document.querySelector("#reader-toast").hidden = true;
  pdfLoadingTask?.destroy(); pdfLoadingTask = null; closePdf(); activeBook = null; currentBook = "";
  content.replaceChildren();
  await pending;
  document.querySelector("#library").hidden = false; readingArea.hidden = true; document.querySelector("#progress").hidden = true;
  document.querySelector("#back-library").hidden = true; toolbarToggle.hidden = true; toolbarSettings.hidden = true;
  await rpc("reader_set_current", { id: null });
  const data = await rpc("reader_library_list", {}); libraryBooks = data.books; renderShelf(); status.textContent = "";
}
async function readBookBytes(book, requestId, begin, end) {
  const output = new Uint8Array(end - begin);
  let offset = begin;
  while (offset < end) {
    if (requestId !== loadSequence) throw new DOMException("Cancelled", "AbortError");
    const result = await rpc("reader_book_chunk", { id: book.id, offset });
    const bytes = base64ToBytes(result.data).subarray(0, end - offset);
    if (!bytes.length) throw new Error("书籍副本不完整");
    output.set(bytes, offset - begin);
    offset += bytes.length;
  }
  return output;
}

// Backfill a visible legacy PDF one at a time. Opening a book cancels the background read.
async function generateCover(book) {
  if (activeBook || importController || book.format !== "pdf") return;
  const request = loadSequence;
  const read = (begin,end) => readBookBytes(book,request,begin,end);
  const first = await read(0,Math.min(book.size,PDF_RANGE_SIZE));
  if (request !== loadSequence) return;
  const range = pdfRangeSource(book.size,first,read);
  const task = getDocument(pdfLoadingOptions(range));
  range.onFailure = () => task.destroy().catch(() => {});
  try {
    const pdf = await task.promise;
    if (request === loadSequence) return await pdfCover(pdf);
  } finally { await task.destroy().catch(() => {}); }
}

async function openLibraryBook(book) {
  status.removeAttribute("title");
  if (activeBook || importController) return;
  shelf.clearVisible();
  shelf.reading();
  const requestId = ++loadSequence; status.textContent = `正在打开 ${book.name}…`;
  try {
    const readBookRange = (begin, end) => readBookBytes(book, requestId, begin, end);
    const isPdf = book.format === "pdf";
    const first = await readBookRange(0, isPdf ? Math.min(book.size, PDF_RANGE_SIZE) : book.size);
    if (requestId !== loadSequence) return;
    activeBook = book; setZoom(null);
    document.querySelector("#library").hidden = true; readingArea.hidden = false; document.querySelector("#progress").hidden = false;
    document.querySelector("#back-library").hidden = false; document.querySelector("#open-file").hidden = true; toolbarToggle.hidden = false; setToolbarExpanded(true);
    document.querySelector("#pdf-color-group").hidden = book.format !== "pdf";
    if (isPdf) {
      await openPdf({ name: book.name }, pdfRangeSource(book.size, first, readBookRange), requestId);
    } else {
      if (book.format === "epub") {
        epub = parseEpub(first);
        if (!shelf.has(book.id)) epubCover(epub.cover).then(img => shelf.store(book.id,img)).catch(() => {});
      }
      displayBook(book.name, epub ? "" : decodeText(first.buffer), book.format);
      if (epub && book.progress > 0) {
        await Promise.all([...content.querySelectorAll("img")].map(img => img.decode().catch(() => {})));
        if (requestId !== loadSequence) return;
      }
      // Block zero starts below the book title. Keep the title visible at 0%.
      if (book.progress > 0) restoreTextPosition(book.position);
    }
    if (requestId !== loadSequence) return;
    bookReady = true;
    if (isPdf && !shelf.has(book.id)) pdfCover(pdfDocument).then(img => shelf.store(book.id,img)).catch(() => {});
    document.querySelector("#reading-tools").hidden = false;
    navigation.load();
    readingArea.focus({ preventScroll:true });
    queueLibraryPosition();
    await rpc("reader_set_current", { id: book.id });
  } catch (error) {
    if (requestId === loadSequence) { await showLibrary().catch(() => {}); status.textContent = `打开失败 · ${error.message}`; }
  }
}
async function initializeLibrary() {
  try { const data = await rpc("reader_library_list", {}); libraryBooks = data.books; applyPreferences(data.preferences); renderShelf(); status.textContent = ""; const lastBook = libraryBooks.find((book) => book.id === data.activeBookId); if (lastBook) await openLibraryBook(lastBook); }
  catch (error) { status.textContent = `书架读取失败 · ${error.message}`; }
}
document.querySelector("#empty-add").addEventListener("click", () => fileInput.click());
document.querySelector("#back-library").addEventListener("click", () => showLibrary().catch((error) => { status.textContent = `书架读取失败 · ${error.message}`; }));
document.querySelector("#library-search").addEventListener("input", renderShelf);
document.querySelector("#library-sort").addEventListener("change", renderShelf);
document.querySelector("#confirm-remove").addEventListener("click", () => {
  const book = pendingRemoval; pendingRemoval = null; if (!book) return;
  rpc("reader_library_remove", { id: book.id }).then(() => { libraryBooks = libraryBooks.filter((item) => item.id !== book.id); renderShelf(); status.textContent = "已从书架移除"; }).catch((error) => { status.textContent = `移除失败 · ${error.message}`; });
});

theme.addEventListener("change", () => { applyReadingTheme(); queuePreferences(); });
toolbarToggle.addEventListener("click", () => setToolbarExpanded(toolbarSettings.hidden));
document.querySelector("#hide-settings").addEventListener("click", () => setToolbarExpanded(false));
document.querySelector("#font-size").addEventListener("input", (event) => {
  const position = currentTextPosition();
  const size = event.target.value;
  root.style.setProperty("--reader-font-size", `${size}px`);
  document.querySelector("#font-size-value").textContent = size;
  restoreTextPosition(position);
  queuePreferences();
});
document.querySelector("#open-file").addEventListener("click", () => fileInput.click());
const importPanel = document.querySelector("#import-panel");
const importMessage = document.querySelector("#import-message");
const importFile = document.querySelector("#import-file");
const importProgress = document.querySelector("#import-progress");
const importResults = document.querySelector("#import-results");
const cancelImport = document.querySelector("#cancel-import");
const retryImport = document.querySelector("#retry-import");
const dismissImport = document.querySelector("#dismiss-import");
let importController = null;
let retryFiles = [];

cancelImport.addEventListener("click", () => {
  importController?.abort();
  cancelImport.disabled = true;
  importMessage.textContent = "正在取消导入…";
});
retryImport.addEventListener("click", () => importBooks(retryFiles));
dismissImport.addEventListener("click", () => {
  retryFiles = [];
  importPanel.hidden = true;
});
fileInput.addEventListener("change", () => {
  const files = [...fileInput.files];
  fileInput.value = "";
  if (files.length) importBooks(files);
});

async function validateImport(file, format, signal) {
  if (format === "epub") {
    if (file.size > 128*1024**2) throw Error("EPUB 超过 128 MB");
    let parsed;
    try { parsed = parseEpub(new Uint8Array(await file.arrayBuffer())); }
    catch (error) { throw Error("EPUB 无法读取（" + error.message + "）"); }
    try { return await epubCover(parsed.cover).catch(() => null); }
    finally { parsed.dispose(); }
  }
  if (format !== "pdf") {
    decodeText(await file.arrayBuffer());
    return;
  }
  const first = new Uint8Array(await file.slice(0, PDF_RANGE_SIZE).arrayBuffer());
  signal.throwIfAborted();
  const range = pdfRangeSource(file.size, first, async (begin, end) => {
    signal.throwIfAborted();
    return new Uint8Array(await file.slice(begin, end).arrayBuffer());
  });
  const task = getDocument(pdfLoadingOptions(range));
  let teardown;
  const stop = () => { teardown ??= task.destroy().catch(() => {}); return teardown; };
  range.onFailure = stop;
  signal.addEventListener("abort", stop, { once: true });
  try {
    const pdf = await task.promise;
    return await pdfCover(pdf).catch(() => null);
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(error.name === "PasswordException" ? "PDF 已加密" : `PDF 无法读取（${error.message}）`);
  } finally {
    signal.removeEventListener("abort", stop);
    await stop();
  }
}

async function importBooks(files) {
  if (importController) return;
  importController = new AbortController();
  const { signal } = importController;
  const addButtons = [document.querySelector("#open-file"), document.querySelector("#empty-add")];
  const shelfGrid = document.querySelector("#library-filled");
  const outcomes = [];
  const unfinished = [];
  let added = 0;
  let duplicates = 0;
  let failed = 0;
  addButtons.forEach((button) => { button.disabled = true; });
  shelfGrid.inert = true;
  importPanel.hidden = false;
  importFile.hidden = false;
  importResults.hidden = true;
  importResults.replaceChildren();
  retryImport.hidden = true;
  dismissImport.hidden = true;
  cancelImport.hidden = false;
  cancelImport.disabled = false;
  try {
    for (const [index, file] of files.entries()) {
      if (signal.aborted) { unfinished.push(...files.slice(index)); break; }
      let uploadId;
      const format = file.name.includes(".") ? file.name.split(".").pop().toLowerCase() : "";
      try {
        if (!["pdf", "epub", "txt", "md", "markdown"].includes(format)) throw new Error("格式不支持");
        if (!file.size) throw new Error("文件为空");
        importFile.textContent = file.name;
        importMessage.textContent = `正在检查文件（${index + 1}/${files.length}）`;
        importProgress.hidden = true;
        const cover = await validateImport(file, format, signal);
        signal.throwIfAborted();
        const started = await rpc("reader_import_begin", { name: file.name, format, size: file.size });
        uploadId = started.id;
        signal.throwIfAborted();
        importProgress.hidden = false;
        importProgress.value = 0;
        importMessage.textContent = `正在导入（${index + 1}/${files.length}） 0%`;
        for (let offset = 0; offset < file.size; offset += started.chunkSize) {
          const chunk = new Uint8Array(await file.slice(offset, offset + started.chunkSize).arrayBuffer());
          signal.throwIfAborted();
          await rpc("reader_import_chunk", { id: uploadId, offset, data: bytesToBase64(chunk) });
          signal.throwIfAborted();
          const percent = Math.floor(Math.min(offset + chunk.length, file.size) / file.size * 100);
          if (percent !== importProgress.value) {
            importProgress.value = percent;
            importMessage.textContent = `正在导入（${index + 1}/${files.length}） ${percent}%`;
          }
        }
        cancelImport.disabled = true;
        importMessage.textContent = "正在保存到书架…";
        const result = await rpc("reader_import_finish", { id: uploadId });
        uploadId = null;
        if (cover) await shelf.store(result.book.id,cover);
        if (result.duplicate) duplicates += 1;
        else added += 1;
      } catch (error) {
        if (uploadId) await rpc("reader_import_cancel", { id: uploadId }).catch(() => {});
        unfinished.push(file);
        if (!signal.aborted) {
          failed += 1;
          outcomes.push(`${file.name}：${error.message || "导入失败"}`);
        }
      } finally {
        cancelImport.disabled = signal.aborted;
      }
    }
    try {
      const data = await rpc("reader_library_list", {});
      libraryBooks = data.books;
      if (added) document.querySelector("#library-search").value = "";
      renderShelf();
    } catch (error) {
      outcomes.push(`书架刷新失败：${error.message}`);
    }
  } finally {
    importController = null;
    retryFiles = unfinished;
    shelfGrid.inert = false;
    addButtons.forEach((button) => { button.disabled = false; });
    cancelImport.hidden = true;
    importFile.hidden = true;
    importProgress.hidden = true;
    retryImport.hidden = !retryFiles.length;
    dismissImport.hidden = false;
    importMessage.textContent = [
      signal.aborted ? "已取消导入" : "导入完成",
      added ? `已添加 ${added} 本` : "",
      duplicates ? `${duplicates} 本已在书架` : "",
      failed ? `${failed} 本导入失败` : "",
    ].filter(Boolean).join(" · ");
    for (const outcome of outcomes) {
      const item = document.createElement("li");
      item.textContent = outcome;
      importResults.append(item);
    }
    importResults.hidden = !outcomes.length;
  }
}
let lastTextPageWheel = 0;
readingArea.addEventListener("wheel", (event) => {
  startReading();
  if (!pdfDocument && activeBook && pdfMode.value === "page" && Math.abs(event.deltaY) > 2) {
    event.preventDefault();
    if (Date.now() - lastTextPageWheel > 400) {
      lastTextPageWheel = Date.now();
      readingArea.scrollBy({ top: Math.sign(event.deltaY) * readingArea.clientHeight * .9, behavior: "smooth" });
    }
  }
}, { passive: false });
readingArea.addEventListener("touchmove", startReading, { passive: true });
readingArea.addEventListener("scroll", () => {
  updateProgress();
  if (pdfDocument) queuePdfPosition();
  if (!restoringPosition && !pdfDocument) queueLibraryPosition();
  if (!scrollFrame) scrollFrame = requestAnimationFrame(updateContinuousPage);
}, { passive: true });
document.addEventListener("keydown", (event) => {
  if (!activeBook || document.querySelector("dialog[open]") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
  if (event.target instanceof Element && event.target.closest("input, select, textarea, button, [contenteditable='true']")) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  startReading();
  if (pdfDocument) navigatePdfPage(pdfPage + (event.key === "ArrowRight" ? 1 : -1));
  else readingArea.scrollBy({ top: (event.key === "ArrowRight" ? 1 : -1) * readingArea.clientHeight * .9, behavior: "smooth" });
});
documentQuery("#pdf-prev").addEventListener("click", () => { startReading(); navigatePdfPage(pdfPage - 1); readingArea.focus({ preventScroll: true }); });
documentQuery("#pdf-next").addEventListener("click", () => { startReading(); navigatePdfPage(pdfPage + 1); readingArea.focus({ preventScroll: true }); });
pageInput.addEventListener("change", () => {
  const page = Number(pageInput.value);
  navigatePdfPage(Number.isInteger(page) ? page : pdfPage);
});
pdfMode.addEventListener("change", () => {
  queuePreferences();
  rerenderPdf();
});
function rerenderPdf() {
  if (!pdfDocument) return;
  const { page, fraction } = currentPdfPosition() || { page: pdfPage, fraction: 0 };
  if (pdfMode.value === "continuous") showContinuousPdf(page, fraction);
  else {
    stopContinuous();
    renderPdfPage(page, fraction);
  }
}
const zoomInput = document.querySelector("#pdf-zoom");
const fitButton = document.querySelector("#pdf-zoom-reset");
function setZoom(value) {
  const previousWidth = pdfDisplayWidth();
  if (value === null) zoomBaseWidth = null;
  else zoomBaseWidth ??= readingArea.clientWidth;
  zoomPercent = value === null ? 100 : Math.max(50, Math.min(200, value));
  zoomInput.value = String(zoomPercent);
  fitButton.setAttribute("aria-pressed", String(zoomBaseWidth === null));
  document.querySelector("#pdf-zoom-out").disabled = zoomPercent <= 50;
  document.querySelector("#pdf-zoom-in").disabled = zoomPercent >= 200;
  if (pdfDocument && pdfDisplayWidth() !== previousWidth) rerenderPdf();
}
function commitZoom() {
  const text = zoomInput.value.trim().replace(/[%％]$/, "").trim();
  if (/^\d+$/.test(text) && Number(text) !== zoomPercent) setZoom(Number(text));
  else zoomInput.value = String(zoomPercent);
}
zoomInput.addEventListener("focus", () => zoomInput.select());
zoomInput.addEventListener("blur", commitZoom);
zoomInput.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape" || event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") zoomInput.value = String(zoomPercent);
    readingArea.focus({preventScroll:true});
  }
});
document.querySelector("#pdf-zoom-out").addEventListener("click", () => setZoom(zoomPercent - 5));
document.querySelector("#pdf-zoom-in").addEventListener("click", () => setZoom(zoomPercent + 5));
fitButton.addEventListener("click", () => setZoom(null));
documentQuery("#pdf-colors").addEventListener("change", (event) => { pdfContent.dataset.colors = event.target.value; queuePreferences(); });
document.querySelector("#reading-width").addEventListener("input", (event) => {
  const position = currentTextPosition();
  root.style.setProperty("--reading-width", `${event.target.value}%`);
  document.querySelector("#reading-width-value").textContent = `${event.target.value}%`;
  if (pdfDocument) { clearTimeout(resizeTimer); resizeTimer = setTimeout(rerenderPdf, 150); }
  else restoreTextPosition(position);
  queuePreferences();
});
new ResizeObserver(() => {
  updateProgress();
  if (pdfDocument && zoomBaseWidth === null) {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (pdfMode.value === "continuous") {
        if (continuousWidth !== readingArea.clientWidth) rerenderPdf();
      } else rerenderPdf();
    }, 150);
  }
}).observe(readingArea);

app.addEventListener("hostcontextchanged", applyHostContext);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushPendingWrites();
});
window.addEventListener("pagehide", flushPendingWrites);
app.onteardown = async () => {
  shelf.stop();
  await flushPendingWrites();
  return {};
};
setLocale();
applyHostContext();
if (window.parent === window) initializeLibrary();
else app.connect().then(() => { applyHostContext(app.getHostContext()); return initializeLibrary().then(shelf.poll); }).catch((error) => { status.textContent = `面板连接失败 · ${error.message}`; });
