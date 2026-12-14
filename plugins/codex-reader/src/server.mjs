import { registerRecords } from "./records.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { appendFile, mkdir, open, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

const resourceUri = "ui://codex-reader/panel-v5";
const server = new McpServer({ name: "codex-reader", version: "0.7.1" });
const progressDirectory = process.env.CODEX_READER_DATA_DIR || join(homedir(), ".codex", "reader-progress");
const fingerprint = z.string().regex(/^[a-f0-9]{32,64}$/i);
const pageNumber = z.number().int().min(1).max(1000000);
const pageFraction = z.number().min(0).max(1);
const progressFile = (id) => join(progressDirectory, `${id.toLowerCase()}.json`);

server.registerResource(
  "reader-panel",
  resourceUri,
  { title: "Margio", mimeType: "text/html;profile=mcp-app" },
  async () => ({
    contents: [{
      uri: resourceUri,
      mimeType: "text/html;profile=mcp-app",
      text: READER_HTML,
      _meta: {
        "openai/ui": {
          preferredDisplayMode: "fullscreen",
          availableDisplayModes: ["fullscreen"],
        },
        ui: {
          prefersBorder: false,
          csp: { connectDomains: [], resourceDomains: [] },
        },
      },
    }],
  }),
);

server.registerTool(
  "reader_open",
  {
    title: "Margio",
    description: "在当前对话旁打开 Margio，阅读本机 PDF、EPUB、TXT 或 Markdown。",
    inputSchema: {},
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: {
      ui: { resourceUri },
      "openai/ui": { entrypoints: [{ type: "thread" }] },
    },
  },
  async () => ({
    content: [{ type: "text", text: "Margio 阅读面板已准备就绪。" }],
    structuredContent: { ready: true, version: "0.7.1", formats: ["pdf", "epub", "txt", "md", "markdown"] },
  }),
);

server.registerTool("reader_get_progress", {
  title: "读取 PDF 阅读位置",
  inputSchema: { fingerprint },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _meta: { ui: { visibility: ["app"] } },
}, async ({ fingerprint: id }) => {
  try {
    const saved = JSON.parse(await readFile(progressFile(id), "utf8"));
    const page = pageNumber.parse(saved.page);
    const fraction = pageFraction.safeParse(saved.fraction);
    return response(fraction.success ? { page, fraction: fraction.data } : { page });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return response({ page: 1 });
});

server.registerTool("reader_save_progress", {
  title: "保存 PDF 阅读位置",
  inputSchema: { fingerprint, page: pageNumber, fraction: pageFraction.optional() },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _meta: { ui: { visibility: ["app"] } },
}, async ({ fingerprint: id, page, fraction }) => {
  await mkdir(progressDirectory, { recursive: true });
  const target = progressFile(id);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ page, fraction }), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") throw error; });
  }
  return response(fraction === undefined ? { page } : { page, fraction });
});

