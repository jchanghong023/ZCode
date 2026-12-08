import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const releasePage = new URL("https://cnb.cool/jchanghong/bin/-/releases");
const archiveName = "omp-sdk-win32-x64.zip";
const archivePath = `/jchanghong/bin/-/releases/download/omp/${archiveName}`;
const sdkDirectory = fileURLToPath(new URL("../.zcode-runtime/sdk/", import.meta.url));
const destination = join(sdkDirectory, archiveName);
const sha256Pattern = /^[0-9a-f]{64}$/i;

type ReleaseAsset = { name?: string; path?: string; hash_algo?: string; hash_value?: string };
type ReleasePageData = {
  props?: {
    pageProps?: {
      initialState?: {
        slug?: {
          repo?: { releases?: { list?: { data?: { releases?: { assets?: ReleaseAsset[] }[] } } } };
        };
      };
    };
  };
};

async function fetchReleaseFile(url: URL) {
  const response = await fetch(url, { headers: { "Cache-Control": "no-cache" } });
  if (!response.ok) throw new Error(`无法读取 ${url.pathname}（HTTP ${response.status}）`);
  return response;
}

async function publishedDigest() {
  const html = await fetchReleaseFile(releasePage);
  const chunks: string[] = [];
  await new HTMLRewriter()
    .on("script#__NEXT_DATA__", {
      text(chunk) {
        chunks.push(chunk.text);
      },
    })
    .transform(html)
    .text();
  if (!chunks.length) throw new Error("OMP SDK 发行页未提供附件数据。");
  const data = JSON.parse(chunks.join("")) as ReleasePageData;
  const releases = data.props?.pageProps?.initialState?.slug?.repo?.releases?.list?.data?.releases;
  const asset = releases
    ?.flatMap((release) => release.assets ?? [])
    .find((item) => item.name === archiveName && item.path === archivePath);
  if (
    asset?.hash_algo !== "sha256" ||
    typeof asset.hash_value !== "string" ||
    !sha256Pattern.test(asset.hash_value)
  ) {
    throw new Error(`发行页缺少 ${archiveName} 或发布方的 SHA-256。`);
  }
  return asset.hash_value.toLowerCase();
}

async function digestFile(path: string) {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  return hash.digest("hex");
}

async function removeOldWindowsCaches(currentDigest: string) {
  const cache = join(sdkDirectory, "cache");
  const entries = await readdir(cache, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.isDirectory() || !sha256Pattern.test(entry.name) || entry.name === currentDigest)
      continue;
    const directory = join(cache, entry.name);
    const manifest = await Bun.file(join(directory, "runtime", "omp-sdk.json"))
      .json()
      .catch(() => undefined);
    if (manifest?.platform === "win32" && manifest.arch === "x64")
      await rm(directory, { recursive: true, force: true });
  }
}

async function update() {
  const expected = await publishedDigest();
  const installed = Bun.file(destination);
  if (!(await installed.exists()) || (await digestFile(destination)) !== expected) {
    await mkdir(sdkDirectory, { recursive: true });
    const stage = await mkdtemp(join(sdkDirectory, ".update-"));
    try {
      const pending = join(stage, archiveName);
      const download = await fetchReleaseFile(new URL(archivePath, releasePage));
      await Bun.write(pending, download);
      if ((await digestFile(pending)) !== expected)
        throw new Error("OMP SDK ZIP 的 SHA-256 不匹配。");
      await rename(pending, destination);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  await removeOldWindowsCaches(expected);
  console.log(`Windows x64 OMP SDK 已就绪：${destination}\nSHA-256: ${expected}`);
}

try {
  await update();
} catch (error) {
  console.error(`更新 OMP SDK 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
