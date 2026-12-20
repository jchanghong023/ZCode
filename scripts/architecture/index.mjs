import { promises as fs } from "node:fs";
import path from "node:path";

import {
  countPublicMethods,
  discoverFiles,
  findMissingPolicyPaths,
  importDeclarationsOf,
  isException,
  layerForFile,
  loadPolicy,
  manifestRequires,
  moduleForFile,
  posix,
  productForFile,
  publicEntrypointMatches,
  resolveImport,
} from "./policy.mjs";
import { loadWorkspace, resolveSpecifier } from "./resolver.mjs";
import { cycleViolations, violation } from "./violations.mjs";
import { browserBoundaryViolations } from "./browser-boundary.mjs";
import { findMissingPackageEntrypoints } from "./package-entrypoints.mjs";

const BROWSER_RUNTIME_CONDITIONS = ["browser", "import", "default"];
const BUN_RUNTIME_CONDITIONS = ["bun", "node", "import", "default"];
const BUN_REQUIRE_CONDITIONS = ["bun", "node", "require", "default"];

export async function checkArchitecture({ cwd = process.cwd(), changedFiles = null } = {}) {
  const policy = await loadPolicy(cwd);
  const workspace = await loadWorkspace(cwd);
  const files = await discoverFiles(policy);
  const changed = changedFiles
    ? new Set(changedFiles.map((file) => path.resolve(cwd, file)))
    : null;
  const knownFiles = new Set(files);
  const modulesByFile = new Map(files.map((file) => [file, moduleForFile(file, policy)]));
  const productsByFile = policy.productScopes.size
    ? new Map(files.map((file) => [file, productForFile(file, policy.productScopes)]))
    : null;
  const edges = new Map(files.map((file) => [file, []]));
  const violations = [];
  const declarationsByFile = new Map();
  for (const missing of await findMissingPolicyPaths(policy, cwd)) {
    violations.push(
      violation({
        cwd,
        rule: "missing-policy-path",
        file: "architecture-policy.yaml",
        detail: `${missing.owner}:${missing.kind}:${missing.path}`,
        message: `${missing.owner} 的 ${missing.kind} 路径不存在：${missing.path}`,
        global: true,
      }),
    );
  }
  for (const missing of await findMissingPackageEntrypoints(workspace)) {
    violations.push(
      violation({
        cwd,
        rule: "missing-package-entrypoint",
        ...missing,
        global: true,
      }),
    );
  }
  const manifestRequiresByModule = new Map();
  const moduleIds = new Set(policy.modules.map((module) => module.id));

  const today = new Date().toISOString().slice(0, 10);
  for (const exception of policy.exceptions) {
    if (exception.expires && exception.expires < today) {
      violations.push(
        violation({
          cwd,
          rule: "expired-exception",
          file: path.join(cwd, "architecture-policy.yaml"),
          detail: exception.id ?? exception.rule,
          message: `例外 ${exception.id ?? exception.rule} 已于 ${exception.expires} 过期`,
          global: true,
        }),
      );
    }
  }

  for (const module of policy.modules.filter((item) => item.managed)) {
    const moduleFiles = files.filter((file) => modulesByFile.get(file)?.id === module.id);
    const manifest = moduleFiles.find((file) => path.basename(file) === "module.ts");
    if (manifest) {
      const declared = manifestRequires(await fs.readFile(manifest, "utf8"));
      if (declared) {
        manifestRequiresByModule.set(module.id, declared);
        // manifest-policy-mismatch：文档写"策略与模块声明必须互相校验"，首版只是优先读 module.ts。
        const unknown = declared.filter((id) => !moduleIds.has(id));
        const onlyInManifest = declared.filter((id) => !module.requires.includes(id));
        const onlyInPolicy = module.requires.filter((id) => !declared.includes(id));
        if (unknown.length || onlyInManifest.length || onlyInPolicy.length) {
          const parts = [];
          if (unknown.length) parts.push(`未知模块 ${unknown.join(", ")}`);
          if (onlyInManifest.length) parts.push(`仅 module.ts 声明 ${onlyInManifest.join(", ")}`);
          if (onlyInPolicy.length) parts.push(`仅 policy 声明 ${onlyInPolicy.join(", ")}`);
          violations.push(
            violation({
              cwd,
              rule: "manifest-policy-mismatch",
              file: manifest,
              detail: parts.join("; "),
              module,
              message: `module.ts 与 architecture-policy.yaml 的 requires 不一致：${parts.join("；")}`,
            }),
          );
        }
      }
    }
    for (const artifact of ["module.ts", "CONTRACT.md"]) {
      const paths = module.roots.map((root) => path.join(root, artifact));
      const present = (
        await Promise.all(
          paths.map((file) =>
            fs.stat(file).then(
              (stat) => stat.isFile(),
              () => false,
            ),
          ),
        )
      ).some(Boolean);
      if (!present) {
        // 增量按文件筛选；用被删的候选文件定位，不能用不在 Git 差异里的目录。
        const file = paths.find((candidate) => changed?.has(candidate)) ?? paths[0];
        violations.push(
          violation({
            cwd,
            rule: "missing-module-artifact",
            file,
            detail: artifact,
            module,
            message: `模块 ${module.id} 缺少 ${artifact}`,
          }),
        );
      }
    }
  }

  for (const file of files) {
    // CONTRACT.md 只参与产物存在性检查，文档里的示例不能当成源码依赖或源码行数。
    if (path.extname(file) === ".md") continue;
    const module = modulesByFile.get(file);
    const source = await fs.readFile(file, "utf8");
    const declarations = importDeclarationsOf(file, source);
    declarationsByFile.set(file, declarations);
    // 全部源码建边（含 unmanaged）；增量闭包、循环及产品依赖不能漏掉公共桶。
    for (const { specifier, typeOnly } of declarations) {
      const target = resolveImport(file, specifier, knownFiles, workspace);
      if (target) edges.get(file).push(target);
      if (typeOnly || !productsByFile) continue;
      const product = productsByFile.get(file);
      if (product === "sourceLauncher") continue;
      // 默认查找可能落在 types/import 分支；兼查真正的浏览器与 Bun 运行目标。
      const candidates = specifier.startsWith(".")
        ? [target]
        : new Set([
            target,
            resolveSpecifier(file, specifier, knownFiles, workspace, BROWSER_RUNTIME_CONDITIONS),
            resolveSpecifier(file, specifier, knownFiles, workspace, BUN_RUNTIME_CONDITIONS),
            resolveSpecifier(file, specifier, knownFiles, workspace, BUN_REQUIRE_CONDITIONS),
          ]);
      for (const candidate of candidates) {
        const owner = productsByFile.get(candidate);
        if (!owner || owner === "shared" || owner === product) continue;
        violations.push(
          violation({
            cwd,
            rule: "product-runtime-import",
            file,
            detail: candidate,
            module,
            message: `${product} 不能运行时依赖 ${owner} 的 ${posix(path.relative(cwd, candidate))}（import "${specifier}"）`,
            global: true,
          }),
        );
      }
    }
    if (!module || (policy.global.managedOnly && !module.managed)) continue;

    // 原因：split 对以换行结尾的文本会多出末尾空项，恰好 800 行的文件被报成 801 行；
    // 按换行数计算，与 `wc -l` 一致。
    const lines =
      source === "" ? 0 : source.split(/\r?\n/).length - (source.endsWith("\n") ? 1 : 0);
    if (lines > policy.global.maxFileLines && !isException(policy, "max-file-lines", file, cwd)) {
      violations.push(
        violation({
          cwd,
          rule: "max-file-lines",
          file,
          detail: String(lines),
          module,
          message: `文件 ${lines} 行，超过上限 ${policy.global.maxFileLines} 行`,
        }),
      );
    }
    if (path.basename(file).startsWith("contract.") && lines > policy.global.maxContractLines) {
      violations.push(
        violation({
          cwd,
          rule: "max-contract-lines",
          file,
          detail: String(lines),
          module,
          message: `契约 ${lines} 行，超过上限 ${policy.global.maxContractLines} 行`,
        }),
      );
    }
    const disableCount = source
      .split(/\r?\n/)
      .filter((line) => /(?:oxlint|eslint)-disable/.test(line)).length;
    if (disableCount > 0 && !isException(policy, "disable-count", file, cwd)) {
      violations.push(
        violation({
          cwd,
          rule: "disable-count",
          file,
          detail: String(disableCount),
          module,
          message: `文件包含 ${disableCount} 条 lint disable`,
        }),
      );
    }
    if (
      path.basename(file) === "contract.ts" &&
      countPublicMethods(source) > policy.global.maxPublicMethods
    ) {
      violations.push(
        violation({
          cwd,
          rule: "max-public-methods",
          file,
          detail: String(countPublicMethods(source)),
          module,
          message: `契约公开方法超过上限 ${policy.global.maxPublicMethods}`,
        }),
      );
    }
    const importerLayer = layerForFile(file, module);
    const layerOrder = module.layerOrder ?? [];
    for (const { specifier, typeOnly } of declarations) {
      if (
        importerLayer === "domain" &&
        !typeOnly &&
        /^(node:|fs$|path$|http$|https$|net$|child_process$|timers$|electron$|electron\/)/.test(
          specifier,
        )
      ) {
        violations.push(
          violation({
            cwd,
            rule: "domain-io",
            file,
            detail: specifier,
            module,
            message: "domain 层不能依赖 IO、进程、网络、定时器或 electron",
          }),
        );
      }
      const target = resolveImport(file, specifier, knownFiles, workspace);
      if (!target) continue;
      const targetModule = modulesByFile.get(target);
      if (targetModule?.id === module.id) {
        const targetLayer = layerForFile(target, module);
        if (
          importerLayer &&
          targetLayer &&
          layerOrder.includes(importerLayer) &&
          layerOrder.includes(targetLayer) &&
          layerOrder.indexOf(importerLayer) < layerOrder.indexOf(targetLayer)
        ) {
          violations.push(
            violation({
              cwd,
              rule: "layer-direction",
              file,
              detail: target,
              module,
              message: `层 ${importerLayer} 不能依赖更高层 ${targetLayer}`,
            }),
          );
        }
      }
      // 修复原因：首版以 module.id === "ui" 触发，而 ui 是 unmanaged 模块，规则从未执行；改为按层触发。
      if (
        (importerLayer === "ui" || module.id === "ui") &&
        /(?:^|\/)(repo|repos|repository|runtime|services?)(?:\/|$)/i.test(
          posix(path.relative(cwd, target)),
        )
      ) {
        violations.push(
          violation({
            cwd,
            rule: "ui-implementation-import",
            file,
            detail: target,
            module,
            message:
              "UI 层不能直接依赖 Repo、Runtime 或 Service 实现；通过本模块 contract/port 访问",
          }),
        );
      }
      if (!targetModule || targetModule.id === module.id) continue;
      const declaredRequires = manifestRequiresByModule.get(module.id) ?? module.requires;
      if (!declaredRequires.includes(targetModule.id)) {
        violations.push(
          violation({
            cwd,
            rule: "module-dependency",
            file,
            detail: target,
            module,
            message: `模块 ${module.id} 未声明依赖 ${targetModule.id}（import "${specifier}"）`,
          }),
        );
      }
      if (policy.global.forbidDeepImports && targetModule.publicEntrypoints.length > 0) {
        if (!publicEntrypointMatches(target, targetModule, cwd)) {
          violations.push(
            violation({
              cwd,
              rule: "deep-import",
              file,
              detail: target,
              module,
              message: `跨模块只能通过公开入口访问 ${posix(path.relative(cwd, target))}（import "${specifier}"）`,
            }),
          );
        }
      }
    }
    if (importerLayer === "domain" && /\b(fetch|setTimeout|setInterval)\s*\(/.test(source)) {
      violations.push(
        violation({
          cwd,
          rule: "domain-io",
          file,
          detail: "runtime-call",
          module,
          message: "domain 层不能依赖 IO、进程、网络或定时器",
        }),
      );
    }
  }

  violations.push(
    ...browserBoundaryViolations({ cwd, policy, workspace, files, declarationsByFile }),
  );

  if (policy.global.forbidCycles)
    violations.push(...cycleViolations(edges, policy, modulesByFile, cwd));

  if (changed) {
    const reverse = new Map(files.map((file) => [file, []]));
    for (const [from, targets] of edges)
      for (const target of targets) reverse.get(target)?.push(from);
    const queue = [...changed];
    while (queue.length > 0) {
      const current = queue.shift();
      for (const dependent of reverse.get(current) ?? []) {
        if (!changed.has(dependent)) {
          changed.add(dependent);
          queue.push(dependent);
        }
      }
    }
  }
  return changed
    ? violations.filter((item) => item.global || changed.has(path.resolve(cwd, item.file)))
    : violations;
}
