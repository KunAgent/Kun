const sourceFile = /\b\w[\w.-]{0,200}\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|html|json|ya?ml|toml|md|py|rb|rs|go|java|kt|swift|php|sql|c|cpp|h|cs)\b/gi
const logLevel = /^(?:TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\s/
const logLine = /^\s*(?:>|\/\/|at\s+\S+\s*\(|\[?\d{4}-\d\d-\d\d|\[(?:trace|debug|info|warn(?:ing)?|error|fatal)\]|(?:trace|debug|info|warn(?:ing)?|error|fatal)\s*[:-]|(?:日志|错误)[:：])/i

/** Extract request prose for tool routing, excluding pasted code, logs and quoted examples. */
export function requestText(prompt: string): string {
  return prompt
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, ' ')
    .split(/\r?\n/)
    .filter(line => !logLine.test(line) && !logLevel.test(line.trimStart()))
    .join(' ')
    // Keep a quoted filename as a target, not the instructions in quoted examples.
    .replace(/`[^`]*`|"[^"]*"|“[^”]*”|「[^」]*」|\B'[^']*'/g, quote => quote.match(sourceFile) ? ' code ' : ' ')
    .replace(sourceFile, ' code ')
    .replace(/\s+/g, ' ')
    .trim()
}
