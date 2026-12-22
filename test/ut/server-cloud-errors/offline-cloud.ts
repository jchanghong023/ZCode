import { vi } from "bun:test";
import type { CloudDragonRequirement } from "../../../packages/server/src/aireq/clouddragon.js";
import { IR, PROJECT } from "../server-workflow/harness.js";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

export const DOMAIN = "900001";
export const target = { projectId: PROJECT, irId: IR, domain: DOMAIN };
export const original: CloudDragonRequirement = {
  id: "internal-1",
  businessNo: IR,
  domain: DOMAIN,
  name: "原始标题",
  description: "需求正文",
  creator: "a00000001",
  submitter: "a00000001",
  createDate: "2099-01-01",
};

type FieldMetadata = {
  field: string;
  current: unknown;
  label: string;
  type: string;
  required: boolean;
  options: unknown[];
};

export function field(
  field: string,
  current: unknown,
  metadata: Partial<FieldMetadata> & { portal_field?: string } = {},
): FieldMetadata {
  return { field, current, label: field, type: "text", required: false, options: [], ...metadata };
}

export function fields(...rows: FieldMetadata[]) {
  return { business_no: IR, domain: { id: DOMAIN }, fields: rows };
}

type Done = (error: Error | null, stdout: Buffer, stderr: Buffer) => void;
type Invocation = {
  operation: string;
  project: string | undefined;
  args: string[];
  env: NodeJS.ProcessEnv;
  reply(data: unknown): void;
  output(bytes: Buffer): void;
  fail(error: Error, type?: string): void;
};

export function connectOfflineCloud(handler: (invocation: Invocation) => void) {
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "mock");
  vi.stubEnv("ZCODE_EMBEDDED_CLOUDDRAGON", "1");
  execFile.mockImplementation(
    (_file: string, args: string[], options: { env: NodeJS.ProcessEnv }, done: Done) => {
      const scoped = args[1] === "--project";
      const offset = scoped ? 3 : 1;
      const output = (bytes: Buffer) => done(null, bytes, Buffer.alloc(0));
      handler({
        operation: `${args[offset]}.${args[offset + 1]}`,
        project: scoped ? args[2] : undefined,
        args: args.slice(offset + 2),
        env: options.env,
        reply: (data) => output(Buffer.from(JSON.stringify({ ok: true, data }))),
        output,
        fail: (error, type) =>
          done(
            error,
            Buffer.alloc(0),
            type
              ? Buffer.from(
                  JSON.stringify({ ok: false, error: { type, message: "offline fault" } }),
                )
              : Buffer.alloc(0),
          ),
      });
    },
  );
}

export function resetOfflineCloud() {
  execFile.mockReset();
  vi.unstubAllEnvs();
}
