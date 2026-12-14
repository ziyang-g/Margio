import { mkdir, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";

// Never persist prompts, transcripts, model output or project paths.
async function notify() {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  const { session_id, hook_event_name } = JSON.parse(input);
  if (!session_id || !["UserPromptSubmit","Stop"].includes(hook_event_name)) return;
  const dir = join(process.env.CODEX_READER_DATA_DIR || join(homedir(), ".codex", "reader-progress"), "tasks");
  await mkdir(dir, { recursive:true, mode:0o700 });
  const key = createHash("sha256").update(session_id).digest("hex");
  const temp = join(dir, randomUUID() + ".tmp");
  await writeFile(temp, JSON.stringify({ running:hook_event_name === "UserPromptSubmit", at:Date.now() }), {mode:0o600});
  await rename(temp, join(dir, key + ".json"));
}
notify().catch(() => {});
