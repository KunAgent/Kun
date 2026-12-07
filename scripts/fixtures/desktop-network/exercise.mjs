import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { userInfo } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { connect } from './pipe.mjs'

const { KUN_TEST_HOST: hostNet, KUN_TEST_VIEWER: viewerNet, KUN_TEST_ROUTER: router } = process.env
const pkg = resolve(process.env.KUN_NETWORK_PACKAGE || '../../../node_modules/@kun/control-runtime')
const { RemoteDesktopService } = await import(pathToFileURL(join(pkg, 'dist/desktop.js')))
const control = join(pkg, 'baselines/win32-x64')
const helper = resolve('turn-fixture')
execFileSync('go', ['build', '-o', helper, '.'], { cwd: '../turn-relay' })
const children = []
function launch(net, args) {
  const child = spawn('sudo', ['ip','netns','exec',net,'runuser','-u',userInfo().username,'--',...args],
    { stdio:['pipe','pipe','inherit'] })
  children.push(child)
  return child
}
async function relay() {
  const credential = randomUUID()
  const child = launch(router, ['env','KUN_FIXTURE_ROUTER=1','KUN_FIXTURE_TURN_SECRET='+credential,helper])
  const exit = once(child,'exit')
  const [data] = await Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error('relay startup failed')})])
  return { server:{ urls:'turn:'+data.toString().trim(), username:'fixture', credential },
    async stop(){child.stdin.end();await exit} }
}
function browser(net, role, handle) {
  const child = launch(net, [process.execPath,resolve('browser.mjs'),role,control])
  const ready = Promise.withResolvers()
  child.once('exit',()=>ready.reject(Error(role+' exited')))
  const call = connect(child.stdout,child.stdin,(method,...args)=>method==='ready'?ready.resolve():handle(method,...args))
  return {call,ready:ready.promise}
}
const network = (...args) => execFileSync('sudo',['ip',...args])
const forward = enabled => network('netns','exec',router,'sysctl','-qw','net.ipv4.ip_forward='+Number(enabled))
let service, held=false, inputs=0, captureEvent
const replies=new Map(), diagnostics=[]
const timeout=setTimeout(()=>{for(const child of children)child.stdin.end();process.exit(2)},100000)
try {
  const first=await relay(), second=await relay()
  let selected=first
  const ice=()=>[selected.server]
  const capture=browser(hostNet,'capture',(method,value)=>{
    if(method==='event')captureEvent?.(value)
    if(method==='reply'){
      const pending=replies.get(value.id)
      replies.delete(value.id)
      if(value.error)pending?.reject(Error(value.error))
      else pending?.resolve(value.value)
    }
  })
  const authority={accountId:'owner',deviceId:'viewer',hostId:'host',authorizationId:'fixture',purpose:'desktop',
    scopes:['desktop.view','desktop.control'],current:()=>true,emit:value=>{void viewer.call('deliver',{type:'desktop',value}).catch(()=>{})}}
  const viewer=browser(viewerNet,'viewer',(method,...args)=>{
    if(method==='ice')return {schemaVersion:1,iceServers:ice(),expiresAt:Date.now()+600000}
    if(method==='invoke')return service.invoke(args[0],args[1],authority)
  })
  await Promise.all([capture.ready,viewer.ready])
  const command=async(operation,params={})=>{
    const id=randomUUID(), reply=Promise.withResolvers()
    replies.set(id,reply)
    try {
      const [,value] = await Promise.all([capture.call('deliver',{id,operation,params}),reply.promise])
      return value
    } catch (error) {
      console.error('Capture operation failed', operation, error.message, params.label ?? '')
      throw error
    } finally { replies.delete(id) }
  }
  const noop=async()=>{}
  service=new RemoteDesktopService({
    supported:()=>true, now:()=>performance.now(), id:randomUUID, ice, authorizeOrigin:noop,
    displays:()=>[{id:1,primary:true,label:'Fixture',fingerprint:'screen',pixelWidth:1280,pixelHeight:720,rotation:0}],
    permissions:async()=>({screenRecording:'granted',accessibility:'granted'}),
    diagnostic:event=>diagnostics.push(event),
    arbiter:{acquire(){held=true},release(){held=false},owns:()=>held},
    input:()=>({start:noop,stop:noop,release:noop,lease:noop,input:async data=>{if(data.type==='pointer.move')inputs++}}),
    capture:(_id,receive)=>{
      captureEvent=receive
      return {open:noop,identity:async()=>({pid:1,birth:'1:1'}),
        start:(iceServers,quality)=>command('start',{iceServers,quality,source:'display',audioSource:'none'}),
        answer:answer=>command('answer',{answer}),ice:candidates=>command('ice',{candidates}),
        quality:quality=>command('quality',{quality}),send:(label,data,remainingMs)=>command('send',{label,data,remainingMs}),
        stop:()=>command('stop')}
    }
  })
  await service.configureRemoteAccess(true)
  await capture.call('load')
  await viewer.call('load')
  async function wait(label,check){
    const deadline=Date.now()+16000
    let state
    do {
      state=await viewer.call('state')
      if(check(state))return state
      if(state.mode==='连接已结束')break
      await delay(80)
    }while(Date.now()<deadline)
    throw Error(label+' '+JSON.stringify({state,diagnostics}))
  }
  async function useInput(){
    await viewer.call('click','control')
    await wait('explicit control',s=>s.control)
    const before=inputs
    await viewer.call('move')
    await wait('mouse delivered',()=>inputs>before)
  }
  const direct=await wait('direct between subnets',s=>s.ready && s.stats.includes('直连'))
  await useInput()
  const switched=Date.now()
  forward(false)
  network('-n',viewerNet,'link','set','p2','down')
  network('-n',viewerNet,'link','set','p3','up')
  network('-n',viewerNet,'route','replace','default','via','10.77.3.1','dev','p3')
  const relayed=await wait('new subnet via TURN',s=>s.ready && !s.control && s.track!==direct.track && s.stats.includes('TURN 中继') && s.frames>direct.frames+6)
  const networkRecoveryMs=Date.now()-switched
  await useInput()
  selected=second
  const cut=Date.now()
  await first.stop()
  const recovered=await wait('replacement TURN',s=>s.ready && !s.control && s.track!==relayed.track && s.stats.includes('TURN 中继') && s.frames>relayed.frames+6)
  const relayRecoveryMs=Date.now()-cut
  await useInput()
  forward(true)
  await viewer.call('click','switch-route')
  const restored=await wait('new direct path',s=>s.control && s.track!==recovered.track && s.stats.includes('直连') && s.frames>recovered.frames+6)
  const before=inputs
  await viewer.call('move')
  await wait('final input',()=>inputs>before)
  service.authorityChanged(authority.deviceId)
  await wait('revocation closes the session',s=>!s.control && !s.ready && s.mode==='连接已结束')
  assert.equal((await service.status()).active, undefined)
  assert.ok(diagnostics.some(event=>event.event==='ended' && event.category==='authorization'))
  console.log(JSON.stringify({crossSubnet:true,networkRecoveryMs,relayRecoveryMs,inputs,frames:restored.frames,returnedDirect:true,revocationClosed:true,diagnostics}))
} finally {
  clearTimeout(timeout)
  await service?.stopAll('user_ended').catch(()=>{})
  for (const child of children) child.stdin.end()
}
