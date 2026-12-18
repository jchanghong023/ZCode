import { useId, useRef, useState, type FormEvent } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { toast } from "@/components/ui/toast.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { AIREQ_ALLOWLIST_UPLOAD_LIMIT, type AIReqProjectRole } from "../contract.js";
import { useAIReqDataSource } from "../data-source.js";

export function AIReqRoleImportDialog({
  projectId,
  projectName,
  role,
  title,
  zh,
  disabled,
  busy,
  onBusyChange,
}: {
  projectId?: string;
  projectName?: string;
  role: AIReqProjectRole;
  title: string;
  zh: boolean;
  disabled: boolean;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const source = useAIReqDataSource();
  const fileId = useId();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const label = zh ? `导入${title}` : `Import ${title.toLowerCase()}`;

  function close() {
    setOpen(false);
    setFile(undefined);
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectId || !file || disabled || inFlight.current) return;
    if (!/\.xlsx$/i.test(file.name) || file.size < 1 || file.size > AIREQ_ALLOWLIST_UPLOAD_LIMIT) {
      setError(zh ? "请选择不超过 4 MiB 的 XLSX 文件。" : "Choose an XLSX file up to 4 MiB.");
      return;
    }
    inFlight.current = true;
    onBusyChange(true);
    setError("");
    try {
      const { added, skipped } = await source.importProjectRoleMembers(
        projectId,
        role,
        new Uint8Array(await file.arrayBuffer()),
      );
      close();
      toast(
        zh
          ? `${title}已新增 ${added} 人，跳过已在名单中的 ${skipped} 人。`
          : `${title}: ${added} added, ${skipped} already in the list.`,
        { variant: "success" },
      );
    } catch (cause) {
      setError(formatUserFacingError(cause, zh ? "名单导入失败。" : "Could not import members."));
    } finally {
      inFlight.current = false;
      onBusyChange(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (inFlight.current) return;
        if (next) setOpen(true);
        else close();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" aria-label={label} disabled={disabled}>
          <Upload aria-hidden="true" className="size-4" />
          {zh ? "导入" : "Import"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {zh
              ? `为「${projectName}」选择与系统白名单同格式的 XLSX。仅添加已在系统白名单中的人员。`
              : `Choose an XLSX in the system allowlist format for ${projectName}. Members must already be on the system allowlist.`}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={fileId}>{zh ? "成员表文件" : "Member spreadsheet"}</Label>
            <Input
              id={fileId}
              type="file"
              accept=".xlsx"
              disabled={busy}
              onChange={(event) => {
                setFile(event.currentTarget.files?.[0]);
                setError("");
              }}
            />
          </div>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              {zh ? "取消" : "Cancel"}
            </Button>
            <Button type="submit" disabled={disabled || !file}>
              {busy ? (zh ? "正在导入…" : "Importing…") : zh ? "确认导入" : "Import members"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
