import { isAbsolute, join } from "node:path";
import { developmentPaths } from "../../scripts/start-production.ts";

export const appendedAdministrator = "g76543210";

export type AIReqE2EZone = "yellow" | "red";
export type E2EZone = AIReqE2EZone | "chat";
export type E2EPorts = Record<E2EZone, { host: string; backend: number; web: number }> & {
  originalImage: number;
};

const serializedPorts = process.env.ZCODE_E2E_PORTS;
const ports = serializedPorts ? (JSON.parse(serializedPorts) as E2EPorts) : undefined;

export function e2ePorts(zone: E2EZone) {
  if (!ports) throw new Error("请通过 bun run test:e2e 启动隔离的浏览器测试。");
  return ports[zone];
}

export function e2eWebOrigin(zone: E2EZone) {
  const { host, web } = e2ePorts(zone);
  return `http://${host}:${web}`;
}

export function e2eOriginalImageOrigin() {
  if (!ports) throw new Error("请通过 bun run test:e2e 启动隔离的浏览器测试。");
  return `http://127.0.0.1:${ports.originalImage}`;
}

export function e2eRoot() {
  const root = process.env.ZCODE_E2E_ROOT;
  if (!root || !isAbsolute(root)) throw new Error("请通过 bun run test:e2e 启动隔离的浏览器测试。");
  return root;
}

export function freeDiscussionDirectory(zone: AIReqE2EZone) {
  return join(e2ePaths(zone).data, "discussion");
}

export function e2ePaths(zone: E2EZone) {
  const paths = developmentPaths(join(e2eRoot(), ".zcode-runtime/dev"), zone);
  return {
    ...paths,
    agentSessions: join(paths.configRoot, "agent", "sessions"),
    aireqSessions: join(paths.data, "omp-sessions", "aireq"),
    teamDiscussionSessions: join(paths.data, "omp-sessions", "discussion"),
    cloudDragonDb: join(paths.data, "clouddragon.sqlite"),
  };
}
