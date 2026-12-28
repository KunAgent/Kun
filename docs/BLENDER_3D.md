# 3D presentations with Blender

Kun can turn a 3D design board into a locally rendered still and an editable Blender project. Blender is optional. The Agent describes the scene; Kun runs the renderer when the desktop preview displays the board. Creating the board is not proof that a render has finished.

## Try it

1. In the desktop app, open the **Artifacts** library in Code and select the destination project. Look for **3D presentation** in the new design area.
2. If needed, choose **Download Blender**. This opens [Blender's official download page](https://www.blender.org/download/) in the system browser. Install the desktop application yourself, then choose **Check again** in Kun. No add-on, MCP server, port or API key is required.
3. Choose **Try a sample scene** for the halo lamp studio, or start a **3D presentation** on the Design canvas. You can also ask the Agent in chat:

   > Make a Blender 3D presentation of a brass mushroom lamp with a jade-green base on a cream plinth. Use warm studio lighting and a three-quarter view.

   To iterate, ask: *Keep the same board and proportions, switch to a front view and make the base matte navy.*
4. Open the board. Once the local render finishes, use **View in 3D** to orbit, pan and zoom, or **Show render** to return to the still. Save **PNG** for the 960 × 720 image or **.blend** to edit the parts, materials, lights and camera in Blender. Both use the authored scene and camera, not the temporary orbit position.

Without Blender, the board remains interactive using Three.js/WebGL 2. The interactive preview approximates materials and geometry; lighting, bevels and the floor may differ. Standalone HTML export uses this interactive viewer, not Blender. For dimensioned manufacturing parts, see [Sculta](SCULTA_3D.md) instead.

## Discovery and recovery

Use a trusted installation with Blender 4.2+ resources, the Python API and Cycles. Kun checks installation metadata without launching the program during chat. It prefers Blender and also looks for Bforartists installations with a compatible layout and command line. This is not support for arbitrary 3D software.

| Platform | Automatic search |
| --- | --- |
| macOS | Blender or Bforartists bundles under `/Applications` |
| Windows | Blender Foundation version folders or Bforartists under Program Files |
| Linux | `/usr/bin`, `/usr/local/bin` and matching folders under `/opt` |

For a portable installation, launch the desktop app with **`KUN_BLENDER_BINARY`** set to the absolute path of the trusted executable, not a directory, wrapper or `.blend` file. On macOS the executable is typically `/Applications/Blender.app/Contents/MacOS/Blender`. An explicit override replaces automatic discovery. Kun does not search the workspace or shell `PATH`.

- **Not detected:** check the install location and version, then **Check again**. Detection is cached for 15 seconds; the button refreshes it immediately. A successful recheck refreshes visible presentation previews and their canvas thumbnails.
- **Detected but rendering failed:** try the sample scene. Metadata detection cannot guarantee that a fork, portable installation or custom build supports all required rendering features. Use a complete official build with CPU Cycles and denoising support. Check that the OS allows the app to start.
- **Queue full:** wait for another render to finish and retry. A failed or busy render falls back to 3D; it does not expose a previous revision as the current render.

## Scene contract

Use the existing Kun data-only 3D shell with `blender` alongside `objects`. Example:

```html
<html data-kun-design-3d="1"><body><script id="kun-design-3d" type="application/json">{"version":1,"background":"#F0E8DE","blender":{"view":"hero","lighting":"warm","floor":true},"objects":[{"name":"Plinth","shape":"cylinder","size":[0.6,0.1,0.6],"position":[0,0.05,0],"color":"#245C58","bevel":0.08},{"name":"Orb","shape":"sphere","size":[0.36,0.36,0.36],"position":[0,0.28,0],"color":"#C69653","metalness":0.85,"roughness":0.24}]}</script></body></html>
```

- 1–128 named or unnamed `box`, `cylinder`, `sphere`, `cone` or `torus` parts. `size` is full XYZ extents in metres, `position` is the centre, Y is up, and optional `rotation` is XYZ degrees. Cylinders, cones and rings use the Y axis. Colors are `#RRGGBB`.
- `metalness` and `roughness` are optional numbers from 0 to 1. Box and cylinder `bevel` is 0–0.45 times the shortest dimension.
- `view`: `hero` (default), `front`, `top`, `left`. `lighting`: `studio` (default), `warm`, `cool`. `floor`: boolean, default `true`.
- No external textures, imported model paths, `.blend` inputs, `sculta`, arbitrary commands or executable scripts. Ordinary object boards, imported meshes, CAD and 2D pages do not start Blender.

## Execution and verification

Eligible desktop turns send a capability bit, not the installation path. The Agent uses `design_open` or the Design page workflow. Only a trusted local desktop window can request a render. The main process validates scene data and starts a managed headless child with factory settings, automatic script execution disabled and [Blender offline mode](https://docs.blender.org/manual/en/latest/advanced/command_line/arguments.html). Kun supplies a fixed Python adapter and separate JSON in a temporary directory. It does not open user projects in Blender or execute Agent-authored Python. These controls do not sandbox the installed program itself; only use trusted binaries.

One CPU render runs at a time, with up to eight distinct jobs including the running one. Matching requests share work. Each render has a 90-second execution timeout. Temporary files are removed after the job. The session cache holds at most 16 results and 48 MiB. Files are saved outside the temporary directory only through the user's export dialog.

To run the optional integration test from the repository root, set the **test** path to a real installed executable:

```sh
KUN_BLENDER_TEST_BINARY=/Applications/Blender.app/Contents/MacOS/Blender \
  node_modules/.bin/vitest run src/main/services/design-blender.test.ts \
  src/renderer/src/components/design/model-3d/BlenderViewer.test.ts \
  src/renderer/src/design/design-model-import-ui.test.ts --maxWorkers=1
(cd kun && node_modules/.bin/vitest run src/adapters/tool/design-open-tool.test.ts \
  src/loop/turn-mode-instruction.test.ts --maxWorkers=1)
```

Without the test path, the real render case is skipped and tests do not download Blender. The desktop flow was exercised on macOS arm64 with Blender 4.5.4 LTS and Electron 45.6.1, using an isolated profile, an intercepted download link and temporary save destinations. Windows, Linux and Bforartists still need native verification.
