import { nativeRecord, operatorText } from "./omp-native-events.js";

/** OMP marks its own local command output as display-only, outside model context. */
export function nativeLocalCommandOutput(value: unknown) {
  const entry = nativeRecord(value);
  if (
    (entry?.role === "custom" || entry?.type === "custom_message") &&
    entry.customType === "slash-command-output" &&
    entry.display === true &&
    entry.excludeFromContext === true
  ) {
    return operatorText(entry.content);
  }
}

/** /session info also prints the native ID, title and CWD. Project only its public mode fields. */
export function publicChildCommandOutput(output: string) {
  const lines = output.split(/\r?\n/u);
  if (
    !lines[0]?.startsWith("Session: ") ||
    !lines[1]?.startsWith("Title: ") ||
    !lines[2]?.startsWith("CWD: ")
  )
    return "";
  return lines
    .slice(3)
    .filter((line) =>
      /^(?:Fast tier: (?:off|Ultrafast|Fast \(priority\))|Slow mode: (?:off|flex tier|low priority at the Claude session limit)|Computer use: (?:enabled|disabled)|Computer prelude: (?:active|inactive))$/u.test(
        line,
      ),
    )
    .join("\n");
}
