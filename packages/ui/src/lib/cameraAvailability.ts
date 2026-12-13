/**
 * 「拍照」入口只在实际存在摄像头设备时开放。
 * 探测不申请权限、不打开选择器；没有 videoinput 时用图片选择器冒充拍照会误导用户。
 */
export function hasVideoInput(devices: readonly MediaDeviceInfo[]): boolean {
  return devices.some((device) => device.kind === "videoinput");
}

export async function detectCameraAvailability(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices) return false;
  if (typeof navigator.mediaDevices.enumerateDevices !== "function") return false;
  try {
    return hasVideoInput(await navigator.mediaDevices.enumerateDevices());
  } catch {
    return false;
  }
}
