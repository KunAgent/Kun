<p align="center">
  <img src="src/asset/img/kun.png" width="72" alt="Kun blue K mark">
</p>

<h1 align="center">Kun</h1>

<p align="center">
  A local-first AI workbench for code, documents, notebooks, and multi-Agent work.
</p>

<p align="center">
  <a href="https://github.com/KunAgent/Kun/releases">Download</a>
  &nbsp;·&nbsp;
  <a href="https://www.kun-agent.com/docs">Docs</a>
  &nbsp;·&nbsp;
  <a href="./release/release-v0.4.10.md">Changelog (0.4.10)</a>
  &nbsp;·&nbsp;
  <a href="./SECURITY.md">Security</a>
  &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">中文</a>
</p>

<p align="center">
  <a href="https://github.com/KunAgent/Kun/releases"><img src="https://img.shields.io/github/v/release/KunAgent/Kun?label=release" alt="Latest Kun GitHub release"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey" alt="Supports macOS, Windows, and Linux">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20NC%201.0-blue" alt="Kun uses the PolyForm Noncommercial 1.0.0 license"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/hero-dark.en.webp">
    <img src="./docs/assets/readme/hero-light.en.webp" width="100%" alt="Kun, a local-first AI workbench: the desktop Code view, the terminal TUI, and the mascot">
  </picture>
</p>

## Why Kun

Kun is a cross-platform desktop app backed by a single local HTTP/SSE runtime (`kun serve`). Instead of splitting coding, writing, papers, GPU notebooks, remote control, and Agent chats across separate tools, every surface shares the same threads, approvals, memory, model setup, and cache-first runtime on your machine.

<table>
  <tr>
    <td><a href="docs/DESIGN_MODE.md"><img src="./docs/assets/readme/feature-code.en.png" width="420" alt="Code: projects, terminal, Git and diffs in one place; the Design canvas carries prototypes into code"></a></td>
    <td><a href="docs/paper-evidence-workspace.md"><img src="./docs/assets/readme/feature-work.en.png" width="420" alt="Work: documents, papers and sources in one workspace"></a></td>
  </tr>
  <tr>
    <td><a href="docs/code-agent-chats-and-rooms.md"><img src="./docs/assets/readme/feature-agents.en.png" width="420" alt="Agent chats: one-on-one or group chats with personal Agents, Codex, Claude Code and OpenCode"></a></td>
    <td><a href="docs/provider-configuration-and-gateway.md"><img src="./docs/assets/readme/feature-models.en.png" width="420" alt="Models and gateway: connect any compatible provider and reuse it through the local gateway"></a></td>
  </tr>
</table>

## Core workspaces

- **Code & Design**: Single- or multi-folder projects with integrated terminal, Git worktrees, diffs, change inspection, and encoding-aware text preview. Iterate on multi-screen UI layouts on the live **Design canvas**—with bounded previews and thumbnails—before handing the approved direction to an Agent to build. Mount a Work workspace as a read-only structural knowledge base inside any Code thread, and preview live browser sessions in a dockable floating window that pauses the AI whenever you take over.
  - Open an HTTPS site in the desktop sidebar browser and click the **key icon** beside the address bar. On macOS, choose a local browser profile such as Chrome or Arc. You may see a Keychain prompt. All desktop platforms also accept your own cookie JSON or Netscape `cookies.txt` export up to 2 MB. Kun imports cookies that apply to the current host and reloads the page. The sidebar shares sign-ins across workspaces and keeps them separate from temporary Agent sessions. Use the same menu to clear the site’s cookies in Kun.
