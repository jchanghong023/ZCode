import { expect } from "@playwright/test";
import { readdir, readFile, realpath } from "node:fs/promises";
import { join, resolve, toNamespacedPath } from "node:path";
import { pathToFileURL } from "node:url";
import { prepareOmpSdkArchive } from "../../packages/server/src/production/sdk-archive.ts";

type NativeJournal = { file: string; id: string; cwd: string; userTexts: string[] };
type NativeJournalEntry = {
  type: string;
  id?: string;
  cwd?: string;
  message?: { role: string; content: string | { type: string; text?: string }[] };
};

export async function readNativeJournals(root: string, workspaces: readonly string[]) {
  const journals: NativeJournal[] = [];
  const files: string[] = [];
  for (const entry of await readdir(toNamespacedPath(root), { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path);
    // TUI 原生目录按工作区分桶，团队指定的 sessionDir 直接保存文件。
    if (!entry.isDirectory()) continue;
    for (const file of await readdir(toNamespacedPath(path), { withFileTypes: true }))
      if (file.isFile() && file.name.endsWith(".jsonl")) files.push(join(path, file.name));
  }
  for (const file of files) {
    const entries = (await readFile(toNamespacedPath(file), "utf8")).trim().split("\n");
    let header: { id: string; cwd: string } | undefined;
    const userTexts: string[] = [];
    for (const line of entries) {
      if (!line) continue;
      const { type, id, cwd, message } = JSON.parse(line) as NativeJournalEntry;
      // OMP can write title metadata before the session header.
      if (type === "session") {
        if (!id || !cwd || !workspaces.includes(cwd)) break;
        header = { id, cwd };
      }
      if (!header || type !== "message" || message?.role !== "user") continue;
      const { content } = message;
      userTexts.push(
        typeof content === "string"
          ? content
          : content.map((block) => (block.type === "text" ? block.text : "")).join(""),
      );
    }
    if (header) journals.push({ file, ...header, userTexts });
  }
  return journals.sort((a, b) => (a.userTexts[0] ?? "").localeCompare(b.userTexts[0] ?? ""));
}

export type { NativeJournal };

type PtyResult = { exitCode?: number; timedOut: boolean; cancelled: boolean };
type PtySession = {
  startArgv(
    options: {
      application: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      cols: number;
      rows: number;
      timeoutMs: number;
    },
    onChunk: (error: Error | null, chunk: string) => void,
  ): Promise<PtyResult>;
  write(data: string): void;
  kill(): void;
};

// oxlint-disable-next-line no-control-regex -- Strip terminal escape sequences from PTY output.
const terminalEscapes = /\x1b\][^\x07]*?(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export async function loadNativeTerminal() {
  const root = await realpath(await prepareOmpSdkArchive());
  const codingAgent = join(root, "packages", "coding-agent");
  const manifest = (await Bun.file(join(codingAgent, "package.json")).json()) as {
    bin: { omp: string };
  };
  const cli = await realpath(resolve(codingAgent, manifest.bin.omp));
  const [native, vterm] = await Promise.all([
    import(pathToFileURL(Bun.resolveSync("@oh-my-pi/pi-natives", root)).href) as Promise<{
      PtySession: new () => PtySession;
    }>,
    import(pathToFileURL(Bun.resolveSync("@oh-my-pi/pi-utils/vterm", root)).href) as Promise<{
      TerminalQueryResponder: new (options: { hostCursorHandshake: boolean }) => {
        feed(chunk: string): string;
      };
    }>,
  ]);

  function start({
    cwd,
    home,
    configRoot,
    sessionId,
    prompt,
  }: {
    cwd: string;
    home: string;
    configRoot?: string;
    sessionId?: string;
    prompt: string;
  }) {
    const pty = new native.PtySession();
    // Use the same terminal-query handling as the fork's supervised native PTY.
    const responder = new vterm.TerminalQueryResponder({
      hostCursorHandshake: process.platform === "win32",
    });
    let output = "";
    let terminalError: Error | undefined;
    let exited = false;
    const run = pty.startArgv(
      {
        application: process.execPath,
        args: [
          "--no-env-file",
          cli,
          "--no-title",
          ...(sessionId ? ["--session", sessionId] : []),
          prompt,
        ],
        cwd,
        env: {
          TERM: "xterm-256color",
          HOME: home,
          USERPROFILE: home,
          APPDATA: join(home, "AppData", "Roaming"),
          LOCALAPPDATA: join(home, "AppData", "Local"),
          XDG_CONFIG_HOME: join(home, ".config"),
          XDG_CACHE_HOME: join(home, ".cache"),
          OMP_CONFIG_ROOT: configRoot ?? "",
          OMP_PROFILE: "",
          PI_PROFILE: "",
          PI_CONFIG_DIR: "",
          PI_CODING_AGENT_DIR: "",
        },
        cols: 140,
        rows: 40,
        timeoutMs: 90_000,
      },
      (error, chunk) => {
        if (error) terminalError = error;
        if (!chunk) return;
        output = (output + chunk).slice(-128 * 1024);
        const response = responder.feed(chunk);
        if (response) {
          try {
            pty.write(response);
          } catch (cause) {
            // Terminal negotiation may race the child's final screen and normal exit.
            if (cause instanceof Error && !/not running/i.test(cause.message))
              terminalError = cause;
          }
        }
      },
    );
    void run.then(
      () => {
        exited = true;
      },
      (error: Error) => {
        terminalError = error;
        exited = true;
      },
    );
    return {
      async expectOutput(text: string) {
        await expect
          .poll(
            () => {
              if (terminalError) throw terminalError;
              return output.replace(terminalEscapes, "");
            },
            { timeout: 30_000 },
          )
          .toContain(text);
        expect(exited, "the OMP CLI must remain interactive after its answer").toBe(false);
      },
      async quit() {
        pty.write("/quit\r");
        await expect.poll(() => exited, { timeout: 10_000 }).toBe(true);
        expect(await run).toMatchObject({ exitCode: 0, timedOut: false, cancelled: false });
      },
      async dispose() {
        if (!exited) pty.kill();
        await Promise.allSettled([run]);
      },
    };
  }

  return {
    start,
    async listSessions(sessionsRoot: string) {
      const module = Bun.resolveSync("@oh-my-pi/pi-coding-agent/session/session-listing", root);
      const { listAllSessions } = (await import(pathToFileURL(module).href)) as {
        listAllSessions(
          storage: undefined,
          root: string,
        ): Promise<
          Array<{
            id: string;
            path: string;
            cwd: string;
            firstMessage: string;
          }>
        >;
      };
      return listAllSessions(undefined, sessionsRoot);
    },
  };
}
