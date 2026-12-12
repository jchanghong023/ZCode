const defaultProductionPort = "9335";
const absoluteScheme = /^[a-z][a-z\d+.-]*:\/\//i;
const ipv4Address = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function normalizeChatAddress(input: string): string {
  const address = input.trim();
  const hasScheme = absoluteScheme.test(address);
  const url = new URL(hasScheme ? address : `http://${address}`);
  if (
    !address ||
    /[\s\\]/.test(address) ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    !["/", "/chat", "/chat/"].includes(url.pathname)
  ) {
    throw new Error("Invalid Chat address");
  }

  // URL 会省略显式的 HTTP :80；只有未写端口的裸 IP 才使用产品端口。
  const authority = address.split(/[/?#]/, 1)[0];
  if (!hasScheme && (ipv4Address.test(authority ?? "") || /^\[[^\]]+\]$/.test(authority ?? ""))) {
    url.port = defaultProductionPort;
  }
  return `${url.origin}/chat`;
}

export function chatSocketUrl(address: string, clientId: string): string {
  const url = new URL("/ws/chat", address);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("clientId", clientId);
  return url.href;
}
