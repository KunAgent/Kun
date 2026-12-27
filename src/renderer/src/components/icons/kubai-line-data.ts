// Copyright (c) 2026 Kubai087 and the Kubai Icons contributors (MIT License).
// Subset of kubai-icons (icons-line) used by the Kun main workbench chrome.

import rawData from './kubai-line-data.json'

export type KubaiLineLayer = {
  d: string
  key: string
  k?: string
  on?: string
  part?: string
  lit?: boolean
  tint?: boolean
  ghost?: boolean
  gap?: boolean
  occ?: boolean
  cap?: string
  sc?: number
  tf?: string
  vc?: number
  cutD?: string
  cut?: { d: string; w: number }
  clip?: Array<[string, string, string?]>
}

export type KubaiLineTintLayer = {
  d: string
  key: string
  k?: string
  tf?: string
}

export type KubaiLineSnapshot = {
  o: KubaiLineLayer[]
  f: KubaiLineLayer[]
  x?: KubaiLineTintLayer[]
  a?: KubaiLineTintLayer[]
}

export type KubaiLineFxSpec = {
  t: string
  on?: "all" | Array<string | string[]>
  by?: boolean
  stagger?: number
  amp?: number
  dir?: string
  delay?: number
  hz?: number
  z?: number
  deg?: number
  dip?: number
  ms?: number
  turns?: number
  R?: number
  step?: number
  mode?: string
  x?: number | number[]
  y?: number | number[]
  r?: number | number[]
  s?: number | number[]
  sx?: number | number[]
  sy?: number | number[]
  gx?: number | number[]
  gy?: number | number[]
  a?: number | number[]
  ghost?: boolean
  o?: [number, number]
  oBadge?: boolean
  at?: number[]
  edge?: [number, number]
  axis?: string
  x0?: number
  x1?: number
  y0?: number
  y1?: number
  hold?: number
  fill?: Partial<KubaiLineFxSpec>
}

export type KubaiLineDef = {
  name: string
  fx?: KubaiLineFxSpec | KubaiLineFxSpec[]
  w: Record<string, KubaiLineSnapshot>
}

export type KubaiLineIconName = "activity" | "app-window" | "arrow-up" | "bell" | "bell-ring" | "blocks" | "bot" | "briefcase" | "chart-bar" | "check-check" | "circle-help" | "clipboard-list" | "clock" | "cloud" | "code" | "columns" | "download" | "eye" | "file-diff" | "file-plus" | "file-text" | "files" | "focus" | "folder" | "folder-open" | "folder-plus" | "folders" | "gauge" | "git-branch" | "git-compare" | "git-fork" | "globe" | "hand" | "id-badge" | "layers" | "layout-grid" | "library" | "list-todo" | "lock-keyhole" | "lock-keyhole-open" | "mail" | "message-circle" | "message-square-plus" | "messages-square" | "mic" | "moon" | "panel-left-close" | "panel-right" | "panel-right-close" | "plus" | "puzzle" | "radio" | "rotate-cw" | "search" | "send" | "settings" | "shapes" | "shirt" | "signal" | "sliders" | "smartphone" | "sparkles" | "square-pen" | "sun" | "terminal" | "triangle-alert" | "workflow" | "zap"

export const KUBAI_LINE_DATA: Record<KubaiLineIconName, KubaiLineDef> =
  rawData as unknown as Record<KubaiLineIconName, KubaiLineDef>
