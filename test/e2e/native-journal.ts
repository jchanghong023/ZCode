import { readdir, readFile } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";

type NativeJournalEntry = {
  type: string;
  id?: string;
  cwd?: string;
  message?: { role: string; content: string | { type: string; text?: string }[] };
};

export async function readNativeJournals(root: string, workspaces: readonly string[]) {
  const journals: { file: string; userTexts: string[] }[] = [];
  for (const entry of await readdir(toNamespacedPath(root), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const file = join(root, entry.name);
    const rows = (await readFile(toNamespacedPath(file), "utf8")).trim().split("\n");
    let owned = false;
    const userTexts: string[] = [];
    for (const line of rows) {
      if (!line) continue;
      const { type, id, cwd, message } = JSON.parse(line) as NativeJournalEntry;
      // OMP 可以先写标题元数据，再写会话头。
      if (type === "session") {
        if (!id || !cwd || !workspaces.includes(cwd)) break;
        owned = true;
      }
      if (!owned || type !== "message" || message?.role !== "user") continue;
      const { content } = message;
      userTexts.push(
        typeof content === "string"
          ? content
          : content.map((block) => (block.type === "text" ? block.text : "")).join(""),
      );
    }
    if (owned) journals.push({ file, userTexts });
  }
  return journals.sort((a, b) => (a.userTexts[0] ?? "").localeCompare(b.userTexts[0] ?? ""));
}
