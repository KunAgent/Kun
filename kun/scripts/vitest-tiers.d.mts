export declare const KUN_ISOLATION_PATTERN: RegExp
export declare const KUN_ALWAYS_ISOLATED: Set<string>
export declare function needsKunIsolation(relPath: string, source: string): boolean
export declare function classifyKunTestFiles(
  rootDir: string,
  cachePath: string | null,
  excludedFiles?: string[]
): { shared: string[]; isolated: string[] }
