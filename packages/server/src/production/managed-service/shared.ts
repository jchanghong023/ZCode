import { isAbsolute, normalize } from "node:path";
import { z } from "zod";

export function hasControlCharacters(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

const text = z
  .string()
  .min(1)
  .refine((value) => !hasControlCharacters(value), "不能包含控制字符");
const absolutePath = text
  .refine(
    (path) =>
      isAbsolute(path) && (process.platform !== "win32" || /^(?:[a-z]:|[\\/]{2})/i.test(path)),
    "必须使用绝对路径",
  )
  .transform(normalize);
const port = z.number().int().min(1).max(65535);
const zone = z.enum(["yellow", "red"]);
const configSchema = z
  .strictObject({
    zone,
    account: text,
    dataDir: absolutePath,
    workspace: absolutePath,
    profile: text,
    host: text,
    apiPort: port,
    useClouddragon: z.boolean(),
    ompConfigRoot: absolutePath.optional(),
    exchangeDir: absolutePath.optional(),
    // 旧注册仍可识别和启动，但单端口服务不使用或保存这些字段。
    webPort: port.optional(),
    publicOrigin: text.optional(),
    trustedProxyIPs: text.optional(),
  })
  .transform(({ webPort: _webPort, publicOrigin: _origin, trustedProxyIPs: _ips, ...config }) =>
    config,
  );

export type Zone = z.infer<typeof zone>;
export type ManagedConfig = z.infer<typeof configSchema>;
export interface ServiceRegistration {
  config: ManagedConfig;
  state: "running" | "starting" | "stopped" | "stopping" | "failed";
  enabled: boolean;
}
export interface ServiceManager {
  inspect(zone: Zone): Promise<ServiceRegistration | undefined>;
  install(config: ManagedConfig, executable: string): Promise<void>;
  start(zone: Zone): Promise<void>;
  stop(zone: Zone): Promise<void>;
  uninstall(zone: Zone): Promise<void>;
}

export function serviceName(zone: Zone): string {
  return `aireq-${zone}`;
}

export function parseManagedConfig(input: unknown): ManagedConfig {
  const parsed = configSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(`无效的服务配置 (${issue.path.join(".")}): ${issue.message}`);
  }
  return parsed.data;
}

export function encodeConfig(config: ManagedConfig): string {
  return Buffer.from(JSON.stringify(config)).toString("base64url");
}

export function decodeConfig(payload: string): ManagedConfig {
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) throw new Error("无效的服务配置编码。");
  return parseManagedConfig(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
}

export function registeredConfig(command: string, zone: Zone): ManagedConfig {
  const payload = /(?:^|\s)--managed-run ([A-Za-z0-9_-]+)(?=\s|[;}]|$)/.exec(command)?.[1];
  if (payload) {
    const config = decodeConfig(payload);
    if (config.zone === zone) return config;
  }
  throw new Error(`同名服务 ${serviceName(zone)} 不属于此 AIReq 区，拒绝管理。`);
}

export function windowsLogPath(dataDir: string): string {
  return normalize(`${dataDir}/aireq-service.log`);
}
