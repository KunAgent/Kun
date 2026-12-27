export type VersionStamp = { branch: string; head: string | null; tree: string }
export type WritingVersionRequest = { workspaceRoot: string } & (
  | { action: 'review'; paths: string[] }
  | { action: 'commit'; paths: string[]; stamp: VersionStamp; message: string }
  | { action: 'history'; path: string }
  | { action: 'show'; path: string; sha: string }
  | { action: 'fetch' | 'push'; branch: string; head: string; remote: string }
)
export type WritingVersionResult =
  | { ok: false; message: string }
  | { ok: true; type: 'review'; stamp: VersionStamp; diff: string }
  | { ok: true; type: 'history'; entries: { sha: string; subject: string; at: string }[] }
  | { ok: true; type: 'show'; diff: string; content: string | null }
  | { ok: true; type: 'done'; message: string }

export const writingPath = (path: string): boolean =>
  !/[\\:\p{Cc}]/u.test(path) && path.split('/').every((part) => !!part && !part.startsWith('.') && part !== 'node_modules') &&
  /\.(?:md|markdown|mdx|png|jpe?g|webp|avif|gif|svg|bmp)$/i.test(path)