- **Work, Papers & LaTeX**: Organize sessions, Markdown, code, and Office files (`.docx`, `.xlsx`, `.pptx`) in tabs and split panes—rewrite, expand, or quote selected text, edit spreadsheets, or ask Kun to analyze selected cells. An integrated **paper library** opens each PDF in its own tab with a scoped assistant, citation jump-back, and draft-first quotes. Create or import **LaTeX paper projects** (Source, Split, and PDF views) with local `latexmk` or an on-demand checksum-verified TinyTeX toolchain, two-way SyncTeX, library `\cite` completion, and staged edits reviewed before compiling.
- **Notebooks & Colab training**: Open the dedicated **Notebook** space to create, import, or resume `.ipynb` files on Google Colab GPU/TPU runtimes (including high-memory accelerators where eligible) or local and remote Jupyter servers—run cells, inspect kernel variables, forward ports, upload folders, mount Google Drive at `/content/drive` for persistence, and work alongside the Notebook Assistant. In Code, monitor multi-account `google-colab-cli` training jobs (managed in an isolated virtualenv) with logs, metrics, GPU/VRAM/system trends, pre-launch approval, idle auto-stop, and low-CU alerts.
- **Agent chats & orchestration**: Hold one-on-one or group chats in Code with persistent personal Agents and external coding Agents. Switch ready Agents directly from the model picker (with handoff notices on compatible threads), tune reasoning effort with a dedicated slider, reference individual tasks or workers from the composer's activity capsule, and inspect shared room approvals or single-turn runs. Turn on **Autopilot** to delegate work into isolated workspaces tracked in a **Topic Brief**—changes merge locally only after checks and review pass, and are never pushed automatically. For complex turns inside Kun's native runtime, per-turn **Graph Mode** compiles work into a validated execution graph.
- **Models, subscriptions & local gateway**: Bring your own API keys, subscriptions, or local models—covering DeepSeek (including native web search/fetch and ASR/TTS), OpenAI, Anthropic, Gemini, Kimi, GLM, Qwen, MiniMax, xAI, OpenRouter, Amazon Bedrock, Azure OpenAI, Ollama, LM Studio, and dozens more presets, alongside subscription discovery and quota tracking in the composer and per-Agent usage views. Reuse the same provider configuration from other tools through the built-in local model gateway.

<details>
<summary>Supported external Agents &amp; shared runtime tools</summary>

Kun treats both its built-in loop and external engines as first-class participants through `DelegatedTurnRuntime`:

- **First-class engines**: Kun, Claude Code, Codex, Cursor, Antigravity (ACP), OpenCode, Devin, and Pi.
- **Additional ACP &amp; terminal CLIs**: Built-in detection for GitHub Copilot CLI, Cline CLI, Kimi Code, MiniMax Code, Goose, Factory Droid, Grok Build, Qoder CLI, MiMo Code, Hermes Agent, and terminal-hosted CLIs, plus custom ACP or terminal Agents.
- **Shared `kun-tools` MCP bridge**: Compatible external Agents can access turn-scoped Kun capabilities—such as budgeted repository lookup (`fast_context`), editable Excalidraw whiteboards, UI design boards, inline interactive widgets, MCP servers, Skills, memory, and delegation—always bound by the active turn's approval and sandbox grants.

</details>

## More built into the workbench

| Area | What's included |
| --- | --- |
| **Canvas, widgets &amp; artifacts** | Ask Kun for governed **reports, charts, and diagrams** saved to a thumbnail-indexed artifacts library; co-edit saved **Excalidraw whiteboard** boards (exportable to `.excalidraw`); prototype components inline; or install **interactive HTML widgets** as standalone desktop mini-apps with local state and confirmation-gated follow-ups back to the source thread. |
| **Daily notes &amp; desktop to-dos** | Open a standalone window (`Cmd+Shift+D` on macOS, `Ctrl+Shift+D` elsewhere) or dock it beside Code and Work. Stored daily as plain local Markdown with lists, groups, tags, attachments, Today / Next 7 days / Inbox filters, List / Quadrant / Calendar views, unfinished-task rollover, optional conflict-aware cloud sync, and direct handoff or progress sync with Agent sessions. |
| **Phone &amp; remote desktop** | One remote-access switch manages paired phones, browser access, and **built-in computer-to-computer remote desktop** (separate host/controller controls across macOS, Windows x64, and Linux). Phones can connect **without signing in** over LAN, Tailscale, or your own tunnel via single-use 5-minute pairing codes that bypass the official relay. Scope grants per device (view-only vs. control), optionally enable manual macOS lock-screen unlock via one-time encrypted challenge, and send HTML project files to paired phones for offline reading. |
| **Connections, IM &amp; automation** | Connect optional **GitHub App** and **Gmail** integrations, or bind a private personal Agent to **Feishu / Lark** or **WeChat** using official QR flows (no public inbound server needed). Extend Kun with project- or user-scoped **MCP servers and Skills** (plus a bundled skill pack), visual **Workflows &amp; Loops**, **searchable bulk-managed scheduled tasks**, runtime **Hooks**, and the **Extension platform** (including lightweight read-only native mobile views). |
| **Voice &amp; desktop companions** | Dictate with local Whisper or provider speech-to-text and listen with on-demand local `sanoTTS` read-aloud or provider TTS. Optionally wake a **desktop companion** (Xiao Kun, iKun, Whale Girl, or Kuro the procedural black cat) under **Settings → Pets** for quick chats, voice input, task bubbles, friend visits, and KuroCat / Codex pet imports. Companions are hidden by default and only react to coarse activity states—never reading typed text or audio. |

