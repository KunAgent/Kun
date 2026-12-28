import { it, expect } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverPortable, portableRoots, projectPortable } from './portable-agent-history.js'

const lines = (...items: unknown[]) => items.map(item => JSON.stringify(item)).join('\n')
const pi = lines({ type: 'session', cwd: '/project', id: 'session-1' },
  { type: 'message', message: { role: 'user', content: 'Question' } },
  { type: 'message', message: { role: 'toolResult', content: 'hidden result' } },
  { type: 'message', message: { role: 'assistant', model: 'model', content: [
    { type: 'thinking', text: 'hidden thoughts' }, { type: 'text', text: 'Reply' }, { type: 'toolCall', text: 'hidden input' }
  ] } }) + '\n{"incomplete"'

it.each(['pi', 'omp'] as const)('projects %s dialogue without raw tool calls, results or reasoning', provider => {
  expect(projectPortable(provider, pi, 'file', 'today')).toEqual({ harnessId: provider, sessionId: 'session-1', canResume: true,
    workspace: '/project', model: 'model', branch: '', title: 'Question', updatedAt: 'today', excerpt: 'User: Question\n\nAssistant: Reply' })
})
it('understands Gemini, Qwen, Cursor and Copilot records without treating generic filenames as resume ids', () => {
  expect(projectPortable('gemini-cli', JSON.stringify({ sessionId: 'g', messages: [
    { type: 'user', content: [{ text: 'Question' }] }, { type: 'gemini', content: 'Response' }
  ] }), 'session-1', '')).toMatchObject({ sessionId: 'g', excerpt: 'User: Question\n\nAssistant: Response' })
  expect(projectPortable('qwen-code', lines({ type: 'user', sessionId: 'q', message: { parts: [{ text: 'Hello' }] } },
    { type: 'assistant', message: { role: 'model', parts: [{ text: 'World' }] } }), 'file', '')).toMatchObject({ excerpt: 'User: Hello\n\nAssistant: World' })
  expect(projectPortable('cursor-cli', lines({ role: 'user', message: { content: [{ type: 'text', text: 'Test' }] } }),
    'cursor-id', '')).toMatchObject({ title: 'Test', sessionId: 'cursor-id', canResume: true })
  expect(projectPortable('copilot', lines({ type: 'session.start', data: { context: { cwd: '/a', branch: 'main' } } },
    { type: 'user.message', data: { content: 'Ask' } }), 'events', '')).toMatchObject({ workspace: '/a', branch: 'main', canResume: false })
})
it('bounds the retained excerpt, ignores non-dialogue and keeps the latest complete message', () => {
  expect(projectPortable('pi', '{"role":"system","content":"not a conversation"}', 'file', '')).toBeNull()
  const row = projectPortable('pi', lines(...Array.from({ length: 80 }, (_, i) => ({ role: 'user', content: 'a'.repeat(391) + i }))), 'file', '')!
  expect(row.excerpt.length).toBeLessThanOrEqual(24_000)
  expect(row.excerpt.endsWith('79')).toBe(true)
  expect(row.excerpt).not.toContain('a0\n')
})
it('discovers only regular source files, filters workspaces and handles cancellation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kun-portable-'))
  try {
    const root = join(home, portableRoots.pi, 'project')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'one.jsonl'), pi)
    await writeFile(join(root, 'other.jsonl'), pi.replace('/project', '/unrelated'))
    await writeFile(join(home, 'outside.jsonl'), pi)
    if (process.platform !== 'win32') await symlink(join(home, 'outside.jsonl'), join(root, 'link.jsonl'))
    const result = await discoverPortable('pi', '/project', undefined, home)
    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0].sessionId).toBe('session-1')
    expect((await discoverPortable('pi', '', undefined, home)).sessions).toHaveLength(2)
    await expect(discoverPortable('pi', '', AbortSignal.abort(), home)).rejects.toMatchObject({ name: 'AbortError' })
  } finally { await rm(home, { recursive: true, force: true }) }
})
