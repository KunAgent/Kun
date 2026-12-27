// From repo root: npm --prefix kun run build && node kun/scripts/code-mode-benchmark.mjs
// Optional first argument: alternate compiled runtime directory, relative to kun/.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../../', import.meta.url))
const dist = new URL(`../${process.argv[2] || 'dist'}/`, import.meta.url)
const load = path => import(new URL(`${path}.js`, dist))
const { LocalToolHost } = await load('adapters/tool/local-tool-host')
const { buildBuiltinLocalTools } = await load('adapters/tool/builtin-tools')
const { CapabilityRegistry } = await load('adapters/tool/capability-registry')
const { codeModeProvider } = await load('adapters/tool/code-mode-tool-provider')
const { available, presentCodeMode } = await load('codemode/policy')
const { ToolStormBreaker } = await load('loop/tool-storm-breaker')
const { ContextEstimator } = await load('loop/context-estimator')
const estimator = new ContextEstimator(4)
const tokens = text => estimator.estimateText(text)
const json = path => JSON.parse(readFileSync(root + path, 'utf8'))
const paths = readdirSync(root + 'packages').map(p => `packages/${p}/package.json`)
const versions = paths.map(p => json(p).engines.node).sort()
const locales = 'src/renderer/src/locales'
const languages = ['en','hi','ja','ko','ru','th','zh']
const keys = lang => Object.keys(json(`${locales}/${lang}/settings/migration-system.json`))
const expected = languages.map(lang => [lang, keys(lang).length, keys('en').filter(k => !keys(lang).includes(k)).length])
// Same deterministic reducer on both sides; only the native arm sees raw intermediate tool replies.
const cases = [
  ['single', json('packages/extension-api/package.json').name, async kun => {
    return JSON.parse((await kun.read({path:'packages/extension-api/package.json'})).content).name
  }],
  ['grep-one', [json('packages/extension-api/package.json').engines.node], async kun => {
    const r = await kun.grep({path:'packages/extension-api/package.json',pattern:'"node":'})
    return r.matches.map(m => m.text.split('"')[3])
  }],
  ['grep-five', versions, async kun => {
    const r = await kun.grep({path:'packages',glob:'**/package.json',pattern:'"node":'})
    return r.matches.map(m => m.text.split('"')[3]).sort()
  }],
  ['read-five', versions, async kun => {
    const r = await kun.glob({path:'packages',pattern:'**/package.json'})
    const out = []
    for (const m of r.matches) if (m.relative_path.split('/').length === 3) out.push(JSON.parse((await kun.read({path:m.relative_path})).content).engines.node)
    return out.sort()
  }],
  ['locale-audit', expected, async kun => {
    const out = []
    let en
    for (const lang of ['en','hi','ja','ko','ru','th','zh']) {
      const path = `src/renderer/src/locales/${lang}/settings/migration-system.json`
      const keys = Object.keys(JSON.parse((await kun.read({path})).content))
      if (!en) en = keys
      out.push([lang,keys.length,en.filter(k => !keys.includes(k)).length])
    }
    return out
  }]
]
async function run(cm, fn, answer) {
  const provider = codeModeProvider(() => cm)
  const host = new LocalToolHost({registry:new CapabilityRegistry([provider,
    {...provider,id:'builtin',tools:buildBuiltinLocalTools()}])})
  const ctx = {threadId:'bench',turnId:'v',workspace:root,agentSurface:'code',threadMode:'agent',
    clientSurface:'gui',sandboxMode:'workspace-write',approvalPolicy:'on-request',
    abortSignal:new AbortController().signal,awaitApproval:async () => 'deny'}
  const tools = await host.listTools(ctx)
  const spec = presentCodeMode(tools, tools, cm).find(t => t.name === 'code_mode')
  const schema = spec ? tokens([spec.name,spec.description,JSON.stringify(spec.inputSchema)].join('\n')) : 0
  if (cm) ctx.codeModeGrant = {methods:available(tools),remaining:1,breaker:new ToolStormBreaker()}
  const calls = [], results = []
  async function call(toolName,args) {
    calls.push({toolName,arguments:args})
    const {item} = await host.execute({toolName,callId:String(calls.length),arguments:args,toolKind:'tool_call'},ctx)
    const r = item.output
    assert.ok(!item.isError && !r.truncated && !r.summary?.incomplete && !r.command_output_truncated,
      `${toolName}: ${r.code || 'failed or incomplete'}`)
    results.push(r)
    return r
  }
  const sdk = Object.fromEntries(['read','grep','glob'].map(m => [m,args => call(m,args)]))
  const code = fn.toString().slice(fn.toString().indexOf('{')+1,-1).trim()
  const start = performance.now()
  const value = cm ? (await call('code_mode',{code})).value : await fn(sdk)
  const ms = performance.now() - start
  assert.deepEqual(value, answer)
  const sum = (arr, measure) => arr.reduce((n,v) => n + measure(JSON.stringify(v)),0)
  const input = sum(calls,tokens), output = sum(results,tokens)
  return {ms, calls:calls.length, bytes:sum(results,Buffer.byteLength), input, output, schema, total:input+output+schema}
}
const rounds = 20
const rows = []
for (const [task,answer,fn] of cases) {
  console.error(task)
  const samples = [[],[]]
  for (let i=-2; i<rounds; i++) for (const arm of i%2 ? [1,0] : [0,1]) {
    const sample = await run(Boolean(arm),fn,answer)
    if (i>=0) samples[arm].push(sample)
  }
  for (const [arm,group] of samples.entries()) {
    const times = group.map(r => r.ms).sort((a,b) => a-b)
    const {ms,...stats} = group[0]
    for (const {ms:_,...rest} of group) assert.deepEqual(rest,stats)
    rows.push({task,arm:arm?'code':'native',...stats,p50:+((times[9]+times[10])/2).toFixed(2),p95:+times[18].toFixed(2)})
  }
}
console.log(JSON.stringify({node:process.version,rounds,answers:Object.fromEntries(cases.map(([k,v])=>[k,v])),rows},null,2))
