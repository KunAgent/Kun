// Node-based composer tests use react-test-renderer without a browser document.
export function createComposerTestDocument() {
  return Object.assign(new EventTarget(), {
    activeElement: null,
    body: {},
    visibilityState: 'visible',
    hasFocus: () => true
  })
}
