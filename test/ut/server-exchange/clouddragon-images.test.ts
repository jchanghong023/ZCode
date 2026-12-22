import { afterEach, describe, expect, it, vi, type Mock } from "bun:test";
import { readCloudDragonImage } from "../../../packages/server/src/aireq/clouddragon-images.js";

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const origin = "https://cloudreq-obp.cd-cloud-cloudreq.tools.huawei.com";
const source = `${origin}/cd-cloud-cloudreq-obp/images/diagram-1.png`;
const description = `需求说明 ![架构图](${source}) 结束`;

type FetchMock = Mock<(url: URL, init?: RequestInit) => Promise<Response>>;
let fetchMock: FetchMock;

function stubFetchOk() {
  fetchMock = vi.fn(async () => new Response(png, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("云龙原图读取的来源校验", () => {
  it("只读取原文引用且路径合规的图片，并以不携带凭据、不重定向的方式请求", async () => {
    stubFetchOk();
    await expect(readCloudDragonImage(description, source)).resolves.toEqual([
      "image/png",
      "png",
      png,
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchMock.mock.calls as unknown[])[0] as [URL, RequestInit];
    expect(String(url)).toBe(source);
    expect(init).toMatchObject({ redirect: "error", credentials: "omit" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("来源不在原文、路径不合规、带凭据或地址不可解析时不发请求", async () => {
    stubFetchOk();
    const rejected = [
      `${origin}/cd-cloud-cloudreq-obp/images/other.png`,
      `${origin}/other/images/diagram-1.png`,
      `${origin}/cd-cloud-cloudreq-obp/images/a/b.png`,
      `${origin}/cd-cloud-cloudreq-obp/images/`,
      `https://user:pass@cloudreq-obp.cd-cloud-cloudreq.tools.huawei.com/cd-cloud-cloudreq-obp/images/diagram-1.png`,
      "not a url",
      "",
    ];
    for (const candidate of rejected) {
      await expect(readCloudDragonImage(description, candidate)).rejects.toThrow(
        "此图片不是当前需求原文中的可读取云龙图片",
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("配置源带尾斜杠时仍可读取同源图片，跨源和带查询/凭据的配置源则拒绝全部图片", async () => {
    stubFetchOk();
    vi.stubEnv("ZCODE_CLOUDDRAGON_IMAGE_ORIGIN", "https://images.example.test/");
    const customSource = "https://images.example.test/cd-cloud-cloudreq-obp/images/diagram-1.png";
    await expect(readCloudDragonImage(`![图](${customSource})`, customSource)).resolves.toEqual([
      "image/png",
      "png",
      png,
    ]);
    await expect(readCloudDragonImage(description, source)).rejects.toThrow("不是当前需求原文");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    for (const configured of [
      "https://images.example.test/base",
      "https://images.example.test/?token=x",
      "https://images.example.test/#frag",
      "https://user@images.example.test/",
      "not a url",
    ]) {
      vi.stubEnv("ZCODE_CLOUDDRAGON_IMAGE_ORIGIN", configured);
      await expect(readCloudDragonImage(`![图](${customSource})`, customSource)).rejects.toThrow(
        "不是当前需求原文",
      );
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("云龙原图读取失败的收敛", () => {
  it("网络失败、非成功响应和非图片内容统一转换为业务提示，不泄露上游细节", async () => {
    fetchMock = vi.fn(async () => {
      throw new Error("socket hang up https://internal.example/secret");
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(readCloudDragonImage(description, source)).rejects.toThrow(
      "服务端未能读取云龙原图",
    );

    fetchMock = vi.fn(async () => new Response("not found", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(readCloudDragonImage(description, source)).rejects.toThrow(
      "服务端未能读取云龙原图",
    );

    fetchMock = vi.fn(async () => new Response("plain text", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(readCloudDragonImage(description, source)).rejects.toThrow(
      "服务端未能读取云龙原图",
    );
    await expect(readCloudDragonImage(description, source)).rejects.not.toThrow("internal.example");
  });
});
