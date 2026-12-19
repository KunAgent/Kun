import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComputerAccessService } from './service'
import { DesktopUnlockCoordinator } from '../remote-desktop/desktop-unlock'
import { DesktopActivityGate } from '../remote-desktop/activity-gate'
import { DESKTOP_DEVICE_CAPABILITY, DESKTOP_SCOPED_CAPABILITY, type ClientDependencies, type Socket, type Frame } from '@kun/remote-protocol'

const host = '11111111-1111-4111-8111-111111111111', controller = '22222222-2222-4222-8222-222222222222'
const target = '33333333-3333-4333-8333-333333333333', owner = '44444444-4444-4444-8444-444444444444', grant = '55555555-5555-4555-8555-555555555555'
const alive: ComputerAccessService[] = []
it('unlocks through an existing computer grant after the video has ended, with no password in relay calls', async () => {
  const f = fixture()
  await f.service.open(target)
  const pinned = f.service.returnPermission(target)
  await expect(f.service.macRecovery(target, pinned)).rejects.toThrow('DESKTOP_BUSY')
  await expect(f.service.invoke('desktop.unlock.prepare', {})).rejects.toThrow('DESKTOP_UNSUPPORTED')
  f.respond(async () => ({ state: 'ended', startId: 'locked', reason: 'host_inactive', confirmed: true }))
  await f.service.invoke('desktop.session.start', { startId: 'locked', origin: { kind: 'device', id: target },
    displayToken: 'display', displayRevision: 'revision', quality: 'balanced' })
  expect(f.service.status().active).toBeUndefined()
  let locked = true
  const password = '  synthetic password 测试  '
  const authority = { accountId: owner, hostId: target, deviceId: controller, purpose: 'desktop' as const,
    authorizationId: grant, scopes: ['desktop.view','desktop.control','desktop.unlock'], current: pinned, emit() {} }
  const state = () => ({ lockState: locked ? 'locked' as const : 'unlocked' as const, inputReady: true })
  const host = new DesktopUnlockCoordinator({
    supported: () => true, readLockState: async () => state(),
    runUnlock: async value => { expect(value).toBe(password); locked = false }
  })
  f.respond(async (method, params) => {
    if (method === 'desktop.unlock.status') return { ...state(), unlockAllowed: locked }
    if (method === 'desktop.access.get') return { supported: true, enabled: true, busy: false,
      viewAllowed: true, controlAllowed: true, capabilities: [DESKTOP_DEVICE_CAPABILITY, DESKTOP_SCOPED_CAPABILITY, 'desktop.unlock.v1'] }
    if (method === 'desktop.unlock.prepare') return host.prepare(authority)
    if (method === 'desktop.unlock.submit') return host.submit(authority, params)
    throw Error('Unexpected request')
  })
  const recovery = await f.service.macRecovery(target, pinned)
  expect(await recovery.status()).toBe('ready')
  await recovery.submit(password)
  expect(locked).toBe(false)
  expect(JSON.stringify(f.invokes)).not.toContain(password)
  expect(f.invokes.filter(call => call.method === 'desktop.unlock.submit')).toHaveLength(1)
  expect(f.invokes.some(call => call.method === 'desktop.control.acquire')).toBe(false)
  f.revoke()
  await expect(f.service.macRecovery(target, pinned)).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
})