## A quick look

<table>
  <tr>
    <td align="center"><img src="./docs/assets/readme/code-mode-overview.webp" alt="Code view: projects, task entry, and composer"><br><b>Code</b> · projects, tasks, diffs, and Agent chats</td>
    <td align="center"><img src="./docs/assets/readme/work-mode-overview.en.webp" alt="Work view: file tree, documents, and the Work assistant"><br><b>Work</b> · documents, papers, LaTeX, and spreadsheets</td>
  </tr>
</table>

## Local-first by design

- **Your data stays on your machine.** Threads, turns, approvals, usage, and daily notes live locally (append-only JSONL logs and local Markdown), with one Service Manager owning writes per data directory. With cloud models, only the context for the active request leaves for the provider you chose.
- **Explicit approval &amp; scoped trust.** Tool calls, workspace roots, remote desktop grants, and launcher installs ask for permission first. Memory records, group chats, and IM text replies never widen permissions.
- **Inspectable long-term memory.** Threads and durable memory stay separated with provenance metadata. Inspect, edit, or delete saved memories inside a personal Agent's info panel; memory consolidation proposes merges for review rather than overwriting records silently.
- **Cache-first runtime shared by GUI &amp; TUI.** An immutable prompt prefix, bounded caches, and summary or windowed compaction focus tokens on real work. The desktop workbench and inline terminal TUI attach to the same `kun serve` instance so sessions, plans, and approvals stay in sync.

## Get started

