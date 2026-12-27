<p align="center">
  <img src="src/asset/img/kun.png" width="72" alt="Kun blue K mark">
</p>

<h1 align="center">Kun</h1>

<p align="center">
  A local-first AI workbench for coding, design, documents, and notebooks with multiple Agents.
</p>

<p align="center">
  <a href="https://github.com/KunAgent/Kun/releases">Download</a>
  &nbsp;·&nbsp;
  <a href="https://www.kun-agent.com/docs">Docs</a>
  &nbsp;·&nbsp;
  <a href="./release/release-v0.4.12.md#english">Changelog (0.4.12)</a>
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

## Try Kun 0.4.12

| New on desktop | Try it out |
| --- | --- |
| [<img src="./release/previews/v0.4.12/1.webp" width="168" alt="Infinite Canvas: link a terminal selection to a chat">](docs/architecture/infinite-canvas-agent-links.zh-CN.md) | **[Infinite Canvas](docs/architecture/infinite-canvas-agent-links.zh-CN.md) · Share just the error**<br>Open a terminal and a Code chat on the same canvas. Select the error lines, click the terminal’s link icon, then choose the chat and **Once**. Review the preview, click **Attach**, and send your question. Attaching text does not grant control of the terminal. |
| [<img src="./release/previews/v0.4.12/2.webp" width="168" alt="Parametric 3D modeling: resize a five-hole mounting plate">](docs/SCULTA_3D.md) | **[Parametric 3D modeling](docs/SCULTA_3D.md) · Resize a mounting plate**<br>Pick a project in **Artifacts**, then choose **3D printing → Start with a mounting plate**. Enable Sculta when prompted. Change `width` from 80 to 96 mm and click **Rebuild** to see the corner holes move. Save a new version to export 3MF or STL. |
| [<img src="./release/previews/v0.4.12/3.webp" width="168" alt="Swarm: parallel tasks feed into a single report">](docs/graph-mode.en.md) | **[Swarm](docs/graph-mode.en.md) · Check test coverage in parallel**<br>Enable **Graph orchestration** under **Settings → Labs → Automation**. In a main Code chat, select Kun Agent and Agent mode. Send `/swarm Check frontend and backend test coverage separately, then summarize the gaps.` Expand the task tree in the sidebar to see progress and results. |

