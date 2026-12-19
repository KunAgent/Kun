import type { CuratedSkillPackage } from './ego-browser-skill-package'

const TRIPO_SKILL_VERSION = '1.0.0'

const TRIPO_SKILL_DESCRIPTION =
  'Use with the connected Tripo 3D (Tripo Studio) MCP server to generate 3D models from text or images, refine geometry and PBR textures, segment parts, rig and animate meshes, poll asynchronous tasks, and download or export GLB/FBX/USDZ assets.'

const TRIPO_MANIFEST = {
  id: 'tripo-studio-mcp',
  name: 'tripo-studio-mcp',
  version: TRIPO_SKILL_VERSION,
  description: TRIPO_SKILL_DESCRIPTION,
  entry: 'SKILL.md',
  triggers: {
    commands: ['/tripo-studio-mcp', '/tripo'],
    promptPatterns: [
      'tripo',
      'tripo3d',
      'tripo studio',
      'tripo 3d'
    ],
    fileTypes: []
  },
  allowedTools: [],
  assets: [
    'references/workflows.md',
    'references/delivery.md'
  ],
  priority: 0
}

const TRIPO_SKILL_MD = `---
name: tripo-studio-mcp
description: "${TRIPO_SKILL_DESCRIPTION}"
metadata:
  author: kun
  version: "${TRIPO_SKILL_VERSION}"
---

# Tripo 3D Studio MCP (Kun Companion Skill)

Follow the live tool schemas exposed by the connected \`tripo\` MCP server (\`https://msapi.tripo3d.ai/mcp\`). Do not guess parameter names or model version identifiers when the connected schema already defines them.

## Before Calling Tools

1. **Verify connection in Kun:** Confirm the \`tripo\` MCP tools are advertised in this session. If they are missing or unauthorized, ask the user to add **Tripo 3D** from Kun Plugins → MCP → Kun picks and click **Sign in** under Installed to finish browser OAuth 2.1 authorization.
2. **Respect account credits and plan limits:** Generation, texturing, segmentation, retopology, rigging, and motion operations consume credits from the user's personal Tripo Studio account. Never promise a task is free or assume the user's plan tier; refer to [Tripo Studio](https://studio.tripo3d.ai/) for current pricing and quotas, and avoid unsolicited extra generations or retries.

## Task Execution & Polling Discipline

- **Submit-only requests:** Submit the requested operation and return the accepted task ID without burning wait budget.
- **Status lookup requests:** Query the task or asset and report its current state accurately, even if it is still queued or running.
- **End-to-end generation / edit requests:** Poll asynchronously with reasonable spacing instead of tight loops. When a task reaches \`success\`, continue only the requested downstream steps and return the requested outputs; on \`fail\`, \`expire\`, or \`cancel\`, stop and report the terminal state and error clearly. If polling hits the wait budget, return the task ID and latest progress so the user can resume without resubmitting.
- **Keep scope tight:** Run only the pipeline stages the user asked for (for example, stop after generating multiview images or segmenting parts if downstream modeling or retexturing was not requested).

## References

Load these references on demand with \`load_skill_asset\` when the task requires multi-stage pipelines or local file transfer:

- [3D pipeline workflows](references/workflows.md) — multiview generation to 3D, part segmentation and selective edits, rigging, motion retargeting, and baked animation export.
- [File upload and local delivery](references/delivery.md) — upload grants, signed download verification, Blender FBX packaging, and Meshopt GLB compatibility troubleshooting.

## Official Documentation

- Setup & OAuth overview: https://studio.tripo3d.ai/mcp
- Upstream companion skill & updates: https://github.com/Tripo-Developer/Tripo-Studio-MCP
`

const TRIPO_WORKFLOWS_MD = `# Tripo 3D Pipeline Workflows

Always inspect the live tool definitions on the connected \`tripo\` MCP server and wait for each asynchronous task to succeed before using its output IDs.

## 1. Multiview Images to 3D Model

1. Start from the user's existing views when supplied. If generating four views from a single reference image, run the multiview image generation task and inspect each resulting image asset once the task succeeds.
2. Verify every view direction (\`front\`, \`left\`, \`right\`, \`back\`) from the tool metadata rather than relying on file order. If required views are missing or mismatched, ask the user before submitting a 3D modeling task.
3. Transfer generated view bytes through upload grants when the modeling or multiview texturing tool expects uploaded object keys, preserving the exact direction mapping.

## 2. Part Segmentation & Selective Edits

1. Run segmentation on the source model and capture the new segmented model ID from the completed task result. Stop here if the user only asked to segment the mesh.
2. Inspect the segmented model asset to confirm exact server-side part names before invoking selective completion, retexturing, or low-poly conversion. Do not guess part identifiers from local mesh names; pause and clarify if the target part is ambiguous.
3. For whole-model completion, omit part filters instead of listing every part manually.

## 3. Rigging, Motion Retargeting & Animated Export

1. Rig the mesh with the requested rig specification and keep the newly produced rigged model ID for subsequent retargeting and export calls.
2. When applying a named animation preset, list motion presets filtered to the rig's topology and paginate if needed to locate the exact preset ID.
3. Submit motion retargeting with the rigged model ID and exact preset ID.
   - If the user wants a standalone motion clip, return the clip download link and expiry.
   - If the user wants an animated 3D mesh, export the same rigged model in \`glb\`, \`fbx\`, or \`usdz\` with the selected retarget task IDs attached so animations are baked into the exported asset.
`

const TRIPO_DELIVERY_MD = `# Upload Grants & Local File Delivery

## Uploading Local Images or Models

1. Measure the exact file size in bytes before requesting an upload grant.
2. Request an image upload grant (with MIME type) or model upload grant (with format) from the connected Tripo MCP server.
3. Upload the raw bytes to the returned signed upload URL before expiration using the required headers declared by the grant. Do not forward MCP OAuth tokens to third-party storage hosts, and abort on unexpected cross-origin redirects.
4. Pass the returned object key to generation or editing tools only after the upload finishes with a 2xx response.

## Downloading & Verifying Exports Locally

1. Fetch the export or asset record to obtain its temporary signed download URL. If a signed URL expires before download, refresh the asset/export metadata instead of retrying the stale link.
2. Save the file to the requested workspace path, verify it is non-empty and matches the requested format, and return the saved file path to the user.
3. Never expose raw OAuth credentials when downloading signed links.

## Blender Interoperability Notes

- **FBX with textures:** When exporting for Blender, request \`fbx\` with the Blender preset and embedded texture packaging when supported by the connected schema.
- **Meshopt-compressed GLB:** If Blender rejects an exported \`.glb\` that uses \`EXT_meshopt_compression\`, keep the original export intact and decode a separate copy with \`gltf-transform copy\` (or \`gltf-transform dequantize\` if unquantized attributes are also required), then report which checks and conversions were run.
`

export const TRIPO_STUDIO_CURATED_SKILL_PACKAGE: CuratedSkillPackage = {
  id: 'tripo-studio-mcp',
  version: TRIPO_SKILL_VERSION,
  manifestContent: `${JSON.stringify(TRIPO_MANIFEST, null, 2)}\n`,
  entryContent: TRIPO_SKILL_MD,
  files: [
    { relativePath: 'references/workflows.md', content: TRIPO_WORKFLOWS_MD },
    { relativePath: 'references/delivery.md', content: TRIPO_DELIVERY_MD }
  ]
}