1. **Install.** Download the package for your platform from [GitHub Releases](https://github.com/KunAgent/Kun/releases).
2. **Connect a model or Agent.** Enter an API key, sign in to an existing subscription, point at a local server such as Ollama, or pick an external coding Agent already installed on your machine. See the [provider guide](docs/model-provider-presets.md).
3. **Start a concrete task.** Open one or more project folders in **Code**, drop documents or papers into **Work**, or open **Notebook** for Colab and Jupyter.

| Platform | Package | Architecture |
| --- | --- | --- |
| macOS | `.dmg` / `.zip` | Apple Silicon (`arm64`) / Intel (`x64`) |
| Windows | `.exe` | `x64` |
| Linux | `.AppImage` / `.deb` | `x64` / `arm64` |

On Debian/Ubuntu, install the `.deb` package with `sudo apt install ./Kun-*.deb` so dependencies such as `libnotify4` are resolved automatically (`dpkg -i` does not pull missing dependencies).

See the [0.4.10 changelog](release/release-v0.4.10.md) for release details.

## Run from source

Requires **Node.js 22.19+**. `npm run dev` does not require Rust or Cargo.

**Production builds and installers:** On macOS and Linux, `npm run build` (also run by `npm run dist:mac`, `npm run dist:linux` and `npm run dist:linux:arm64`) requires a stable Rust toolchain with Cargo. [`scripts/build-service-manager-helper.cjs`](scripts/build-service-manager-helper.cjs) builds the bundled `kun-service-manager` helper, an opt-in gateway that manages the Node Service Manager backend. Install Rust via rustup, or set `CARGO` to the path of your Cargo executable. Install the matching Rust targets with `rustup target add`: `aarch64-apple-darwin` and `x86_64-apple-darwin` for the universal macOS helper (also requires Xcode command-line tools for `xcrun lipo`), or `x86_64-unknown-linux-gnu` / `aarch64-unknown-linux-gnu` on Linux for x64 / arm64. Windows builds do not build this helper. Installed apps do not require Rust or Cargo at runtime.

```bash
git clone --branch develop https://github.com/KunAgent/Kun.git
cd Kun && npm ci && npm run dev
```

<details>
<summary>Common commands</summary>

| Command | Purpose |
| --- | --- |
| `npm run dev` | Build workspace packages, runtime, canvas app, and start the Electron dev app |
| `npm run dev:tui` | Build the runtime and start the inline terminal TUI |
| `npm run typecheck` | Run TypeScript checks across extensions, runtime, renderer, and main process |
| `npm run lint` | Run file-size check, main-process eager-dep check, and ESLint |
| `npm run test` | Run the full test suite (extensions, runtime, packaging, release workflows, GUI) |
| `npm run test:fast` | Run smart incremental tests for quick local checks |
| `npm run test:gui -- <test-file>` | Run a specific GUI test file with Vitest |
| `npm run test:kun -- <test-file>` | Run a specific Kun runtime test file (path relative to `kun/`) |
| `npm run build` | Production build |
| `npm run dist:mac` / `dist:win` / `dist:linux` / `dist:linux:arm64` | Build platform installers |

</details>

<details>
<summary>Terminal TUI &amp; standalone CLI</summary>

With the desktop app running, run the inline TUI from any project directory to share threads, plans, and approvals with the GUI:

```bash
kun --no-start
```

To run the TUI standalone after closing the desktop app, run `kun` (alias `kun tui`); it starts its own runtime and stops it on exit. See the [Kun TUI guide](docs/kun-tui.en.md).

A Node-only CLI/TUI distribution (`@kunagent/agent`, currently prerelease/candidate, requiring Node.js 26.4+) is also available without Electron—it covers the core runtime, tools, MCP, and Skills, excluding desktop-only surfaces such as canvas, remote desktop, bundled desktop extensions, and local Office/media toolchains. See [Standalone Kun npm distribution](docs/kun-standalone-npm.md).

</details>

<details>
<summary>Repository layout</summary>

```text
src/         Electron main process, preload bridges, shared types, and React renderer
kun/         Local HTTP/SSE agent runtime, cache-first loop, harnesses, CLI, and OpenTUI client
packages/    Workspace SDKs (@kun/provider-catalog, @kun/extension-api, @kun/extension-react,
             @kun/extension-test, create-kun-extension)
native/      Platform-native helpers (activity reactions, process guard, remote desktop, service manager)
resources/   Bundled extensions, skills, pets, and managed local toolchain assets
docs/        Guides, architecture notes, and Extension API v1 reference
release/     Curated release notes bundled into the app's update dialog
```

</details>

## Documentation

| | |
| --- | --- |
| **Getting started** | [Model providers](docs/model-provider-presets.md) · [Personal Agents](docs/independent-agents.md) · [Terminal TUI](docs/kun-tui.en.md) · [Standalone npm CLI](docs/kun-standalone-npm.md) |
| **Workspaces** | [Agent chats in Code](docs/code-agent-chats-and-rooms.md) · [Design canvas](docs/DESIGN_MODE.md) · [Papers &amp; evidence](docs/paper-evidence-workspace.md) · [LaTeX projects](docs/latex-workspace.md) · [Knowledge bases](docs/knowledge-bases.md) |
| **Agents &amp; devices** | [Graph Mode](docs/graph-mode.en.md) · [Memory foundation](docs/memory-foundation.en.md) · [Remote desktop](docs/builtin-remote-desktop.md) · [IM connections](docs/personal-agent-im.md) · [Desktop companions](docs/pet-interactions.md) |
| **Extending** | [MCP &amp; Skills](docs/project-mcp-skills.md) · [Loops &amp; workflows](docs/workflow-loop.en.md) · [Runtime Hooks](docs/kun-hooks.en.md) · [Extension platform](docs/extensions/README.en.md) · [Local gateway](docs/provider-configuration-and-gateway.md) |
| **Development** | [Local development](docs/DEVELOPMENT.en.md) · [Runtime architecture](docs/kun-architecture.en.md) · [Cache optimization](docs/kun-cache-optimization.en.md) · [Kun runtime README](kun/README.md) · [Contributing](docs/CONTRIBUTING.en.md) |

## Contributing

Bug fixes and focused improvements to the UI, runtime, providers, docs, and localization are welcome. Open pull requests against `develop` and read the [contribution guide](docs/CONTRIBUTING.en.md) first. External contributions require signing the [CLA](./CLA.md). Please report vulnerabilities according to [SECURITY.md](./SECURITY.md).

<a href="https://github.com/KunAgent/Kun/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=KunAgent/Kun" alt="Kun contributors">
</a>

## License

[PolyForm Noncommercial 1.0.0](./LICENSE) — for learning, research, and noncommercial use only. Commercial use, hosted services, or integration into commercial products require separate written permission from the author.

Kun's memory architecture draws on the Thread / Memory separation and provenance ideas in the public [Nowledge Mem](https://mem.nowledge.co/docs) documentation; the implementation is independent.

<p align="center">
  <img src="src/asset/img/kun_cheer.png" width="88" alt=""><br>
  <sub>Find Kun useful? A star helps more people discover it.</sub>
</p>
