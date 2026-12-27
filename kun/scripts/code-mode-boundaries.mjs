// node kun/scripts/code-mode-boundaries.mjs [compiled directory relative to kun/] [--baseline]
import { mkdtempSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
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
const cost = obj => estimator.estimateText(JSON.stringify(obj))
const workspace = realpathSync(mkdtempSync(join(tmpdir(),'kun-bounds-')))
const provider = codeModeProvider(() => true)
const host = new LocalToolHost({registry:new CapabilityRegistry([provider,
  {...provider,id:'builtin',tools:buildBuiltinLocalTools()}])})
const ctx = {threadId:'bench',turnId:'v',workspace,agentSurface:'code',threadMode:'agent',
  clientSurface:'gui',sandboxMode:'workspace-write',approvalPolicy:'on-request',
  abortSignal:new AbortController().signal,awaitApproval:async () => 'deny'}
let seq = 0
try {
  const tools = await host.listTools(ctx)
  const spec = presentCodeMode(tools,tools,true).find(t => t.name === 'code_mode')
  const schema = estimator.estimateText([spec.name,spec.description,JSON.stringify(spec.inputSchema)].join('\n'))
  async function call(toolName,args) {
    const {item} = await host.execute({toolName,arguments:args,callId:String(++seq),toolKind:'tool_call'},
      {...ctx,codeModeGrant:{methods:available(tools),remaining:1,breaker:new ToolStormBreaker()}})
    return {result:item.output,cost:cost({toolName,arguments:args})+cost(item.output)}
  }
  const code = source => call('code_mode',{code:source})
  const scale = []
  for (const size of [32,1024,8192]) {
    let native = 0
    for (let i=1;i<=20;i++) {
      const path = `${size}-${i}.txt`
      writeFileSync(join(workspace,path),'a'.repeat(size))
      const r = await call('read',{path})
      assert.equal(r.result.content.length,size)
      native += r.cost
      if (![1,2,5,10,20].includes(i)) continue
      const cm = await code(`let n=0;for(let i=1;i<=${i};i++)n+=(await kun.read({path:'${size}-'+i+'.txt'})).content.length;return n`)
      assert.equal(cm.result.value,size*i)
      scale.push({size,files:i,native,code:cm.cost+schema})
    }
  }
  mkdirSync(join(workspace,'unicode'))
  writeFileSync(join(workspace,'unicode','🦊.txt'),'fox')
  const checks = []
  for (const [name,source,expected] of [
    ['unicode literal',`return (await kun.glob({path:'unicode',pattern:'🦊.txt'})).matches.length`,1],
    ['unicode wildcard',`return (await kun.glob({path:'unicode',pattern:'?.txt'})).matches.length`,1],
    ['nonfinite','return {avg:0/0}','error'],['missing','return {n:undefined}','error'],
    ['set','return new Set([1,2])','error'],['map','return new Map([[1,2]])','error'],
    ['nested promise','return [Promise.resolve(1)]','error'],['sparse','return Array(2)','error'],
    ['json','return [null,false,0,{},[]]',[null,false,0,{},[]]],
    ['limit','return (await kun.glob({pattern:"*.txt",limit:5})).matches.length','incomplete'],
    ['21 calls','for(let i=0;i<21;i++)await kun.ls({limit:1});return 1','error'],
    ['too large',`return 'a'.repeat(17000)`,'error']
  ]) {
    const {result:r} = await code(source)
    const actual = !r.ok ? 'error' : r.summary.incomplete ? 'incomplete' : r.value
    checks.push({name,actual,reason:r.code,pass:isDeepStrictEqual(actual,expected)})
  }
  console.log(JSON.stringify({schema,scale,checks},null,2))
  if (!process.argv.includes('--baseline')) assert.ok(checks.every(c=>c.pass))
} finally { rmSync(workspace,{recursive:true,force:true}) }
