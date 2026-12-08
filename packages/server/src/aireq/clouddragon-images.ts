import { parseOriginal, readOriginalImage, type OriginalImage } from "@zcode/shared/aireq-original";
import { businessRule } from "./errors.js";

const imageOrigin = "https://cloudreq-obp.cd-cloud-cloudreq.tools.huawei.com";
const imagePath = /^\/cd-cloud-cloudreq-obp\/images\/[a-zA-Z0-9._-]+$/;

export async function readCloudDragonImage(
  description: string,
  source: string,
): Promise<OriginalImage> {
  const url = URL.parse(source);
  const allowedOrigin = process.env["ZCODE_CLOUDDRAGON_IMAGE_ORIGIN"]?.trim() || imageOrigin;
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.origin !== allowedOrigin ||
    url.username ||
    url.password ||
    !imagePath.test(url.pathname) ||
    !parseOriginal(description).images.includes(source)
  ) {
    throw businessRule("此图片不是当前需求原文中的可读取云龙图片。");
  }
  try {
    // 原文允许编辑，因此转发只接受原文中引用的已知图片路径，不携带请求凭据。
    return await readOriginalImage(
      await fetch(url, {
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(8_000),
      }),
    );
  } catch {
    throw businessRule("服务端未能读取云龙原图。");
  }
}
