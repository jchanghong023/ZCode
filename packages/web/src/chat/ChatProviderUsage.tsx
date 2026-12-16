import type { ProviderUsageView } from "@zcode/client/agent";
import { Gauge, RefreshCw, X } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@zcode/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@zcode/ui/web-chat-view";
import type { AgentConnection } from "./useAgentConnection.js";

type ModelService = AgentConnection["models"];
type Account = ProviderUsageView["accounts"][number];
type Limit = Account["limits"][number];
type UsageState = {
  owner: ModelService;
  result?: ProviderUsageView;
  request?: Promise<ProviderUsageView>;
  failed?: true;
};

const number = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 15 });
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const statusLabel = {
  ok: "",
  unsupported: "不支持查询额度",
  unavailable: "暂无额度报告",
  failed: "查询失败",
};

function UsageTime({ value }: { value: number }) {
  return <time dateTime={new Date(value).toISOString()}>{dateTime.format(value)}</time>;
}

function UsageLimit({ limit }: { limit: Limit }) {
  const labelId = useId();
  const { remaining, remainingFraction, unit, resetsAt } = limit;
  return (
    <li className="provider-usage-limit">
      <div className="provider-usage-window">
        <span id={labelId}>{limit.label}</span>
        {limit.shared && <span className="provider-usage-meta">共享额度</span>}
        {(remaining === 0 || remainingFraction === 0) && (
          <span className="provider-usage-meta">已耗尽</span>
        )}
      </div>
      <div className="provider-usage-amount">
        {remaining !== undefined && (
          <span>
            剩余 {number.format(remaining)} {unit}
          </span>
        )}
        {limit.limit !== undefined && (
          <span>
            总额度 {number.format(limit.limit)} {unit}
          </span>
        )}
        {remainingFraction !== undefined && (
          <span className="provider-usage-percent">
            剩余{" "}
            {remainingFraction > 0 && remainingFraction < 0.001
              ? "<0.1%"
              : percent.format(remainingFraction)}
          </span>
        )}
        {remaining === undefined && remainingFraction === undefined && (
          <span className="provider-usage-meta">剩余量未知</span>
        )}
      </div>
      {remainingFraction !== undefined && (
        <progress aria-labelledby={labelId} max={1} value={remainingFraction} />
      )}
      {resetsAt !== undefined && (
        <p className="provider-usage-meta">
          重置时间：<UsageTime value={resetsAt} />
        </p>
      )}
    </li>
  );
}

function UsageAccount({ account }: { account: Account }) {
  return (
    <li className="provider-usage-account">
      <h3>
        {account.provider} <span>{account.account}</span>
      </h3>
      {account.status !== "ok" && (
        <p className="provider-usage-meta">{statusLabel[account.status]}</p>
      )}
      {account.fetchedAt !== undefined && (
        <p className="provider-usage-meta">
          查询时间：<UsageTime value={account.fetchedAt} />
        </p>
      )}
      {account.limits.length > 0 && (
        <ul className="provider-usage-limits">
          {account.limits.map((limit, index) => (
            <UsageLimit key={`${limit.label}:${index}`} limit={limit} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function ChatProviderUsage({
  models,
  compact,
}: {
  models: ModelService | undefined;
  compact: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<UsageState>();
  // 服务代理随连接变化，刷新中的旧报告不能覆盖新连接，也不能继续显示。
  const usage = state?.owner === models ? state : undefined;
  const result = usage?.result;
  let notice = "";
  if (!models) notice = "连接服务器后可查看额度。";
  else if (usage?.request) notice = result ? "正在刷新额度，仍显示上次结果。" : "正在读取额度…";
  else if (usage?.failed) notice = result ? "额度刷新失败，仍显示上次结果。" : "无法读取额度，请重试。";
  else if (!result) notice = "点击刷新查看当前服务器额度。";
  else if (!result.accounts.length) notice = "当前服务器未配置提供商账号。";

  function refresh() {
    if (!models || usage?.request) return;
    const request = models.getProviderUsage();
    setState({ owner: models, result, request });
    void request.then(
      (next) =>
        setState((current) =>
          current?.request === request ? { owner: models, result: next } : current,
        ),
      () =>
        setState((current) =>
          current?.request === request ? { owner: models, result, failed: true } : current,
        ),
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refresh();
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" className="provider-usage-trigger">
          <Gauge aria-hidden="true" />
          提供商额度
        </Button>
      </DialogTrigger>
      <DialogContent
        className="provider-usage-dialog"
        data-compact={compact || undefined}
        showCloseButton={false}
      >
        <header className="provider-usage-header">
          <DialogTitle>提供商额度</DialogTitle>
          <DialogClose asChild>
            <Button type="button" size="icon" variant="ghost" aria-label="关闭提供商额度">
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
          <DialogDescription className="provider-usage-meta">
            当前服务器上配置的提供商账号额度。
          </DialogDescription>
        </header>
        <div className="provider-usage-body">
          <p className="provider-usage-meta" role="status">{notice}</p>
          {result && result.accounts.length > 0 && (
            <ul className="provider-usage-accounts" aria-label="提供商账号">
              {result.accounts.map((account) => (
                <UsageAccount
                  key={JSON.stringify([account.provider, account.account])}
                  account={account}
                />
              ))}
            </ul>
          )}
        </div>
        <footer className="provider-usage-actions">
          <Button
            type="button"
            variant="outline"
            aria-disabled={!models || !!usage?.request}
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" />
            刷新额度
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