// Keep the existing PDF progress directory so users retain their earlier page positions.
const libraryDirectory = join(progressDirectory, "library");
const libraryIndex = join(libraryDirectory, "index.json");
const formatSchema = z.enum(["pdf", "epub", "txt", "md", "markdown"]);
const bookId = z.string().regex(/^[a-f0-9]{64}$/);
const uploadId = z.string().uuid();
const chunkSize = 1024 * 1024;
const uploads = new Map();
let libraryLock = Promise.resolve();
const appOnly = { ui: { visibility: ["app"] } };
function locked(fn) {
  const next = libraryLock.catch(() => {}).then(async () => {
    await mkdir(libraryDirectory, { recursive: true, mode: 0o700 });
    const lockPath = join(libraryDirectory, ".index-lock");
    const deadline = Date.now() + 15000;
    while (true) {
      try { await mkdir(lockPath, { mode: 0o700 }); break; }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        const info = await stat(lockPath).catch((err) => { if (err.code !== "ENOENT") throw err; });
        if (info && Date.now() - info.mtimeMs > 300000) { await rm(lockPath, { recursive: true, force: true }); continue; }
        if (Date.now() > deadline) throw new Error("书架正被其他窗口使用，请稍后重试");
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }
    try { return await fn(); } finally { await rm(lockPath, { recursive: true, force: true }); }
  });
  libraryLock = next.catch(() => {});
  return next;
}
async function loadLibrary() {
  try {
    const data = JSON.parse(await readFile(libraryIndex, "utf8"));
    if (!Array.isArray(data.books)) throw new Error("书架数据格式不正确");
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return { books: [], preferences: {} };
    throw error;
  }
}
async function saveLibrary(data) {
  await mkdir(libraryDirectory, { recursive: true, mode: 0o700 });
  const temp = join(libraryDirectory, `index.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(data), { encoding: "utf8", mode: 0o600 });
    await rename(temp, libraryIndex);
  } finally { await unlink(temp).catch((error) => { if (error.code !== "ENOENT") throw error; }); }
}
const response = (data) => ({ content: [], structuredContent: data });
server.registerTool("reader_library_list", { title: "读取本地书架", inputSchema: {}, annotations: { readOnlyHint: true }, _meta: appOnly }, async () => response(await locked(loadLibrary)));
server.registerTool("reader_import_begin", {
  title: "添加本地书籍", inputSchema: { name: z.string().min(1).max(512), format: formatSchema, size: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }, _meta: appOnly,
}, async ({ name, format, size }) => {
  await mkdir(libraryDirectory, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const path = join(libraryDirectory, `upload-${id}.tmp`);
  await writeFile(path, "", { flag: "wx", mode: 0o600 });
  uploads.set(id, { path, name, format, size, written: 0, digest: createHash("sha256") });
  return response({ id, chunkSize });
});
server.registerTool("reader_import_chunk", {
  title: "读取书籍数据", inputSchema: { id: uploadId, offset: z.number().int().min(0), data: z.string().max(Math.ceil(chunkSize / 3) * 4 + 4) }, _meta: appOnly,
}, async ({ id, offset, data }) => {
  const upload = uploads.get(id);
  if (!upload || upload.written !== offset) throw new Error("导入已中断，请重新添加");
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > chunkSize || upload.written + bytes.length > upload.size) throw new Error("书籍数据不完整");
  await appendFile(upload.path, bytes);
  upload.digest.update(bytes);
  upload.written += bytes.length;
  return response({ written: upload.written });
});
server.registerTool("reader_import_cancel", { title: "取消添加", inputSchema: { id: uploadId }, _meta: appOnly }, async ({ id }) => {
  const upload = uploads.get(id); uploads.delete(id);
  if (upload) await unlink(upload.path).catch((error) => { if (error.code !== "ENOENT") throw error; });
  return response({ cancelled: true });
});
server.registerTool("reader_import_finish", { title: "完成书籍添加", inputSchema: { id: uploadId }, _meta: appOnly }, async ({ id }) => {
  const upload = uploads.get(id);
  if (!upload || upload.written !== upload.size) throw new Error("书籍数据不完整，请重新添加");
  return locked(async () => {
    const data = await loadLibrary();
    const hash = upload.digest.digest("hex");
    const existing = data.books.find((book) => book.id === hash);
    if (existing) { uploads.delete(id); await unlink(upload.path); return response({ duplicate: true, book: existing }); }
    const book = { id: hash, name: upload.name, format: upload.format, size: upload.size, addedAt: Date.now(), lastReadAt: 0, progress: 0, position: null };
    const target = join(libraryDirectory, `${hash}.book`);
    await rename(upload.path, target);
    try { data.books.push(book); await saveLibrary(data); } catch (error) { await unlink(target).catch(() => {}); throw error; }
    uploads.delete(id);
    return response({ duplicate: false, book });
  });
});
server.registerTool("reader_book_chunk", {
  title: "打开书籍", inputSchema: { id: bookId, offset: z.number().int().min(0) }, annotations: { readOnlyHint: true }, _meta: appOnly,
}, async ({ id, offset }) => {
  const book = (await locked(loadLibrary)).books.find((entry) => entry.id === id);
  if (!book) throw new Error("书籍不存在，请返回书架");
  const handle = await open(join(libraryDirectory, `${id}.book`), "r");
  try { const buffer = Buffer.alloc(Math.min(chunkSize, Math.max(0, book.size - offset))); const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset); if (!bytesRead && offset < book.size) throw new Error("书籍副本不完整"); return response({ data: buffer.subarray(0, bytesRead).toString("base64"), size: book.size }); }
  finally { await handle.close(); }
});
server.registerTool("reader_library_update", {
  title: "保存阅读状态", inputSchema: { id: bookId, progress: z.number().min(0).max(1), position: z.object({ block: z.number().int().min(0), fraction: z.number().min(0).max(1) }).nullable(), page: z.number().int().min(1).optional() }, _meta: appOnly,
}, async ({ id, progress, position, page }) => locked(async () => {
  const data = await loadLibrary(); const book = data.books.find((entry) => entry.id === id);
  if (!book) throw new Error("书籍已从书架移除");
  Object.assign(book, { progress, position, lastReadAt: Date.now() }); if (page) book.page = page;
  await saveLibrary(data); return response({ saved: true });
}));
server.registerTool("reader_library_remove", { title: "移除书籍副本", inputSchema: { id: bookId }, _meta: appOnly }, async ({ id }) => locked(async () => {
  const data = await loadLibrary();
  if (!data.books.some((book) => book.id === id)) return response({ removed: false });
  data.books = data.books.filter((book) => book.id !== id); if (data.activeBookId === id) data.activeBookId = null; await saveLibrary(data);
  await unlink(join(libraryDirectory, `${id}.book`)).catch((error) => { if (error.code !== "ENOENT") throw error; });
  await unlink(join(libraryDirectory, id + ".cover.json")).catch(() => {});
  // Keep local annotations by content hash, like historical PDF positions.
  return response({ removed: true });
}));
server.registerTool("reader_set_current", { title: "保存当前书籍", inputSchema: { id: bookId.nullable() }, _meta: appOnly }, async ({ id }) => locked(async () => {
  const data = await loadLibrary();
  if (id && !data.books.some((book) => book.id === id)) throw new Error("书籍已从书架移除");
  data.activeBookId = id; await saveLibrary(data); return response({ saved: true });
}));
server.registerTool("reader_save_preferences", {
  title: "保存阅读设置", inputSchema: { theme: z.enum(["auto", "dark", "light", "paper"]), width: z.number().int().min(50).max(100), fontSize: z.number().int().min(14).max(28), mode: z.enum(["page", "continuous"]), colors: z.enum(["original", "night"]) }, _meta: appOnly,
}, async (preferences) => locked(async () => { const data = await loadLibrary(); data.preferences = preferences; await saveLibrary(data); return response({ saved: true }); }));

registerRecords({ server, bookId, locked, loadLibrary, libraryDirectory, progressDirectory, appOnly, response });
await server.connect(new StdioServerTransport());
