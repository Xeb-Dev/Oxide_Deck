/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DISTRIBUTION_CHANNEL?: "direct" | "store" | "msstore" | "playstore";
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
