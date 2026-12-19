# Kun Local Model Provider Extension Guide

Use this exact contract when creating a zero-build local model provider extension under `local-providers/<slug>/`.

## 1. Required Files

```
local-providers/<slug>/
  kun-extension.json
  extension.mjs
```

> Do not create symlinks inside the extension directory; Kun's development directory validator rejects symlinks.

## 2. `kun-extension.json` Exact Schema

```json
{
  "manifestVersion": 1,
  "apiVersion": "1.5.0",
  "name": "my-provider",
  "publisher": "local",
  "version": "0.1.0",
  "displayName": "My Local Provider",
  "description": "Local custom model provider adapter.",
  "license": "MIT",
  "engines": {
    "kun": ">=0.1.0"
  },
  "main": "extension.mjs",
  "activationEvents": [
    "onProvider:my-provider",
    "onAuthentication:my-provider-auth"
  ],
  "contributes": {
    "modelProviders": [
      {
        "id": "my-provider",
        "displayName": "My Local Provider",
        "authenticationProviderId": "my-provider-auth",
        "credentialHosts": ["api.example.com"],
        "adapterApiVersion": "1.0.0",
        "models": [
          {
            "id": "model-a",
            "displayName": "Model A",
            "capabilities": {
              "input": ["text"],
              "output": ["text"],
              "reasoning": false,
              "tools": true,
              "parallelTools": true,
              "streaming": true,
              "maxContextTokens": 128000,
              "maxOutputTokens": 8192
            }
          }
        ]
      }
    ],
    "authentication": [
      {
        "id": "my-provider-auth",
        "displayName": "My Provider API Key",
        "secretLabel": "My Provider API Key",
        "helpText": "Paste the key only. Kun adds the Bearer prefix.",
        "type": "api-key",
        "apiKey": {
          "header": "Authorization",
          "prefix": "Bearer "
        }
      }
    ]
  },
  "permissions": [
    "providers.register",
    "accounts.read",
    "accounts.use:my-provider",
    "accounts.manage:my-provider",
    "network:api.example.com"
  ],
  "stateSchemaVersion": 1
}
```

### Manifest Rules Checked by Kun

- `publisher`: lowercase `[a-z0-9][a-z0-9-]*`, must **not** be `builtin`, `kun`, `openai`, or `system`. Use `"local"`.
- `name` and contribution `id`: lowercase `[a-z][a-z0-9-]*`.
- `activationEvents`: must include `onProvider:<providerId>` and `onAuthentication:<authId>` (or `"onStartup"`).
- `permissions`: must include `"providers.register"`, `"accounts.read"`, `"accounts.use:<providerId>"`, `"accounts.manage:<providerId>"`, and `"network:<hostname>"` for every remote host called.
- For `api-key`, localize `displayName`, optional `secretLabel` (up to 128 characters) and `helpText` (up to 1024 characters) in the user's language. Name the actual credential (e.g. DevEco Code JWT Token); explain any required prefix or keyless placeholder in plain text. Never include real credentials or ask users to paste them in chat. These fields do not implement custom login or automatic refresh.
- `authentication.type`:
  - `"api-key"` (recommended for API key / bearer token / placeholder local token): user enters secret in Kun's protected window, then Kun injects it via `context.authentication.authenticatedFetch(...)`.
  - `"oauth2-pkce"`: requires `clientId`, `redirectUri`, `authorizationUrl`, `tokenUrl`.
  - `"device-code"`: requires `clientId`, `deviceAuthorizationUrl`, `tokenUrl`.
  - Note: For a local keyless service or custom local-token script, declaring `"api-key"` lets the user create a named connection in Kun's protected window (e.g. entering `"local"` or their token) and bind it immediately in Settings -> Model Providers -> Local Extensions.

## 3. `extension.mjs` Zero-Build ESM Template

Kun loads `manifest.main` via dynamic ESM `import()`. No build step or `node_modules` is required.

