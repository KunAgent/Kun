import type { Plugin } from 'vite'

export declare const GUI_ISOLATION_PATTERN: RegExp
export declare const GUI_ALWAYS_ISOLATED: Set<string>
export declare function classifyGuiTestFiles(
  rootDir: string,
  cachePath: string | null,
  excludedFiles?: string[]
): {
  nodeShared: string[]
  nodeIsolated: string[]
  jsdomShared: string[]
  jsdomIsolated: string[]
}
export declare function buildLucideExportMap(barrelSource: string): Map<string, string>
export declare function rewriteLucideImports(code: string, exportMap: Map<string, string>): string | null
export declare function lucideDirectImportPlugin(rootDir: string): Plugin