[Read the full 0.4.12 release notes and compatibility tips →](release/release-v0.4.12.md#english)

## Why Kun

Collect sources in Work, attach the workspace to a Code chat as a read-only knowledge base, and review a prototype on the Design canvas before asking an Agent to implement it. The desktop app and terminal share a local HTTP/SSE runtime (`kun serve`), so you can switch between them without losing your thread, model settings, or pending approvals.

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

- **Code**: Work across one or more folders with a terminal, Git worktrees, and the Change Inspector. Filter unreviewed files by path, comment on diffs, and mark each file as reviewed. Preview pages in a dockable browser or connect local iOS and Android simulators and USB devices in the right panel (iOS Simulator requires macOS). HTTPS sidebar and dev-preview browsers can import a local sign-in on request.
- **Design & 3D**: Preview multi-screen prototypes on the [Design canvas](docs/DESIGN_MODE.md) and export boards as PDF, HTML ZIP, or GIF. Build a 3D scene or import GLB, self-contained glTF, OBJ, and STL models. Interactive previews work without Blender. With [Blender 4.2+](docs/BLENDER_3D.md), render 3D presentation boards locally and export a PNG or an editable `.blend` project.
- **Work, Papers & LaTeX**: Organize sessions, Markdown, code, and Office files (`.docx`, `.xlsx`, `.pptx`) in tabs and split panes. Rewrite, expand, or quote selected text, and edit or analyze spreadsheets. Restore Markdown drafts from local history and compare external changes before saving. Search the **paper library** by title, DOI, or arXiv link and compare papers. Each PDF has its own assistant, links back to citations, and quotes you can review in a draft before sending. Create or import **LaTeX paper projects** with local `latexmk` or on-demand TinyTeX, two-way SyncTeX, `\cite` completion, and staged edits reviewed before compiling.
- **Notebooks & Colab training**: Create, import, or resume `.ipynb` files on Google Colab GPU/TPU runtimes or local and remote Jupyter servers. Run cells, inspect kernel variables, forward ports, upload folders, and mount Google Drive for persistence, with a Notebook Assistant alongside. In Code, monitor multi-account Colab training jobs with logs, metrics, GPU/VRAM trends, pre-launch approval, idle auto-stop, and low-CU alerts.
- **Agent chats & orchestration**: Hold one-on-one or group chats in Code with personal Agents and external coding Agents. Switch ready Agents from the model picker, tune reasoning effort up to **Ultra**, and inspect room approvals or single-turn runs. Schedule composer sends with quick presets, including off-peak 00:35; queued items can leave from the tray, and a miss of more than 15 minutes pauses by default. Turn on **Autopilot** to delegate work into isolated workspaces tracked in a **Topic Brief**—changes merge locally only after checks and review pass, and are never pushed automatically. Use `/swarm` to run independent tasks in parallel with **Graph Mode** for one request. Set a deadline for Kun to follow selected chats, notify you, or check results. You still handle approvals.
- **Models, subscriptions & local gateway**: Bring API keys, subscriptions, or local models—DeepSeek (including native web search/fetch and ASR/TTS), OpenAI, Anthropic, Gemini, Kimi, GLM, Qwen, MiniMax, xAI, OpenRouter, Amazon Bedrock, Azure OpenAI, Ollama, LM Studio, and dozens more presets. The composer shows live subscription quotas and per-Agent usage. Other tools can reuse the same provider setup through the built-in local model gateway.

<details>
<summary>Supported external Agents &amp; shared runtime tools</summary>

Kun treats both its built-in loop and external engines as first-class participants through `DelegatedTurnRuntime`:

- **First-class engines**: Kun, Claude Code, Codex, Cursor, Antigravity (ACP), OpenCode, Devin, and Pi.
- **Additional ACP &amp; terminal CLIs**: Built-in detection for GitHub Copilot CLI, Cline CLI, Kimi Code, MiniMax Code, Goose, Factory Droid, Grok Build, Qoder CLI, MiMo Code, Hermes Agent, DevEco Code, and terminal-hosted CLIs, plus custom ACP or terminal Agents.
- **Shared `kun-tools` MCP bridge**: Compatible external Agents can access turn-scoped Kun capabilities—such as budgeted repository lookup (`fast_context`), editable Excalidraw whiteboards, UI design boards, inline interactive widgets, MCP servers, Skills, memory, and delegation—always bound by the active turn's approval and sandbox grants.

</details>

## More built into the workbench

| Area | What's included |
| --- | --- |
| **[Kun Reader](docs/KUN_READER.md)** | Extract the current page in the built-in browser or use **Import web pages** in the knowledge base menu for up to five public links. Compare sources, save Markdown, or add text to a chat draft. For daily or interval schedules, enable **Run only when web pages change** to skip model calls when the text is unchanged after the first successful run. |
| **Whiteboards, widgets &amp; artifacts** | Revisit and update reports, charts, and diagrams in Artifacts. Draw with an Agent on an Excalidraw whiteboard, animate data flows step by step, and export `.excalidraw`, animated SVG, GIF, or MP4 (requires a compatible encoder). Preview interactive HTML widgets in chat or install them as desktop mini-apps that keep state locally. Confirm before sharing that state in a follow-up. |
| **To-dos** | Open a standalone window (`Cmd+Shift+D` on macOS, `Ctrl+Shift+D` elsewhere) or dock it beside Code and Work. Stored daily as plain local Markdown with lists, groups, tags, attachments, Today / Next 7 days / Inbox filters, List / Quadrant / Calendar views, unfinished-task rollover, optional conflict-aware cloud sync, and handoff or progress sync with Agent sessions. Optional **Dida365 / TickTick** two-way sync keeps credentials on this device; disconnecting or a remote delete keeps local notes by default. |
| **Phone &amp; remote desktop** | The **Remote Control Center** manages paired phones, browser access, and computer-to-computer sessions across macOS, Windows x64, and Linux. Phones can connect **without signing in** over LAN, Tailscale, or your own tunnel via single-use 5-minute pairing codes. Sessions start view-only; grant control per device, optionally unlock a locked Mac with a one-time encrypted challenge, extend a Mac as a wireless display, transfer files after local confirmation, pass through a remote microphone when you enable it, keep a Mac awake during an active session, and send HTML project files to paired phones for offline reading. |
| **Connections, IM &amp; automation** | Connect optional **GitHub App** and **Gmail** integrations, or bind a private personal Agent to **Feishu / Lark** or **WeChat** using official QR flows (no public inbound server needed). Extend Kun with project- or user-scoped **MCP servers and Skills** (plus a bundled skill pack), visual **Workflows &amp; Loops**, **searchable bulk-managed scheduled tasks**, runtime **Hooks**, and the **Extension platform** (including lightweight read-only native mobile views). |
| **Voice &amp; desktop companions** | Dictate with local Whisper or provider speech-to-text and listen with on-demand local `sanoTTS` read-aloud or provider TTS. On macOS and [Windows](docs/kundive-windows.md), use [KunDive Live](docs/kundive-live.md) to ask follow-up questions about one window, interrupt replies, or annotate the screen. Pair system dictation with a regular model or authorize a Live provider to receive microphone audio and window frames. Standard builds offer conversation, guidance, and rehearsal without editing the window. Optionally wake a **desktop companion** (Xiao Kun, iKun, Whale Girl, or Kuro the procedural black cat) under **Settings → Pets**. Companions are hidden by default and only react to coarse activity states—never reading typed text or audio. |

## A quick look

<table>
  <tr>
    <td align="center"><img src="./docs/assets/readme/code-mode-overview.webp" alt="Code view: projects, task entry, and composer"><br><b>Code</b> · projects, tasks, diffs, and Agent chats</td>
    <td align="center"><img src="./docs/assets/readme/work-mode-overview.en.webp" alt="Work view: file tree, documents, and the Work assistant"><br><b>Work</b> · documents, papers, LaTeX, and spreadsheets</td>
  </tr>
</table>

## Local-first by design

- **Your data stays on your machine.** Threads, turns, approvals, usage, and daily notes live locally (append-only JSONL logs and local Markdown), with one Service Manager owning writes per data directory. With cloud models, only the context for the active request leaves for the provider you chose.
- **Explicit approval &amp; scoped trust.** Tool calls, workspace roots, remote desktop grants, and launcher installs ask for permission first. Remote sessions start view-only. KunDive does not record automatically. Memory records, group chats, and IM text replies never widen permissions.
- **Choose how to translate.** Translate a draft before sending, look up a selection, or read a reply in two languages. Translation sends the text to the public MyMemory service or your selected model. Avoid sensitive text.
- **Manage long-term memory.** [Automatic memory](docs/routine-memory.zh-CN.md) is on for new desktop profiles and stays off if you disabled it. Kun and Code can share conventions such as “use pnpm” within the same authorized project. In **Settings → Memory**, check the [timeline](docs/memory-timeline.zh-CN.md), set a temporary exception, or correct an earlier value. Edit or delete records in a personal Agent’s info panel. Memory consolidation only proposes merges for review.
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

## Run from source

Requires **Node.js 22.19+**. `npm run dev` does not require Rust or Cargo.

**Production builds and installers:** On macOS and Linux, `npm run build` (also used by `npm run dist:mac`, `npm run dist:linux`, and `npm run dist:linux:arm64`) needs a stable Rust toolchain with Cargo. [`scripts/build-service-manager-helper.cjs`](scripts/build-service-manager-helper.cjs) builds the bundled `kun-service-manager` helper. Install Rust via rustup, or set `CARGO` to your Cargo executable. Add the matching targets with `rustup target add`: `aarch64-apple-darwin` and `x86_64-apple-darwin` for the universal macOS helper (also requires Xcode command-line tools for `xcrun lipo`), or `x86_64-unknown-linux-gnu` / `aarch64-unknown-linux-gnu` on Linux. Windows builds skip this helper. Installed apps do not need Rust or Cargo at runtime.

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
