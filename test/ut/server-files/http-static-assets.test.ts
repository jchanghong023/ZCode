import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { brotliDecompress, gunzip } from "node:zlib";
import { promisify } from "node:util";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { registerStaticAssets } from "../../../packages/server/src/http-static-assets.js";

const decompressBrotli = promisify(brotliDecompress);
const decompressGzip = promisify(gunzip);

let base: string;
let root: string;

async function put(rootDir: string, rel: string, body: string | Buffer): Promise<void> {
  const path = join(rootDir, rel);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
}

function appWith(options: Parameters<typeof registerStaticAssets>[1]): Hono {
  const app = new Hono();
  registerStaticAssets(app, options);
  return app;
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "static-assets-"));
  root = join(base, "public");
  await put(root, "index.html", "<h1>home</h1>");
  await put(root, "app.js", "console.log(1)");
  await put(root, "style.css", "body{}");
  await put(root, "data.json", '{"a":1}');
  await put(root, "note.txt", "plain");
  await put(root, "pic.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await put(root, "icon.svg", "<svg/>");
  await put(root, "blob.bin", Buffer.from([1, 2, 3]));
  await put(root, "app.js.map", "{}");
  await put(root, "..foo", "dotdot name");
  await put(root, "guide/index.html", "guide home");
  await put(root, "chat/index.html", "obsolete chat page");
  await put(root, "assets/app-12345678.js", "hashed");
  await put(root, "assets/plain.js", "unhashed");
  await put(base, "secret.txt", "TOP-SECRET-OUTSIDE");
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("filesystem static root", () => {
  it("serves files and root index with sniff-safe cache and mime headers", async () => {
    const app = appWith({ staticRoot: root });
    const home = await app.request("http://t/");
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("<h1>home</h1>");
    expect(home.headers.get("content-type")).toContain("text/html");
    expect(home.headers.get("cache-control")).toBe("no-cache");
    expect(home.headers.get("vary")).toBe("Accept-Encoding");

    const cases: Array<[string, string]> = [
      ["/app.js", "text/javascript; charset=utf-8"],
      ["/style.css", "text/css; charset=utf-8"],
      ["/data.json", "application/json; charset=utf-8"],
      ["/note.txt", "text/plain; charset=utf-8"],
      ["/pic.png", "image/png"],
      ["/icon.svg", "image/svg+xml"],
      ["/blob.bin", "application/octet-stream"],
    ];
    for (const [path, type] of cases) {
      const res = await app.request(`http://t${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toBe(type);
      expect(res.headers.get("cache-control"), path).toBe("public, max-age=0, must-revalidate");
    }
    // A `..foo` filename inside the root is legitimate and must not be rejected as traversal.
    const dotdot = await app.request("http://t/..foo");
    expect(dotdot.status).toBe(200);
    expect(await dotdot.text()).toBe("dotdot name");
  });

  it("serves directory index and marks fingerprinted assets immutable", async () => {
    const app = appWith({ staticRoot: root });
    const guide = await app.request("http://t/guide/");
    expect(guide.status).toBe(200);
    expect(await guide.text()).toBe("guide home");
    expect(guide.headers.get("cache-control")).toBe("no-cache");

    const hashed = await app.request("http://t/assets/app-12345678.js");
    expect(hashed.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const plain = await app.request("http://t/assets/plain.js");
    expect(plain.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
  });

  it("falls back to index for SPA routes only when enabled", async () => {
    const spa = appWith({ staticRoot: root, spaFallback: true });
    const route = await spa.request("http://t/some/client/route");
    expect(route.status).toBe(200);
    expect(await route.text()).toBe("<h1>home</h1>");

    const noSpa = appWith({ staticRoot: root, spaFallback: false });
    expect((await noSpa.request("http://t/some/client/route")).status).toBe(404);
    // Existing files still serve with fallback disabled.
    expect((await noSpa.request("http://t/app.js")).status).toBe(200);
  });

  it("never serves service paths, source maps, drive-qualified or escaping paths (and no SPA fallback for them)", async () => {
    const app = appWith({ staticRoot: root, spaFallback: true });
    for (const path of [
      "/ws",
      "/ws/chat",
      "/api",
      "/api/v1/client/configs",
      "/chat",
      "/chat/",
      "/chat/index.html",
      "/ch%61t",
      "/app.js.map",
      "/APP.JS.MAP",
      "/C:/secret.txt",
      "/C%3A/secret.txt",
      "/c:secret.txt",
      "/..%2fsecret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/%E0%A4%A.txt",
    ]) {
      const res = await app.request(`http://t${path}`);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain("TOP-SECRET-OUTSIDE");
    }
    // A merely similar prefix is not a service path.
    await put(root, "apiary.txt", "bees");
    expect((await app.request("http://t/apiary.txt")).status).toBe(200);
  });

  it("returns 404 for a missing root and registers nothing for an empty root", async () => {
    const missing = appWith({ staticRoot: join(base, "no-such-dir"), spaFallback: true });
    expect((await missing.request("http://t/app.js")).status).toBe(404);

    const blank = appWith({ staticRoot: "   " });
    expect((await blank.request("http://t/app.js")).status).toBe(404);
    const none = appWith({});
    expect((await none.request("http://t/app.js")).status).toBe(404);
  });

  it("trims surrounding whitespace in a filesystem root", async () => {
    const app = appWith({ staticRoot: `  ${root}  ` });
    expect((await app.request("http://t/note.txt")).status).toBe(200);
  });

  it("negotiates content encoding by quality, honoring explicit refusals", async () => {
    const app = appWith({ staticRoot: root });

    const br = await app.request("http://t/app.js", {
      headers: { "Accept-Encoding": "gzip;q=0.5, br;q=0.9" },
    });
    expect(br.headers.get("content-encoding")).toBe("br");
    expect((await decompressBrotli(Buffer.from(await br.arrayBuffer()))).toString()).toBe(
      "console.log(1)",
    );

    const gzipRes = await app.request("http://t/app.js", {
      headers: { "Accept-Encoding": "br;q=0, gzip" },
    });
    expect(gzipRes.headers.get("content-encoding")).toBe("gzip");
    expect((await decompressGzip(Buffer.from(await gzipRes.arrayBuffer()))).toString()).toBe(
      "console.log(1)",
    );

    // Equal quality prefers br (first candidate wins ties).
    const tie = await app.request("http://t/app.js", {
      headers: { "Accept-Encoding": "gzip, br" },
    });
    expect(tie.headers.get("content-encoding")).toBe("br");

    const identity = await app.request("http://t/app.js", {
      headers: { "Accept-Encoding": "identity" },
    });
    expect(identity.headers.get("content-encoding")).toBeNull();
    expect(await identity.text()).toBe("console.log(1)");

    const refused = await app.request("http://t/app.js", {
      headers: { "Accept-Encoding": "br;q=0, gzip;q=0, identity;q=0" },
    });
    expect(refused.status).toBe(406);

    const wildcardRefused = await app.request("http://t/app.js", {
      headers: { "Accept-Encoding": "*;q=0" },
    });
    expect(wildcardRefused.status).toBe(406);

    // Wildcard refusal must not override an explicit identity acceptance.
    const explicitIdentity = await app.request("http://t/app.js", {
      headers: { "Accept-Encoding": "*;q=0, identity;q=1" },
    });
    expect(explicitIdentity.status).toBe(200);
    expect(explicitIdentity.headers.get("content-encoding")).toBeNull();

    // Malformed entries are ignored; a bare request defaults to identity.
    const plain = await app.request("http://t/app.js", {
      headers: { "Accept-Encoding": "nonsense;;;" },
    });
    expect(plain.status).toBe(200);
    expect(await plain.text()).toBe("console.log(1)");
  });

  it("answers HEAD with headers and no body", async () => {
    const app = appWith({ staticRoot: root });
    const res = await app.request("http://t/app.js", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(await res.text()).toBe("");
  });
});

describe("embedded map static root", () => {
  // Map values are on-disk paths for each manifest key, as in production bundles.
  function embeddedFiles(): Map<string, string> {
    return new Map<string, string>([
      ["index.html", join(root, "index.html")],
      ["main.js", join(root, "app.js")],
      ["docs/index.html", join(root, "guide", "index.html")],
      ["chat/index.html", join(root, "chat", "index.html")],
      ["secret.js.map", join(root, "app.js.map")],
    ]);
  }

  it("resolves only manifest keys, directory indexes and SPA fallback", async () => {
    const files = embeddedFiles();
    const app = appWith({ staticRoot: files });
    expect(await (await app.request("http://t/")).text()).toBe("<h1>home</h1>");
    expect(await (await app.request("http://t/main.js")).text()).toBe("console.log(1)");
    expect(await (await app.request("http://t/docs/")).text()).toBe("guide home");
    expect(await (await app.request("http://t/deep/client/route")).text()).toBe("<h1>home</h1>");

    const noSpa = appWith({ staticRoot: files, spaFallback: false });
    expect((await noSpa.request("http://t/deep/route")).status).toBe(404);
    expect((await noSpa.request("http://t/main.js")).status).toBe(200);
  });

  it("rejects backslashes, dot segments, maps and service paths without touching the filesystem", async () => {
    const app = appWith({ staticRoot: embeddedFiles(), spaFallback: true });
    for (const path of [
      "/secret.js.map",
      "/a%5Cb.js",
      "/..%2fmain.js",
      "/docs/..%2fmain.js",
      "/ws",
      "/api/x",
      "/chat",
      "/chat/",
      "/chat/index.html",
    ]) {
      expect((await app.request(`http://t${path}`)).status, path).toBe(404);
    }
  });

  it("applies encoding and cache rules to embedded entries too", async () => {
    const app = appWith({ staticRoot: embeddedFiles() });
    const res = await app.request("http://t/main.js", {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    const home = await app.request("http://t/");
    expect(home.headers.get("cache-control")).toBe("no-cache");
  });
});
