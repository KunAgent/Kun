# Third-Party Notices

## DeepSeek Harness trajectory UI adaptation

Kun's conversation trajectory layout, timing interactions, dense ledger,
inspector behavior, and reference-derived tests are adapted from
`packages/client/ui-trajectory` in DeepSeek Harness, source revision
`0a53fb55bea101816fa226bb964ae2bed71c343b`.

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## CUA Driver

Kun uses `@trycua/cua-driver` version 0.22.2 as the native desktop capture and
input backend for supervised Computer Use. CUA Driver is distributed under the
MIT License. Source: https://github.com/trycua/cua

MIT License

Copyright (c) 2026 Cua AI, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## diagram-design adapted Skill

Kun includes a compact, DESIGN.md-integrated adaptation of the MIT-licensed
`diagram-design` version 2.6 project supplied with this integration. The
selection grammar, connector rules, HTML/SVG output contract, and selected
MIT-licensed icon primitives are adapted for Kun's progressive Skill loading
and existing HTML/canvas/SVG artifact pipeline. The complete license is shipped
at `resources/bundled-skills/diagram-design/LICENSE`.

## KunAgent Skills

Kun includes 34 skills from KunAgent Skills version 1.0.0 (2026), excluding
`diagram-design` and `excalidraw-diagram`, under the MIT License. Copyright
(c) 2026 KunAgent. Each bundled skill retains its license at
`resources/bundled-skills/<skill-id>/LICENSE.txt`.

## excalidraw-diagram Skill

Kun includes a first-party Excalidraw canvas skill at
`resources/bundled-skills/excalidraw-diagram/` under the MIT License.
Copyright (c) 2026 KunAgent. The complete license is shipped at
`resources/bundled-skills/excalidraw-diagram/LICENSE.txt`.

## agent-skills adapted subagent instructions

Kun includes standalone subagent instructions adapted from the `agents/` and
`skills/` directories of
[addyosmani/agent-skills](https://github.com/addyosmani/agent-skills), source
revision `2fbfa004a0192529bc997d103fc12f19a3804aab`.
The original workflow material has been rewritten as self-contained Kun agent
system prompts; it is not loaded as Skill resources at runtime.

MIT License

Copyright (c) 2025 Addy Osmani

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## CodexBar provider icons

Kun includes a selected set of provider SVG icons copied from
[steipete/CodexBar](https://github.com/steipete/CodexBar), source revision
`453174fe13eebdf403cc0776268eb2b101fd9553`.

MIT License

Copyright (c) 2026 Peter Steinberger

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## sanoTTS runtime and voice files

The Speak action downloads sanoTTS runtime files and voice weights at run time
from Ampixa's `ampixa/sanoTTS` repository; no WASM or weight file ships inside
Kun. The G2P runtime embeds espeak-ng and is licensed under the GNU General
Public License, version 3 or later. Ampixa publishes the neural inference C
runtime under the MIT License. Voice files follow the terms published with that
repository. Kun does not vendor `sanotts-web` sources.

GNU General Public License v3.0: https://www.gnu.org/licenses/gpl-3.0.html
sanoTTS: https://github.com/Ampixa/sanoTTS
espeak-ng: https://github.com/espeak-ng/espeak-ng/blob/master/COPYING

## Kubai Icons (`kubai-line` subset)

Kun includes a selected subset of the `icons-line` icon data and line motion
runtime adapted from `kubai087/kubai-icons` under the MIT License
(`LICENSE-ICONS`). Source: https://github.com/kubai087/kubai-icons

MIT License

Copyright (c) 2026 Kubai087 and the Kubai Icons contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
