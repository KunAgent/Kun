# Contributing to the Kun runtime

Kun uses ports for models, tools, clocks, and storage. In-memory adapters help test turn and event
ordering. For recovery and compatibility, a temporary data directory can exercise the same
HTTP/SSE endpoints with real reads and replay.
[Runtime architecture](./kun-architecture.en.md) · [HTTP tests](../kun/tests/http-server.test.ts) · [Event recording tests](../kun/tests/runtime-event-recorder.test.ts)

Schemas define the external protocol and its types. Desktop clients share contracts across the
renderer, preload, and Main. Runtime configuration is projected from durable settings. Settings
retain references users can repair after a connection or model disappears.
[Protocol schemas](../kun/src/contracts/) · [Route projection test](../src/main/runtime/kun-runtime-model-config.route-pools.test.ts)

[Local development](./DEVELOPMENT.en.md) · [Contribution workflow](./CONTRIBUTING.en.md) · [Runtime CLI](../kun/README.md) · [Standalone npm distribution](./kun-standalone-npm.md)
