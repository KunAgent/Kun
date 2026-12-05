# Kun runtime architecture

The Electron workbench, TUI, and external clients share the Kun HTTP/SSE protocol. The desktop
preload and Main process connect the workbench to `kun serve`, so UI releases and runtime protocol
changes can be validated independently. External agents enter through Kun's `DelegatedTurnRuntime`.
[Desktop transport](../src/main/runtime/kun-adapter.ts) · [Runtime composition](../kun/src/server/runtime-factory.ts) · [Harness interface](../kun/src/runtime/delegated-turn-runtime.ts)

## Process ownership and data

One Service Manager owns writes for each canonical data directory. This keeps simultaneous
application sessions from writing the same history and settings. On exit, the application closes
admission, drains its data consumers, and shuts down the Manager. Attached clients leave lifecycle
control with the owner.
[Desktop process tests](../src/main/runtime/desktop-process-stack.test.ts) · [Ownership tests](../kun/src/manager/app-session-reservation.test.ts) · [TUI](./kun-tui.en.md)

## Caching and client capabilities

A stable model prefix is shared by clients. The initiating surface and workspace go in per-turn
context. Discovery and execution use the initiating surface to check capabilities, so caching and
client-specific interaction can coexist.
[Prompt contract tests](../kun/src/prompt/kun-system-prompt.test.ts) · [Cache behavior](./kun-cache-optimization.en.md)

## Windowed context

With `agents.kun.contextCompaction.windowModeEnabled` enabled, models can switch windows and retrieve
persisted history as needed. Summary compaction is the default.
[Configuration](./KUN_CONFIG.md) · [Mode selection](../kun/src/loop/context-window-mode.ts)

## Related designs

[Graph orchestration](./graph-mode.en.md) · [External agents](./independent-agents.md) · [Extension architecture](./extensions/architecture.en.md) · [Standalone npm distribution](./kun-standalone-npm.md)
