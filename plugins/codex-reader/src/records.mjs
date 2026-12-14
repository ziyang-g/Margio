import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";

const offset = z.number().int().nonnegative();
const annotation = z.object({
  key:z.string().uuid(), type:z.enum(["bookmark","highlight"]),
  label:z.string().max(500), note:z.string().max(4000), quote:z.string().max(12000),
  top:z.boolean().optional(), page:offset, fraction:z.number().min(0).max(1), block:offset, start:offset, end:offset,
  createdAt:offset,
});
async function get(path, fallback) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (err) { if (err.code !== "ENOENT") throw err; return fallback; }
}
async function put(path, value) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, JSON.stringify(value), {mode:0o600});
    await rename(tmp, path);
  } finally { await unlink(tmp).catch(() => {}); }
}

export function registerRecords({ server, bookId, locked, loadLibrary, libraryDirectory, progressDirectory, appOnly, response }) {
  function register(name, title, schema, handler, readOnlyHint = false) {
    server.registerTool(name, {title, inputSchema:schema, _meta:appOnly, annotations:{readOnlyHint}},
      async args => response(await handler(args)));
  }
  function forBook(id, fn) {
    return locked(async () => {
      if (!(await loadLibrary()).books.some(book => book.id === id)) throw Error("书籍已移除");
      return fn(join(libraryDirectory, id));
    });
  }
  register("reader_marks", "读取书签与划线", {id:bookId}, ({id}) =>
    forBook(id, async path => ({marks:await get(path + ".marks.json", [])})), true);
  register("reader_edit_mark", "更新书签与划线", { id:bookId, key:z.string().uuid(), mark:annotation.nullable() },
    ({id,key,mark}) => forBook(id, async path => {
      const file = path + ".marks.json";
      const marks = (await get(file, [])).filter(item => item.key !== key);
      if (mark) marks.push({...mark, key});
      await put(file, marks);
      return {marks};
    }));
  register("reader_cover", "读取书籍封面", {id:bookId}, ({id}) =>
    forBook(id, async path => ({image:await get(path + ".cover.json", null)})), true);
  register("reader_set_cover", "缓存书籍封面", {id:bookId, image:z.string().max(130000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)},
    ({id,image}) => forBook(id, async path => { await put(path + ".cover.json", image); return {saved:true}; }));
  register("reader_task", "读取当前会话任务状态", {}, async () => {
    const id = process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID;
    if (!id) return {available:false};
    const key = createHash("sha256").update(id).digest("hex");
    const state = await get(join(progressDirectory,"tasks",key + ".json"), null);
    if (!state || Date.now() - state.at > 12 * 3600000) return {available:false};
    return {available:true, running:state.running, at:state.at};
  }, true);
}
