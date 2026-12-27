/** Same boundary at review and execution. Ignore logs, secrets, user data,
 * tool configuration and executable hooks even when the model requests them. */
export const watchSource = /\.(?:[cm]?[jt]sx?|css|less|scss|html?|vue|svelte|rs|go|py|java|swift|kt|cpp|c|h|md|txt)$/i
export const watchDocument = /\.(?:md|txt)$/i
export const privateFile = /(?:^|[/\\])(?:\.|node_modules(?:[/\\]|$))|(?:credential|secret|id_rsa|private[-_]?key|passwd|token)/i
// Evidence can include tests and documentation, but they are not implementation
// files. Do not let a review change the assertion, the runner or its configuration.
const protectedPath = /(?:^|[/\\._-])(?:tests?|specs?|__tests__|__mocks__|fixtures?|snapshots?|mocks?|e2e|config(?:uration)?|scripts?|tools?|build|dist|vendor|coverage|setup|migrations?|generated|hooks?)(?=[/\\._-]|$)|(?:^|[/\\])(?:jest|vite(?:st)?|playwright|webpack|rollup|babel|gulpfile|gruntfile|eslint|makefile|conftest|build|package)\b|\.d\.[cm]?ts$/i
export function watchImplementationPath(path: string) {
  return !!path && path.length <= 1024 && watchSource.test(path) && !watchDocument.test(path) &&
    !privateFile.test(path) && !protectedPath.test(path) && !/[:\p{Cc}]|(?:^|[/\\])(?:vendor|generated|migrations?|security|secrets?|infra|deploy|ci)(?:[/\\.]|$)/iu.test(path)
}
