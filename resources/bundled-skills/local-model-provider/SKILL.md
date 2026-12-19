# Local Model Provider Extension

Copyright (c) 2026 KunAgent. Licensed under the MIT License.

## Purpose

Create, update, and self-test a user-owned local Kun extension package under the current workspace's `local-providers/<slug>/` directory so the user can connect a custom model endpoint or local gateway and manage it in **Settings -> Model Providers -> Local Extensions**.

## Reference

Before writing `kun-extension.json` or `extension.mjs`, load `references/provider-extension-guide.md` with `load_skill_asset` for the exact manifest schema, permissions, `ModelProviderAdapter` contract, and zero-build ESM template.

## Workflow

1. **Clarify the target provider from the user's description**:
   - Extract or confirm: display name, slug (`[a-z][a-z0-9-]*`), base URL / endpoint path(s), wire format (OpenAI Chat Completions, Anthropic Messages, or custom JSON/SSE), model list (static or dynamic discovery endpoint), and authentication mode (`api-key`, `oauth2-pkce`, `device-code`, or custom local token/header flow).
   - If the user's composer context includes an existing local extension (`mode: edit`, `extensionId`, or directory name), inspect and edit that existing directory instead of creating a duplicate.
2. **Choose the directory under the default workspace**:
   - Write new providers to `local-providers/<slug>/` relative to the current workspace root (default `~/.kun/default_workspace/local-providers/<slug>/`).
   - Prefer a **zero-build pure ESM package** (`kun-extension.json` + `extension.mjs`) with no external npm install required unless the user specifically needs a dependency.
3. **Author `kun-extension.json` and `extension.mjs`**:
   - Use publisher `"local"` (never reserved publishers `builtin`, `kun`, `openai`, `system`), `manifestVersion: 1`, `apiVersion: "1.5.0"`, `stateSchemaVersion: 1`, `main: "extension.mjs"`.
   - Declare exact `activationEvents` (`onProvider:<id>` and `onAuthentication:<authId>` if authentication is declared), `contributes.modelProviders`, `contributes.authentication`, and minimal required `permissions`:
     - `providers.register`
     - `accounts.read`
     - `accounts.use:<providerId>`
     - `accounts.manage:<providerId>`
     - `network:<hostname>` for each remote host accessed
   - Ensure the `declaration` object passed to `context.modelProviders.registerProvider(declaration, adapter)` matches `contributes.modelProviders[0]` in `kun-extension.json` **field-for-field**.
   - Implement `probe`, `listModels`, `async *stream`, and `cancel` cleanly, emitting strictly increasing `sequence` numbers (`0, 1, 2, ...`) and always terminating `stream` with either `completed` or `error`.
4. **Verify before finishing**:
   - Run a local Node verification command (`node --input-type=module -e ...`) that:
     - Validates `kun-extension.json` is valid JSON with all required fields and matching `activationEvents` / `permissions`.
     - Imports `extension.mjs` and calls `activate(mockContext)` to verify `registerProvider` is called without syntax or runtime errors.
     - Exercises response/SSE parsing and tool-call chunk mapping with a synthetic sample payload.
   - If the user provided a reachable local endpoint and asked to verify connectivity, test `probe` / `listModels` against it without leaking secrets in logs.

## Security & Scope Boundaries

- **Never hardcode user API keys, passwords, cookies, or access tokens** in `kun-extension.json`, `extension.mjs`, or test scripts. Use Kun's protected Account Broker (`context.authentication.authenticatedFetch` or `revealSecret`) or clearly scoped local configuration.
- Keep everything strictly local to the user's machine; do not publish packages or upload credentials externally.
- Never bypass Kun's protected installation or permission review flow.

## Delivery

After verification passes, report clearly in the user's language:
1. Created/updated directory path (`local-providers/<slug>/`) and files.
2. Configured models, endpoint(s), and required permissions/hosts.
3. Exact next step in Kun: open **Settings -> Model Providers**, find the package under **Local Extensions** (it is auto-detected from `local-providers/`), click **Install** (or **Reload** if updating), add/connect an account if needed, and save the model binding so it appears in the main chat model picker.
