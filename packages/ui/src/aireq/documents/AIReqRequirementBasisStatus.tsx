import { useRef, useState } from "react";
import { createUuid } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import type { AIReqRequirementBasis } from "../contract.js";
import { useAIReqDataSource } from "../data-source.js";
import { displayEmployeeNumber } from "../identity.js";

export function AIReqRequirementBasisStatus({
  basis,
  history,
  canAcknowledge,
  projectId,
  irId,
  reload,
}: {
  basis?: AIReqRequirementBasis;
  history: boolean;
  canAcknowledge: boolean;
  projectId: string;
  irId: string;
  reload(): Promise<void>;
}) {
  const source = useAIReqDataSource();
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const flight = useRef(false);
  const label = history
    ? (zh ? "定版采用的需求依据" : "Requirements basis at confirmation")
    : (zh ? "当前需求依据" : "Current requirements basis");
  const pendingReview = !history && basis?.landed && basis.requiresAcknowledgement;
  const canSubmit = pendingReview && canAcknowledge;

  async function acknowledge() {
    if (!canSubmit || !basis || flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await source.acknowledgeBasis({ projectId, irId, basisId: basis.id, operationId: createUuid() });
    } catch (cause) {
      setError(formatUserFacingError(cause, zh
        ? "核对结果未确认，请检查当前依据后再操作。"
        : "Acknowledgement was not confirmed. Check the current basis before trying again."));
    } finally {
      await reload();
      flight.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-label={label} className="space-y-1 text-ui-caption text-foreground-subtle">
      <p role="status" className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-medium text-foreground">{label}{basis && ` V${basis.version}`}</span>
        {!basis ? (
          <span>{history
            ? (zh ? "未记录需求依据" : "No basis recorded")
            : (zh ? "尚无正式需求正文，仅可查阅已有材料。" : "No confirmed requirements. Existing materials are read-only.")}</span>
        ) : !basis.landed && !history ? (
          <span>{zh ? "正文待落地；已有正文不能作为当前依据。" : "Delivery pending. Existing text is not the current basis."}</span>
        ) : pendingReview ? (
          <span>{zh ? "需求已变化，须由开发核对后才可定版。" : "Requirements changed. A developer must review them before confirmation."}</span>
        ) : (
          <span>{zh ? "正式需求正文只读" : "Confirmed requirements are read-only"}</span>
        )}
        {/* 新记录已是确认时的实际工号，displayEmployeeNumber 对工号原样返回，仅兼容旧账号记录。 */}
        {basis?.acknowledgedBy && (
          <span>{zh ? "核对人" : "Reviewed by"} {displayEmployeeNumber(basis.acknowledgedBy)}</span>
        )}
        {basis?.acknowledgedAt !== undefined && (
          <time dateTime={new Date(basis.acknowledgedAt).toISOString()} title={zh ? "北京时间" : "Beijing time"}>
            {new Date(basis.acknowledgedAt).toLocaleString(locale, { timeZone: "Asia/Shanghai" })}
          </time>
        )}
      </p>
      {canSubmit && basis && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void acknowledge()}>
          {busy ? (zh ? "正在记录核对…" : "Recording acknowledgement…")
            : (zh ? `确认已核对需求 V${basis.version}` : `Acknowledge requirements V${basis.version}`)}
        </Button>
      )}
      {error && pendingReview && <p role="alert" className="text-destructive wrap-anywhere">{error}</p>}
    </section>
  );
}
