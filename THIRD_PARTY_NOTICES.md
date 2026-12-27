# Third-Party Notices

## Excalimate, mp4-muxer and gifenc

Canvas presentations use `@excalimate/animation-core` and `@excalimate/project-schema`
from https://github.com/excalimate/excalimate, `mp4-muxer` from
https://github.com/Vanilagy/mp4-muxer and `gifenc` from https://github.com/mattdesl/gifenc.

MIT License

Copyright (c) 2026 David Szakacs (Excalimate)

Copyright (c) 2023 Vanilagy (mp4-muxer)

Copyright (c) 2017 Matt DesLauriers (gifenc)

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

## Kubai Icons

Kun includes a subset of the `icons-line` data and line motion runtime for
the workbench and layered icons from `kubai-icons-react` and `kubai-icons`
for Settings. Kubai Icons is distributed under the MIT License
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

## Iconify collections (Kun Design)

Bundled as Iconify JSON from https://github.com/iconify/icon-sets.
These collections are distributed under the MIT License reproduced above.

- Heroicons 2.2.0 — Copyright (c) Tailwind Labs, Inc. https://github.com/tailwindlabs/heroicons/blob/v2.2.0/LICENSE
- Radix Icons 1.3.2 — Copyright (c) 2022 WorkOS. https://github.com/radix-ui/icons/blob/master/LICENSE
- Tabler Icons 3.56.0 — Copyright (c) 2020-2026 Paweł Kuna. https://github.com/tabler/tabler-icons/blob/master/LICENSE
- Phosphor Icons 2.1.1 — Copyright (c) 2023 Phosphor Icons. https://github.com/phosphor-icons/core/blob/main/LICENSE
- Bootstrap Icons 1.13.1 — Copyright (c) 2019-2024 The Bootstrap Authors. https://github.com/twbs/icons/blob/v1.13.1/LICENSE

## Lucide (including Feather portions)

Source: https://github.com/lucide-icons/lucide

ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2023 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2025.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The MIT License (MIT) (for portions derived from Feather)

Copyright (c) 2013-2023 Cole Bemis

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

## Supabase Agent Skills (`supabase` curated Skill)

Kun bundles the `skills/supabase` curated skill package from
[supabase/agent-skills](https://github.com/supabase/agent-skills), source
revision `c9be0e931b7930f7d02126d04774d904c381e7d7` (v0.1.9), under the MIT
License. Each installed copy includes `LICENSE` alongside `SKILL.md`.

MIT License

Copyright (c) 2026 Supabase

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
