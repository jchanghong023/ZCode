import { createContext, useContext, useState } from "react";
import { User } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar.js";
import { cn } from "@/components/lib/utils.js";
import { AIREQ_EMPLOYEE_NUMBER_PATTERN } from "./contract.js";
import { displayEmployeeNumber } from "./identity.js";

export const EmployeeAvatarTemplate = createContext<string | undefined>(undefined);

export function AIReqEmployeeAvatar({
  employeeNumber,
  size = "sm",
}: {
  employeeNumber?: string;
  size?: "sm" | "default";
}) {
  const template = useContext(EmployeeAvatarTemplate);
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const src =
    template?.startsWith("https://") &&
    template.includes("{工号}") &&
    employeeNumber &&
    employeeNumber !== "00000000" &&
    AIREQ_EMPLOYEE_NUMBER_PATTERN.test(employeeNumber)
      ? template.replace("{工号}", encodeURIComponent(employeeNumber))
      : undefined;
  const loaded = !!src && src === loadedSrc;
  return (
    <Avatar aria-hidden="true" size={size}>
      {!loaded && (
        <AvatarFallback className="bg-background text-foreground-subtle">
          <User className={size === "sm" ? "size-3.5" : "size-4"} />
        </AvatarFallback>
      )}
      {src && (
        <img
          alt=""
          data-slot="avatar-image"
          referrerPolicy="no-referrer"
          loading={size === "sm" ? "lazy" : "eager"}
          decoding="async"
          src={src}
          className={cn(
            "absolute inset-0 size-full rounded-full object-cover",
            !loaded && "invisible",
          )}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setLoadedSrc(undefined)}
        />
      )}
    </Avatar>
  );
}

export function AIReqPersonLabel({ value }: { value?: string }) {
  const text = value?.trim();
  if (!text || text === "—") return "—";
  // 云龙人员字段可能同时含姓名和账号，头像只使用可识别的尾部工号。
  const suffix = /(?:^|\s)([a-z0-9]+)$/i.exec(text)?.[1];
  const employeeNumber = suffix && displayEmployeeNumber(suffix);
  const label = suffix && employeeNumber ? text.slice(0, -suffix.length) + employeeNumber : text;
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 align-middle" title={label}>
      <AIReqEmployeeAvatar employeeNumber={employeeNumber} />
      <span className="min-w-0 wrap-anywhere">{label}</span>
    </span>
  );
}
