import { spawnSync } from "node:child_process";

function checkedSpawn(command, args, options) {
  const result = spawnSync(command, args, options);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.signal ?? result.status})`);
  }
  return result;
}

export function runCommand(command, args, options = {}) {
  return checkedSpawn(command, args, { stdio: "inherit", ...options });
}

export function runCommandAndReadStdout(command, args, options = {}) {
  // 版本探测只消费标准输出；将错误直接传给终端，避免非零退出时吞掉失败原因。
  return checkedSpawn(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  }).stdout;
}
