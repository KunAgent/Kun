export type DesignModelPickResult =
  | { ok: true; path: string; name: string }
  | { ok: false; cancelled?: boolean; message: string }

export type DesignModelReadResult =
  | { ok: true; bytes: ArrayBuffer }
  | { ok: false; message: string }

export const DESIGN_MODEL_PATH_PATTERN = /^\.kun\/design-models\/[0-9a-f]{32}\.(glb|gltf|obj|stl)$/
