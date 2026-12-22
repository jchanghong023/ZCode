import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import {
  noticesFileName,
  readVerifiedNotices,
  webNotices,
} from "../../../scripts/third-party-notices.mjs";

const sha256 = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zcode-notices-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Write a notices file + inventory whose hashes describe the given contents. */
async function writeFixture(opts: {
  notices?: string;
  inputs?: Record<string, string>;
  schemaVersion?: number;
  noticesSha?: string;
}): Promise<Buffer> {
  const notices = Buffer.from(opts.notices ?? "# Third-party notices\n\nfixture\n", "utf8");
  await mkdir(join(root, "third-party"), { recursive: true });
  await writeFile(join(root, noticesFileName), notices);
  const inputs: Record<string, string> = {};
  for (const [file, content] of Object.entries(opts.inputs ?? {})) {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), content);
    // The verifier hashes workspace text with CRLF normalized to LF.
    inputs[file] = sha256(content.replaceAll("\r\n", "\n"));
  }
  await writeFile(
    join(root, "third-party/inventory.json"),
    JSON.stringify({
      schemaVersion: opts.schemaVersion ?? 1,
      noticesSha256: opts.noticesSha ?? sha256(notices),
      inputs,
    }),
  );
  return notices;
}

describe("readVerifiedNotices", () => {
  it("returns the notices bytes when inventory hashes match, including inputs", async () => {
    const notices = await writeFixture({
      inputs: { "third-party/README.md": "review notes\n", "package.json": "{}\n" },
    });
    const bytes = await readVerifiedNotices(root);
    expect(Buffer.from(bytes).equals(notices)).toBe(true);
  });

  it("accepts an input file stored with CRLF when the LF hash is registered", async () => {
    const crlf = "line one\r\nline two\r\n";
    const notices = Buffer.from("notices\n");
    await mkdir(join(root, "third-party"), { recursive: true });
    await writeFile(join(root, noticesFileName), notices);
    await writeFile(join(root, "input.txt"), crlf);
    await writeFile(
      join(root, "third-party/inventory.json"),
      JSON.stringify({
        schemaVersion: 1,
        noticesSha256: sha256(notices),
        inputs: { "input.txt": sha256(crlf.replaceAll("\r\n", "\n")) },
      }),
    );
    await expect(readVerifiedNotices(root)).resolves.toEqual(notices);
  });

  it("rejects when the notices bytes diverge from the inventory hash", async () => {
    await writeFixture({ noticesSha: sha256("someone edited the notices") });
    await expect(readVerifiedNotices(root)).rejects.toThrowError(
      "Third-party notices changed; regenerate the inventory",
    );
  });

  it("rejects an unsupported inventory schema instead of trusting its hashes", async () => {
    await writeFixture({ schemaVersion: 2 });
    await expect(readVerifiedNotices(root)).rejects.toThrowError(
      "Unsupported third-party inventory",
    );
    await writeFixture({ schemaVersion: 0 });
    await expect(readVerifiedNotices(root)).rejects.toThrowError(
      "Unsupported third-party inventory",
    );
  });

  it("rejects when a registered input was deleted, naming the file and regeneration command", async () => {
    const notices = await writeFixture({ inputs: { "gone.txt": "was here\n" } });
    void notices;
    await rm(join(root, "gone.txt"));
    await expect(readVerifiedNotices(root)).rejects.toThrowError(
      "Third-party input is missing: gone.txt. Run bun scripts/licenses.mjs notices",
    );
  });

  it("rejects when a registered input changed after the inventory was generated", async () => {
    await writeFixture({ inputs: { "third-party/README.md": "original\n" } });
    await writeFile(join(root, "third-party/README.md"), "tampered\n");
    await expect(readVerifiedNotices(root)).rejects.toThrowError(
      "Third-party input changed: third-party/README.md. Run bun scripts/licenses.mjs notices",
    );
  });

  it("propagates a missing inventory instead of falling back to unverified notices", async () => {
    await writeFile(join(root, noticesFileName), "notices without inventory\n");
    await expect(readVerifiedNotices(root)).rejects.toThrowError(/ENOENT/);
  });

  it("propagates malformed inventory JSON", async () => {
    await writeFile(join(root, noticesFileName), "notices\n");
    await mkdir(join(root, "third-party"), { recursive: true });
    await writeFile(join(root, "third-party/inventory.json"), "{not json");
    await expect(readVerifiedNotices(root)).rejects.toThrow();
  });

  it("verifies an empty notices file with no registered inputs", async () => {
    const notices = await writeFixture({ notices: "" });
    await expect(readVerifiedNotices(root)).resolves.toEqual<typeof notices>(notices);
    expect(notices.length).toBe(0);
  });
});

describe("webNotices", () => {
  it("preserves the original bytes and links the root license asset", async () => {
    const notices = await writeFixture({ notices: "exact original bytes\n" });
    const asset = await webNotices(root);
    expect(asset.fileName).toBe(noticesFileName);
    expect(asset.bytes.equals(notices)).toBe(true);
    expect(asset.link).toBe(`<link rel="license" href="/${noticesFileName}">`);
  });

  it("fails the bundle instead of emitting an empty asset when notices are absent", async () => {
    await expect(webNotices(root)).rejects.toThrowError(/ENOENT/);
  });
});