```js
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(readFileSync(join(__dirname, 'kun-extension.json'), 'utf8'))
const DECLARATION = manifest.contributes.modelProviders[0]

const BASE_URL = 'https://api.example.com/v1'
const activeControllers = new Map()

function toOpenAiMessages(request) {
  const out = []
  for (const instruction of request.instructions ?? []) {
    if (instruction.trim()) out.push({ role: 'system', content: instruction })
  }
  for (const message of request.messages ?? []) {
    const text = (message.content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n')
    const entry = {
      role: message.role === 'developer' ? 'system' : message.role,
      content: text
    }
    if (message.toolCallId) entry.tool_call_id = message.toolCallId
    if (message.name) entry.name = message.name
    out.push(entry)
  }
  return out
}

function toOpenAiTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema
    }
  }))
}

export async function activate(context) {
  const disposable = await context.modelProviders.registerProvider(DECLARATION, {
    async probe(binding) {
      const started = Date.now()
      const response = await context.authentication.authenticatedFetch({
        accountId: binding.accountId,
        url: `${BASE_URL}/models`,
        method: 'GET',
        timeoutMs: 15_000
      })
      return {
        ok: response.status >= 200 && response.status < 300,
        latencyMs: Date.now() - started,
        message: response.status >= 200 && response.status < 300
          ? 'Connected'
          : `HTTP ${response.status}`
      }
    },

    async listModels(binding) {
      const response = await context.authentication.authenticatedFetch({
        accountId: binding.accountId,
        url: `${BASE_URL}/models`,
        method: 'GET',
        timeoutMs: 15_000
      })
      if (response.status < 200 || response.status >= 300) {
        return DECLARATION.models
      }
      const payload = JSON.parse(response.body)
      const list = Array.isArray(payload?.data) ? payload.data : []
      if (list.length === 0) return DECLARATION.models
      return list
        .filter((item) => typeof item?.id === 'string' && item.id.trim().length > 0)
        .map((item) => ({
          id: item.id,
          displayName: item.id,
          capabilities: {
            input: ['text'],
            output: ['text'],
            reasoning: false,
            tools: true,
            parallelTools: true,
            streaming: true
          }
        }))
    },

    async *stream(request) {
      const controller = new AbortController()
      activeControllers.set(request.requestId, controller)
      let sequence = 0
      try {
        const body = {
          model: request.binding.modelId,
          messages: toOpenAiMessages(request),
          stream: false,
          ...(request.tools?.length ? { tools: toOpenAiTools(request.tools) } : {}),
          ...(request.generation?.temperature !== undefined ? { temperature: request.generation.temperature } : {}),
          ...(request.generation?.maxOutputTokens !== undefined ? { max_tokens: request.generation.maxOutputTokens } : {})
        }
        const response = await context.authentication.authenticatedFetch({
          accountId: request.binding.accountId,
          url: `${BASE_URL}/chat/completions`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          timeoutMs: 120_000
        })
        if (response.status < 200 || response.status >= 300) {
          yield {
            requestId: request.requestId,
            sequence: sequence++,
            type: 'error',
            code: `http_${response.status}`,
            message: response.body.slice(0, 1000) || `HTTP ${response.status}`,
            retryable: response.status === 429 || response.status >= 500
          }
          return
        }
        const data = JSON.parse(response.body)
        const choice = data?.choices?.[0]
        const message = choice?.message ?? {}
        if (typeof message.reasoning_content === 'string' && message.reasoning_content) {
          yield {
            requestId: request.requestId,
            sequence: sequence++,
            type: 'reasoningDelta',
            delta: message.reasoning_content
          }
        }
        if (typeof message.content === 'string' && message.content) {
          yield {
            requestId: request.requestId,
            sequence: sequence++,
            type: 'textDelta',
            delta: message.content
          }
        }
        for (const call of message.tool_calls ?? []) {
          let input = {}
          try {
            input = JSON.parse(call?.function?.arguments || '{}')
          } catch {
            input = {}
          }
          yield {
            requestId: request.requestId,
            sequence: sequence++,
            type: 'toolCallComplete',
            callId: String(call.id || `call_${sequence}`),
            name: String(call?.function?.name || ''),
            input: input && typeof input === 'object' && !Array.isArray(input) ? input : {}
          }
        }
        const usage = data?.usage
          ? {
              ...(typeof data.usage.prompt_tokens === 'number' ? { inputTokens: data.usage.prompt_tokens } : {}),
              ...(typeof data.usage.completion_tokens === 'number' ? { outputTokens: data.usage.completion_tokens } : {})
            }
          : undefined
        const finishMap = {
          stop: 'stop',
          length: 'length',
          tool_calls: 'tool_calls',
          content_filter: 'content_filter'
        }
        yield {
          requestId: request.requestId,
          sequence: sequence++,
          type: 'completed',
          finishReason: finishMap[choice?.finish_reason] ?? 'stop',
          ...(usage ? { usage } : {})
        }
      } catch (error) {
        yield {
          requestId: request.requestId,
          sequence: sequence++,
          type: 'error',
          code: 'adapter_error',
          message: error instanceof Error ? error.message : String(error),
          retryable: false
        }
      } finally {
        activeControllers.delete(request.requestId)
      }
    },

    cancel(requestId) {
      activeControllers.get(requestId)?.abort()
      activeControllers.delete(requestId)
    }
  })

  context.subscriptions.add(disposable)
}

export async function deactivate() {}
```

## 4. Stream Event Reference (`ModelProviderStreamEvent`)

Every yielded event MUST include `{ requestId: request.requestId, sequence: number }` (strictly increasing starting from `0`):

- `{ type: 'textDelta', delta: string }`
- `{ type: 'reasoningDelta', delta: string }`
- `{ type: 'toolCallDelta', callId: string, nameDelta?: string, argumentsDelta?: string }`
- `{ type: 'toolCallComplete', callId: string, name: string, input: Record<string, unknown> }`
- `{ type: 'usage', usage: { inputTokens?, outputTokens?, reasoningTokens?, cacheReadTokens?, cacheWriteTokens? } }`
- `{ type: 'completed', finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'other', usage? }`
- `{ type: 'error', code: string, message: string, retryable?: boolean }`

### Note on True SSE Streaming

`context.authentication.authenticatedFetch` buffers the HTTP response body (great for non-streaming requests and `listModels`/`probe`). If the upstream endpoint requires SSE (`stream: true`) and incremental token streaming:
- Use `context.authentication.authenticatedFetch` when buffered SSE response parsing (`data: {...}\n\n`) is acceptable, or
- Use Node's built-in streaming `fetch` (for local/custom auth adapters) and yield `textDelta` / `reasoningDelta` / `toolCallDelta` events as each `data:` SSE frame arrives, then finish with `toolCallComplete` (for any tool calls) and `completed`.
