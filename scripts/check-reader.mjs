import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const client = new Client({ name: "reader-verification", version: "0.1.0" });
const dataDirectory = await mkdtemp(join(tmpdir(), "reader-progress-test-"));
const session = randomUUID();
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [new URL("../plugins/codex-reader/dist/server.mjs", import.meta.url).pathname],
  env: { ...process.env, CODEX_READER_DATA_DIR: dataDirectory, CODEX_THREAD_ID: session },
});
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const opener = tools.find((tool) => tool.name === "reader_open");
  assert.ok(opener);
  assert.deepEqual(opener._meta["openai/ui"].entrypoints, [{ type: "thread" }]);
  const result = await client.callTool({ name: "reader_open", arguments: {} });
  assert.equal(result.structuredContent.ready, true);
  assert.ok(result.structuredContent.formats.includes("pdf"));
  assert.ok(result.structuredContent.formats.includes("epub"));
  const resource = await client.readResource({ uri: opener._meta.ui.resourceUri });
  assert.equal(resource.contents[0].mimeType, "text/html;profile=mcp-app");
  assert.ok(resource.contents[0].text.includes("跟随 Codex"));
  assert.ok(resource.contents[0].text.includes("DOMPurify"));
  const fingerprint = "a".repeat(32);
  await client.callTool({ name: "reader_save_progress", arguments: { fingerprint, page: 7 } });
  const saved = await client.callTool({ name: "reader_get_progress", arguments: { fingerprint } });
  assert.deepEqual(saved.structuredContent, { page: 7 });
  const invalid = await client.callTool({ name: "reader_save_progress", arguments: { fingerprint: "../bad", page: 7 } });
  assert.equal(invalid.isError, true);
  async function call(name, args = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    return result.structuredContent;
  }
  const bytes = Buffer.from("第一章\n\n测试书籍内容\n", "utf8");
  const cancelled = await call("reader_import_begin", { name: "取消测试.txt", format: "txt", size: bytes.length });
  await call("reader_import_chunk", { id: cancelled.id, offset: 0, data: bytes.subarray(0, 5).toString("base64") });
  await call("reader_import_cancel", { id: cancelled.id });
  assert.equal((await call("reader_library_list")).books.length, 0);
  const cancelledFinish = await client.callTool({ name: "reader_import_finish", arguments: { id: cancelled.id } });
  assert.equal(cancelledFinish.isError, true);
  async function add(name) {
    const upload = await call("reader_import_begin", { name, format: "txt", size: bytes.length });
    await call("reader_import_chunk", { id: upload.id, offset: 0, data: bytes.toString("base64") });
    return call("reader_import_finish", { id: upload.id });
  }
  const first = await add("阅读测试.txt");
  assert.equal(first.duplicate, false);
  assert.equal((await add("不同文件名.txt")).duplicate, true);
  const book = first.book;
  const trigger = (session_id, hook_event_name) => execFileSync(process.execPath,
    [fileURLToPath(new URL("../plugins/codex-reader/hooks/task.mjs", import.meta.url))], {
      input: JSON.stringify({session_id, hook_event_name, prompt:"unused"}),
      env:{...process.env, CODEX_READER_DATA_DIR:dataDirectory},
    });
  trigger(randomUUID(), "UserPromptSubmit");
  assert.deepEqual(await call("reader_task"), {available:false});
  trigger(session, "UserPromptSubmit");
  assert.equal((await call("reader_task")).running, true);
  trigger(session, "Stop");
  assert.equal((await call("reader_task")).running, false);
  const mark = {key:randomUUID(), type:"highlight", page:0, block:1, start:0, end:2,
    fraction:0, quote:"测试", label:"10%", createdAt:Date.now(), note:"本地笔记"};
  const edit = {id:book.id, key:mark.key, mark};
  assert.deepEqual((await call("reader_edit_mark",edit)).marks,[mark]);
  const image = "data:image/jpeg;base64,/9j/2Q==";
  await call("reader_set_cover",{id:book.id,image});
  assert.deepEqual(await call("reader_cover",{id:book.id}), {image});
  assert.equal((await call("reader_library_list")).books.length, 1);
  assert.deepEqual(Buffer.from((await call("reader_book_chunk", { id: book.id, offset: 0 })).data, "base64"), bytes);
  await call("reader_library_update", { id: book.id, progress: 0.42, position: { block: 1, fraction: 0.3 } });
  await call("reader_set_current", { id: book.id });
  await call("reader_save_preferences", { theme: "dark", width: 72, fontSize: 20, mode: "continuous", colors: "night" });
  const savedLibrary = await call("reader_library_list");
  assert.equal(savedLibrary.books[0].progress, 0.42);
  assert.equal(savedLibrary.preferences.width, 72);
  await call("reader_save_progress", { fingerprint, page: 7, fraction: 0.42 });
  const secondClient = new Client({ name: "reader-restart-verification", version: "0.1.0" });
  const secondTransport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../plugins/codex-reader/dist/server.mjs", import.meta.url).pathname],
    env: { ...process.env, CODEX_READER_DATA_DIR: dataDirectory },
  });
  await secondClient.connect(secondTransport);
  try {
    const afterRestart = await secondClient.callTool({ name: "reader_library_list", arguments: {} });
    const notes = await secondClient.callTool({name:"reader_marks",arguments:{id:book.id}});
    assert.deepEqual(notes.structuredContent.marks,[mark]);
    assert.equal(afterRestart.structuredContent.books[0].progress, 0.42);
    assert.equal(afterRestart.structuredContent.preferences.width, 72);
    assert.equal(afterRestart.structuredContent.activeBookId, book.id);
    const pdfPosition = await secondClient.callTool({ name: "reader_get_progress", arguments: { fingerprint } });
    assert.deepEqual(pdfPosition.structuredContent, { page: 7, fraction: 0.42 });
  } finally { await secondClient.close(); }
  await call("reader_library_remove", { id: book.id });
  assert.equal((await call("reader_library_list")).books.length, 0);
  assert.equal((await call("reader_library_list")).activeBookId, null);
  assert.equal((await call("reader_get_progress", { fingerprint })).page, 7);
  const badBook = await client.callTool({ name: "reader_book_chunk", arguments: { id: "../bad", offset: 0 } });
  assert.equal(badBook.isError, true);
  await add("重导入.txt");
  assert.deepEqual((await call("reader_marks",{id:book.id})).marks,[mark]);
  assert.deepEqual((await call("reader_edit_mark",{...edit, mark:null})).marks,[]);
  console.log("PASS · MCP entrypoint, import/dedup/read/remove, settings, progress, covers, notes and session hooks");
} finally {
  await client.close();
  await rm(dataDirectory, { recursive: true, force: true });
}
