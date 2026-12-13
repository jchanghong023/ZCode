import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";

function cameraErrorMessage(cause: unknown): string {
  const name = cause instanceof Error ? cause.name : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError")
    return "相机权限被拒绝，请允许后重试。";
  if (name === "NotFoundError" || name === "DevicesNotFoundError")
    return "没有可用的相机，无法拍照。";
  return "无法打开相机，请重试。";
}

export interface CameraCaptureDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCapture: (file: File) => void;
}

/**
 * 电脑端的真实拍照入口：getUserMedia 预览，拍摄生成 PNG 加入当前草稿，取消或关闭立即释放流。
 * 不复用 accept="image/*" 的文件选择器，避免无相机时把选图冒充拍照。
 */
export function CameraCaptureDialog({ open, onOpenChange, onCapture }: CameraCaptureDialogProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    let stream: MediaStream | null = null;
    setReady(false);
    setError(null);
    const media = navigator.mediaDevices;
    if (!media?.getUserMedia) {
      setError("当前浏览器不支持相机预览。");
      return;
    }
    void media
      .getUserMedia({ video: true, audio: false })
      .then((granted) => {
        if (!alive) {
          granted.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = granted;
        if (videoRef.current) {
          videoRef.current.srcObject = granted;
          void videoRef.current.play().catch(() => undefined);
        }
      })
      .catch((cause: unknown) => {
        if (alive) setError(cameraErrorMessage(cause));
      });
    return () => {
      alive = false;
      stream?.getTracks().forEach((track) => track.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [open]);

  const bindVideo = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    if (node?.srcObject) void node.play().catch(() => undefined);
    setReady(Boolean(node && node.videoWidth > 0));
  }, []);

  const capture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) {
        setError("拍摄失败，请重试。");
        return;
      }
      onCapture(new File([blob], `camera-${Date.now()}.png`, { type: "image/png" }));
      onOpenChange(false);
    }, "image/png");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-label="拍照" aria-describedby={undefined}>
        <DialogTitle>拍照</DialogTitle>
        <video
          ref={bindVideo}
          autoPlay
          muted
          playsInline
          aria-label="相机预览"
          className="max-h-[60vh] w-full rounded-md bg-black"
          onLoadedMetadata={(event) => setReady(event.currentTarget.videoWidth > 0)}
        />
        {error ? (
          <p role="alert" className="text-ui-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={capture} disabled={!ready}>
            拍摄
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