it('never starts password recovery for Windows, lost focus or a replaced account', async () => {
  const f = fixture('max', true, 'windows')
  await f.service.open(target)
  const pinned = f.service.returnPermission(target)
  await f.service.close()
  await expect(f.service.macRecovery(target, pinned)).rejects.toThrow('DESKTOP_UNLOCK_UNAVAILABLE')
  await expect(f.service.macRecovery(target, () => false)).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
  await f.service.reset()
  await expect(f.service.macRecovery(target, pinned)).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
  expect(f.invokes.some(call => call.method.startsWith('desktop.unlock.'))).toBe(false)
})
afterEach(async () => { for (const service of alive.splice(0)) await service.dispose() })
function fixture(tier = 'max', initiallyPaired = true, remotePlatform = 'macos',
  routing?: { origin: string; routeRelay?(deps: ClientDependencies): ClientDependencies }) {
  const calls: Array<{path:string; device:string; body:any; routing:string|null}> = [], invokes: any[] = []
  const gate = new DesktopActivityGate()
  let online: Socket | undefined, denyStop = false, currentSession: any
  let paired = initiallyPaired, approvePair = true, preflightDenials = 0, preflightCode = 'REMOTE_SCOPE_REQUIRED'
  let respond: ((method: string, params: any) => Promise<unknown>) | undefined
  let pairingDelay: Promise<void> | undefined
  let requireGrantForTicket = false, helloDelayMs = 0, presence: boolean | null = true
  const frame = (value: Frame) => online?.onmessage?.({data:JSON.stringify({v:1,...value})})
  const openSystemLogin = vi.fn(async () => {})
  const service = new ComputerAccessService({ supported:true, name:'Local Mac', origin:'https://api.example.test', gate, openSystemLogin, ...routing,
    account: { getState:async()=>({status:'authenticated',user:{id:owner}}),accessToken:async()=>'token',onState:()=>()=>{},onSessionEnding:()=>()=>{} } as any,
    identity:async(_owner,role)=>({id:role==='host'?host:controller,credential:'a'.repeat(64)}),
    fetch:async(input,init)=>{
      const path=new URL(String(input)).pathname, body=init?.body?JSON.parse(String(init.body)):null
      const headers = new Headers(init?.headers)
      calls.push({path,body,device:headers.get('X-Kun-Device')!,routing:headers.get('X-Kun-Relay-Routing')})
      if (path.endsWith('/desktop/pairings') && init?.method === 'POST') {
        await pairingDelay
        if (approvePair) paired = true
        frame({kind:'resync_required',src:target,payload:{reason:'permissions_changed'}})
      }
      if (path.endsWith('/relay-tickets') && requireGrantForTicket && !paired) {
        return Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 })
      }
      const payload = path.endsWith('/entitlements') ? {version:1,userId:owner,tier,effectiveTier:tier,status:tier==='free'?'free':'active',expiresAt:null,checkedAt:new Date().toISOString(),revision:1,features:{mobileRemote:tier!=='free',personalAssistant:['pro','max'].includes(tier)}}
        : path.endsWith('/capabilities') ? {desktop:{computerAccess:true}}
        : path.endsWith('/desktop/devices') ? {devices:[{id:target,installationId:target,name:'Remote Mac',platform:remotePlatform,enabled:true,supported:true,online:presence,grantId:paired?grant:null}]}
        : path.endsWith('/relay-tickets') ? {ticket:'ticket',url:'wss://api.example.test/api/remote/v1/ws'}
        : {ok:true}
      return Response.json(payload)
    },
    socket:()=>{
      const socket: Socket = {onopen:null,onmessage:null,onerror:null,onclose:null,close(){},send(raw){
        const value=JSON.parse(raw)
        if(value.kind!=='invoke') return
        invokes.push(value.payload)
        const {method,params}=value.payload
        if (respond) {
          void respond(method, params).then(payload => frame({kind:'result',src:target,id:value.id,payload}))
          return
        }
        let payload:any
        if(method==='desktop.access.get' && preflightDenials-- > 0) payload={error:{code:preflightCode}}
        else if(method==='desktop.access.get') payload={capabilities:[DESKTOP_DEVICE_CAPABILITY,DESKTOP_SCOPED_CAPABILITY],supported:true,enabled:true,viewAllowed:true,controlAllowed:true,busy:false}
        else if(method==='desktop.session.start') {
          currentSession={schemaVersion:1,startId:params.startId,sessionId:'session',epoch:1,authorizationId:'authority',origin:params.origin,
            display:{token:'display',revision:'revision',pixelWidth:1280,pixelHeight:720,rotation:0},mode:'view',controlAllowed:true,heartbeatMs:2000,setupTimeoutMs:15000,expiresInMs:6000}
          payload={state:'negotiating',session:currentSession,offer:{type:'offer',sdp:'v=0\r\n'}}
        } else if(method==='desktop.session.stop') payload=denyStop?{error:{code:'DESKTOP_CLEANUP_UNCONFIRMED'}}:{state:'ended',startId:currentSession.startId,sessionId:'session',reason:'user_ended',confirmed:true}
        else if(method==='desktop.session.get') payload=denyStop?{state:'viewing',session:currentSession}:{state:'ended',startId:currentSession.startId,sessionId:'session',reason:'user_ended',confirmed:true}
        else payload={mode:'view',controlEpoch:2}
        queueMicrotask(()=>frame({kind:'result',src:target,id:value.id,payload}))
      }}
      online=socket
      if (helloDelayMs > 0) setTimeout(()=>frame({kind:'hello',payload:{leaseExpiresAt:Date.now()+60000}}), helloDelayMs)
      else queueMicrotask(()=>frame({kind:'hello',payload:{leaseExpiresAt:Date.now()+60000}}))
      return socket
    }
  })
  alive.push(service)
  return {service,gate,calls,invokes,frame,openSystemLogin,respond:(fn:typeof respond)=>{respond=fn},denyStop:(value:boolean)=>{denyStop=value},setTier:(value:string)=>{tier=value},
    revoke:()=>{paired=false},delayPair:(value:Promise<void>)=>{pairingDelay=value},approvePair:(value:boolean)=>{approvePair=value},
    requireGrantForTicket:(value:boolean)=>{requireGrantForTicket=value},delayHello:(ms:number)=>{helloDelayMs=ms},
    denyPreflight:(count:number,code:string)=>{preflightDenials=count;preflightCode=code},presence:(value:boolean|null)=>{presence=value}}
}
describe('trusted computer controller',()=>{
  it.each([
    ['https://api-kun-server.com', true, true],
    ['https://api-kun-server.com', false, false],
    ['https://api.example.test', true, false]
  ] as const)('negotiates a route only on an enabled official controller (%s, %s)', async (origin, enabled, expected) => {
    const routeRelay = vi.fn((deps: ClientDependencies) => deps)
    const f = fixture('max', true, 'macos', { origin, routeRelay: enabled ? routeRelay : undefined })
    await f.service.refresh()
    await vi.waitFor(() => expect(f.calls.some(c => c.path.endsWith('/relay-tickets'))).toBe(true))
    expect(f.calls[0].path).toBe('/api/account/v1/entitlements')
    expect(routeRelay).toHaveBeenCalledTimes(expected ? 1 : 0)
    expect(f.calls.filter(c => c.routing).map(c => [c.path, c.device, c.routing]))
      .toEqual(expected ? [['/api/remote/v1/relay-tickets', controller, '1']] : [])
  })

  it('rechecks the original pairing on return and never requests a replacement grant', async () => {
    const f = fixture()
    await f.service.open(target)
    const allowed = f.service.returnPermission(target)
    await f.service.close()
    await expect(f.service.open(target, allowed)).resolves.toMatchObject({ hostId: target })
    await f.service.close()
    f.revoke()
    await expect(f.service.open(target, allowed)).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
    expect(f.calls.some(call => call.path.endsWith('/desktop/pairings'))).toBe(false)
    expect(f.gate.busy()).toBe(false)
  })
  it('a prior viewer cannot resume after resetting the account or losing focus during discovery', async () => {
    const f = fixture()
    await f.service.open(target)
    const allowed = f.service.returnPermission(target)
    await f.service.reset()
    await expect(f.service.open(target, allowed)).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
    let first = true
    await expect(f.service.open(target, () => { const ok = first; first = false; return ok })).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
    expect(f.gate.busy()).toBe(false)
  })
  it('derives the system client from an account-directory device, including a locked or offline PC',async()=>{
    const f=fixture('max',true,'windows')
    f.presence(false)
    await f.service.systemLogin(target,'work-pc.local',()=>true)
    expect(f.openSystemLogin).toHaveBeenCalledWith('rdp','work-pc.local',expect.any(Function))
    await expect(f.service.systemLogin(controller,'work-pc.local',()=>true)).rejects.toThrow('DESKTOP_UNSUPPORTED')
    expect(f.openSystemLogin).toHaveBeenCalledTimes(1)
  })
  for (const tier of ['free','plus','pro']) it(`blocks ${tier} before creating or registering controller credentials`,async()=>{
    const f=fixture(tier)
    await expect(f.service.refresh()).rejects.toMatchObject({code:'vip_computer_remote_required',status:403})
    expect(f.calls.every(call=>call.path.endsWith('/entitlements'))).toBe(true)
    expect(f.gate.busy()).toBe(false)
  })
  it('rejects an old login snapshot before registering any identity under a new account',async()=>{
    let resolve!: (value: any) => void, observe!: (value: any) => void
    const identity=vi.fn(), fetcher=vi.fn()
    const service=new ComputerAccessService({supported:true,name:'Mac',origin:'https://api.example.test',identity,fetch:fetcher,
      account:{getState:()=>new Promise(done=>{resolve=done}),accessToken:async()=>'new-token',onState:(listener:(value:unknown)=>void)=>{observe=listener;return()=>{}},onSessionEnding:()=>()=>{}} as any,
      socket:()=>{throw Error('unexpected socket')}})
    alive.push(service)
    const loading=service.refresh()
    observe({status:'authenticated',user:{id:target}})
    resolve({status:'authenticated',user:{id:owner}})
    await expect(loading).rejects.toThrow('ACCOUNT_CHANGED')
    expect(identity).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled()
  })
  it('keeps the existing host identity off and registers a separate controller endpoint',async()=>{
    const f=fixture();await f.service.refresh();await new Promise(resolve=>setTimeout(resolve,10))
    expect(f.calls.find(call=>call.path.endsWith('/desktop/controller'))).toMatchObject({device:host,body:{deviceId:controller}})
    expect(f.calls.find(call=>call.path.endsWith('/desktop/devices'))?.device).toBe(controller)
    expect(f.calls.some(call=>call.path.endsWith('/devices/enabled'))).toBe(false)
    await f.service.open(target);expect(f.gate.outgoing()).toBe(true)
    await expect(f.service.invoke('desktop.session.start',{startId:'start',origin:{kind:'device',id:host},displayToken:'display',displayRevision:'revision',quality:'balanced'})).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
    await expect(f.service.invoke('catalog.get' as any,{})).rejects.toThrow('DESKTOP_UNSUPPORTED')
    await f.service.close();expect(f.gate.busy()).toBe(false)
  })
  it.each(['windows','linux'])('opens a %s host and registers the real controller installation platform', async platform => {
    const f = fixture('max', true, platform)
    await f.service.refresh()
    await new Promise(resolve => setTimeout(resolve, 10))
    await f.service.open(target)
    const actual = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
    expect(f.calls.find(call => call.path.endsWith('/devices') && call.body?.role === 'host')?.body.platform).toBe(actual)
    expect(f.service.status().devices[0].platform).toBe(platform)
    await f.service.close()
  })
  it.each(['REMOTE_SCOPE_REQUIRED','RESULT_UNKNOWN','DEVICE_OFFLINE'])('connects an unpaired computer in one action despite preflight %s', async code=>{
    const f=fixture('max',false)
    await f.service.refresh();await new Promise(resolve=>setTimeout(resolve,10))
    f.denyPreflight(1,code)
    await expect(f.service.open(target)).resolves.toEqual({hostId:target,name:'Remote Mac',systemLogin:'vnc'})
    expect(f.calls.filter(call=>call.path.endsWith('/desktop/pairings'))).toEqual([expect.objectContaining({device:controller,body:{hostId:target}})])
    expect(f.gate.outgoing()).toBe(true)
    expect(f.invokes.every(call=>call.method==='desktop.access.get')).toBe(true)
  })
  it('connects an unpaired computer directly when relay tickets require an active grant first', async()=>{
    const f=fixture('max',false)
    f.requireGrantForTicket(true)
    await f.service.refresh();await new Promise(resolve=>setTimeout(resolve,10))
    expect(f.service.status().online).toBe(false)
    await expect(f.service.open(target)).resolves.toEqual({hostId:target,name:'Remote Mac',systemLogin:'vnc'})
    expect(f.service.status().online).toBe(true)
    expect(f.calls.filter(call=>call.path.endsWith('/desktop/pairings'))).toHaveLength(1)
  })
  it('waits for an in-flight controller relay handshake instead of throwing DEVICE_OFFLINE', async()=>{
    const f=fixture('max',true)
    f.delayHello(40)
    await expect(f.service.open(target)).resolves.toEqual({hostId:target,name:'Remote Mac',systemLogin:'vnc'})
    expect(f.service.status().online).toBe(true)
  })
  it('probes unknown presence and waits for a paired host to rejoin without creating another pairing', async()=>{
    const f = fixture()
    f.presence(null)
    f.denyPreflight(1, 'DEVICE_OFFLINE')
    await expect(f.service.open(target)).resolves.toMatchObject({hostId:target})
    expect(f.invokes.map(call => call.method)).toEqual(['desktop.access.get', 'desktop.access.get'])
    expect(f.calls.filter(call => call.path.endsWith('/desktop/devices'))).toHaveLength(1)
    expect(f.calls.some(call => call.path.endsWith('/desktop/pairings'))).toBe(false)
  })
  it('keeps confirmed offline devices out of the handshake and surfaces an existing grant denial immediately', async()=>{
    const f = fixture()
    f.presence(false)
    await expect(f.service.open(target)).rejects.toThrow('DEVICE_OFFLINE')
    expect(f.invokes).toHaveLength(0)
    f.presence(true)
    f.denyPreflight(1, 'REMOTE_SCOPE_REQUIRED')
    await expect(f.service.open(target)).rejects.toThrow('REMOTE_SCOPE_REQUIRED')
    expect(f.invokes).toHaveLength(1)
    expect(f.gate.busy()).toBe(false)
  })
  it('does not complete an automatic connection after cancellation during pairing', async()=>{
    const f=fixture('max',false)
    await f.service.refresh();await new Promise(resolve=>setTimeout(resolve,10))
    let resolve!:()=>void
    f.delayPair(new Promise(done=>{resolve=done}))
    const pending=f.service.open(target)
    const rejected=expect(pending).rejects.toThrow('DESKTOP_SESSION_EXPIRED')
    await vi.waitFor(()=>expect(f.calls.some(call=>call.path.endsWith('/desktop/pairings'))).toBe(true))
    await f.service.close();resolve();await rejected
    expect(f.gate.busy()).toBe(false)
    expect(f.invokes).toEqual([])
  })
  it('times out legacy or revoked hosts without leaving an active connection', async()=>{
    const f=fixture('max',false)
    await f.service.refresh();await new Promise(resolve=>setTimeout(resolve,10))
    vi.useFakeTimers()
    try {
      f.approvePair(false)
      const pending=f.service.open(target)
      const rejected=expect(pending).rejects.toThrow('AUTHORIZATION_NOT_READY')
      await vi.advanceTimersByTimeAsync(20500);await rejected
      expect(f.gate.busy()).toBe(false)
      expect(f.service.status().active).toBeUndefined()
    } finally { vi.useRealTimers() }
  })
  it('refuses to start if the grant disappeared while the user was choosing a display', async () => {
    const f = fixture()
    await f.service.open(target)
    f.revoke()
    await expect(f.service.invoke('desktop.session.start', {
      startId: 'start', origin: { kind: 'device', id: target }, displayToken: 'display', displayRevision: 'revision', quality: 'balanced'
    })).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
    expect(f.invokes.some(call => call.method === 'desktop.session.start')).toBe(false)
    expect(f.calls.some(call => call.path.endsWith('/desktop/pairings'))).toBe(false)
    await f.service.close()
    expect(f.gate.busy()).toBe(false)
  })
  it('retains the cleanup gate until a matching authoritative ended result arrives',async()=>{
    const f=fixture();await f.service.refresh();await new Promise(resolve=>setTimeout(resolve,10));await f.service.open(target)
    await f.service.invoke('desktop.session.start',{startId:'start',origin:{kind:'device',id:target},displayToken:'display',displayRevision:'revision',quality:'balanced'})
    f.denyStop(true);await f.service.close()
    expect(f.service.status().active?.phase).toBe('unconfirmed');expect(f.gate.busy()).toBe(true)
    f.frame({kind:'event',src:host,payload:{event:'desktop.session.ended',startId:'start',sessionId:'session',epoch:1,confirmed:true,reason:'forged'}})
    expect(f.gate.busy()).toBe(true)
    await expect(f.service.open(target)).rejects.toThrow('DESKTOP_CLEANUP_UNCONFIRMED')
    f.denyStop(false);await f.service.confirmClosed()
    expect(f.service.status().active).toBeUndefined();expect(f.gate.busy()).toBe(false)
  })
  it('rechecks control intent after membership refresh and before relay dispatch', async () => {
    const f = fixture()
    await f.service.open(target)
    await f.service.invoke('desktop.session.start', { startId: 'start', origin: { kind: 'device', id: target },
      displayToken: 'display', displayRevision: 'revision', quality: 'balanced' })
    let focused = true
    const acquiring = f.service.invoke('desktop.control.acquire', { sessionId: 'session', epoch: 1 }, undefined, () => focused)
    focused = false
    await expect(acquiring).rejects.toThrow('DESKTOP_WINDOW_INACTIVE')
    expect(f.invokes.some(call => call.method === 'desktop.control.acquire')).toBe(false)
    expect(f.service.status().active?.phase).toBe('connected')
  })
  it('checks a fresh Max entitlement before acquisition and closes the existing session on downgrade',async()=>{
    const f=fixture();await f.service.refresh();await new Promise(resolve=>setTimeout(resolve,10));await f.service.open(target)
    await f.service.invoke('desktop.session.start',{startId:'start',origin:{kind:'device',id:target},displayToken:'display',displayRevision:'revision',quality:'balanced'})
    f.setTier('pro')
    await expect(f.service.invoke('desktop.control.acquire',{sessionId:'session',epoch:1})).rejects.toThrow('vip_computer_remote_required')
    await vi.waitFor(()=>expect(f.service.status().active).toBeUndefined())
    expect(f.invokes.some(call=>call.method==='desktop.control.acquire')).toBe(false)
    expect(f.gate.busy()).toBe(false)
  })
})
