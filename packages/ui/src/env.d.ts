/// <reference types="node" />

// 正式 UI 的 Vite 环境类型由本包持有。
interface ImportMetaEnv {
  readonly BASE_URL: string;
  readonly DEV: boolean;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
