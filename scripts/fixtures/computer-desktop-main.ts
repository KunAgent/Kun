import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { ControlDesktop } from '../../src/main/control-host/desktop'
import { startControlProcess, type ControlProcess } from '../../src/main/control-host/process'
import { app, BrowserWindow, ipcMain, screen } from 'electron'
import { RemoteDesktopService, type DesktopEngineDependencies } from '@kun/control-runtime/desktop'
import { ElectronDesktopCapture } from '../../src/main/remote-desktop/capture-host'
import { NativeDesktopInput } from '../../src/main/remote-desktop/native-input'
import { createWindowsPrivacyDisplay } from './windows-privacy-display'
import { createPrivacyDisplay } from './mac-privacy-display'
import { exerciseViewerGameSwitch } from './computer-viewer-game'
import { relay, startRouteTest } from './computer-route-recovery'
import { exerciseAudioRecovery } from './computer-audio-recovery'
import { exerciseViewerQuality } from './computer-viewer-quality'
import { DesktopPerformance } from './computer-performance'
import { createLockedMac } from './computer-mac-unlock'
import { exerciseDisplayRecovery } from './computer-display-recovery'
import { exerciseControlCenter } from './computer-control-center'
import { exerciseViewerSession } from './computer-viewer-session'
import { viewerTitleBar } from '../../src/main/computer-access/viewer-title-bar'
import { bindViewerFullscreen } from '../../src/main/computer-access/fullscreen'
import { COMPUTER_VIEWER_CHANNELS as viewer } from '../../src/shared/computer-viewer-channels'
import { DesktopInputArbiter } from '../../src/main/remote-desktop/input-arbiter'

app.setPath('userData',join(app.getAppPath(),'profile'))
app.on('window-all-closed',()=>{})
let service: RemoteDesktopService, receiver: BrowserWindow, captureWindow: BrowserWindow | undefined
let controlProcess: ControlProcess | undefined
let inputCount=0,releases=0
const states: unknown[]=[]
const privacy = process.env.KUN_FIXTURE_PRIVACY === '1'
const windowsGuard = process.platform === 'win32' && process.env.KUN_FIXTURE_DISPOSABLE_WINDOWS === '1'
const reconnect = process.env.KUN_FIXTURE_RECONNECT === '1'
const nativeGuard = windowsGuard || (reconnect && process.platform === 'darwin')
let leaseRenewals = 0
let privacyDisplay: Awaited<ReturnType<typeof createPrivacyDisplay>> | undefined
const gaming=process.env.KUN_FIXTURE_GAME==='1'
const measureSeconds=Number(process.env.KUN_FIXTURE_SECONDS)||0
const turnPort = Number(process.env.KUN_FIXTURE_TURN_PORT) || 0
const testViewer = process.env.KUN_FIXTURE_VIEWER === '1'
const testQuality = process.env.KUN_FIXTURE_QUALITY === '1'
const testRoutes = process.env.KUN_FIXTURE_ROUTES === '1'
const testAudio = process.env.KUN_FIXTURE_AUDIO_FAILURE === '1'
const lockedMac = process.env.KUN_FIXTURE_MAC_UNLOCK === '1' ? createLockedMac() : undefined
const dropHello = process.env.KUN_FIXTURE_DROP_HELLO === '1'
let droppedHello = false
let routeTest: Awaited<ReturnType<typeof startRouteTest>> | undefined
let fallbackRelay: Awaited<ReturnType<typeof relay>> | undefined
let pulse: ReturnType<typeof setInterval> | undefined
let audioStarts = 0, loseAudio: (() => void) | undefined
const benchmark = process.env.KUN_FIXTURE_PERFORMANCE === '1'
  ? new DesktopPerformance(process.env.KUN_FIXTURE_MEASURE_TURN === '1', process.env.KUN_FIXTURE_ACCELERATE_RENEWAL === '1')
  : undefined
const fullHd = measureSeconds > 0 || testQuality || !!benchmark
if (testViewer) app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
const iceServers = turnPort ? [{urls:'turn:127.0.0.1:' + turnPort,username:'fixture',credential:'loopback-test'}] : []
const authority={accountId:'fixture-owner',deviceId:'fixture-controller',hostId:'fixture-host',...(privacy ? {} : {purpose:'desktop' as const}),
  authorizationId:'fixture-authority',scopes:['desktop.view','desktop.control'],current:()=>true,validForMs:()=>60_000,
  emit:(value:unknown)=>{
    if(privacy && (value as any).event !== 'desktop.signal.ice') states.push(value)
    if(receiver&&!receiver.isDestroyed()) receiver.webContents.send(testViewer ? viewer.event : 'fixture:event', testViewer ? {type:'desktop',value} : value)
  }}
const smokeTimeout = testRoutes || testQuality || benchmark ? 105000 : testViewer || reconnect ? 55000 : 30000
const timeout=setTimeout(()=>finish(Error('computer smoke timed out')),measureSeconds*1000+smokeTimeout)
async function finish(error?:unknown) {
  clearTimeout(timeout); clearInterval(pulse)
  await routeTest?.stop()
  await fallbackRelay?.stop()
  await service?.stopAll('fixture_ended').catch(()=>{})
  await controlProcess?.stop()
  await privacyDisplay?.stop()
  if(error)console.error(error instanceof Error?error.message:String(error), JSON.stringify(states))
  for(const window of BrowserWindow.getAllWindows())window.destroy()
  app.exit(error?1:0)
}
app.whenReady().then(async()=>{
  if (privacy) privacyDisplay = process.platform === 'win32' ? await createWindowsPrivacyDisplay() : await createPrivacyDisplay()
  if (testRoutes) routeTest = await startRouteTest(process.env.KUN_FIXTURE_TURN_BINARY!)
  if (!testRoutes && process.env.KUN_FIXTURE_TURN_BINARY) {
    fallbackRelay = await relay(process.env.KUN_FIXTURE_TURN_BINARY!)
    iceServers.push(fallbackRelay.config)
  }
  const deps:DesktopEngineDependencies={supported:()=>true, privacySupported:()=>privacy, gameSupported:()=>gaming, systemAudioAllowed:()=>gaming, permissions:async()=>({screenRecording:'granted',accessibility:'granted'}),
    displays:()=>[{id:privacyDisplay?.id ?? (nativeGuard ? screen.getPrimaryDisplay().id : 1),primary:true,fingerprint:'synthetic',label:'Synthetic display',pixelWidth:fullHd?1920:320,pixelHeight:fullHd?1080:200,rotation:0},
      ...(testViewer && !privacy ? [{id:2,primary:false,fingerprint:'secondary',label:'Second display',pixelWidth:320,pixelHeight:200,rotation:0}] : [])],
    id:randomUUID,now:()=>performance.now(),ice:async()=>routeTest?.servers() ?? iceServers,arbiter:new DesktopInputArbiter(),diagnostic:value=>states.push(value),
    authorizeOrigin:async(actor,origin)=>{assert.equal(actor.purpose,privacy ? undefined : 'desktop');assert.deepEqual(origin,privacy ? {kind:'code',id:'fixture-thread'} : {kind:'device',id:'fixture-host'})},
    input: lost => {
      // Exercise the Windows helper's lease decoder. Test keystrokes only update the fixture window.
      const guard = nativeGuard ? new NativeDesktopInput(lost) : undefined
      return {
        start: async (displayId, pid, birth) => { await guard?.start(displayId, pid, birth) },
        ready: async () => { await guard?.ready() },
        setupLease: async ms => { await guard?.setupLease(ms) },
        lease: async ms => { await guard?.lease(ms); leaseRenewals++ },
        input: async value => {
          assert.ok(['key','text.commit','pointer.relative','pointer.gameButton'].includes(String(value.type)) ||
            ((testRoutes || benchmark) && value.type === 'pointer.move'))
          if (benchmark && value.type === 'pointer.move') benchmark.arrive(Number(value.x))
          inputCount++
          if (privacyDisplay) await privacyDisplay.green()
        },
        release: async () => { await guard?.release(); releases++ },
        stop: async () => { await guard?.stop(); releases++ }
      }
    },
    capture:(id,receive)=>{
      let frames: ReturnType<typeof setInterval> | undefined
      const portal = process.env.KUN_FIXTURE_PORTAL === '1' ? {
        selection:{grantId:'fixture',width:320,height:200,logicalWidth:320,logicalHeight:200,input:true},
        video:async (send:(data:Buffer,consumed:()=>void)=>void)=>{
          let ready=true,index=0
          frames=setInterval(()=>{
            if(!ready)return
            const data=Buffer.alloc(320*200*3/2,128)
            data.fill(32 + ((index++ * 5) % 180),0,320*200)
            ready=false;send(data,()=>{ready=true})
          },17)
        },
        detach:()=>clearInterval(frames)
      } : undefined
      const capture=new ElectronDesktopCapture(id,event=>{
        if (dropHello && !droppedHello && event.event === 'data') {
          const data = event.value as { label: string; raw: string }
          if (data.label === 'kun.desktop.control.v1' && JSON.parse(data.raw).type === 'hello') {
            droppedHello = true
            return
          }
        }
        receive(event)
      },()=>join(app.getAppPath(),'control'),portal, (samples, lost)=>{
        let timer: ReturnType<typeof setInterval> | undefined, phase=0
        return { async start() {
          if (testAudio && ++audioStarts === 1) { lost(); throw Error('DESKTOP_AUDIO_UNAVAILABLE') }
          loseAudio = () => { clearInterval(timer); lost() }
          timer=setInterval(()=>{
            const pcm=new Float32Array(960*2)
            for(let frame=0;frame<960;frame++) pcm[frame*2]=pcm[frame*2+1]=Math.sin(phase++*Math.PI/55)*0.2
            samples(new Uint8Array(pcm.buffer))
          },20)
        }, async stop(){clearInterval(timer)} }
      }, false)
      const open=capture.open.bind(capture)
      capture.open=async()=>{
        await open()
        captureWindow=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/capture/index.html'))
        assert.ok(captureWindow)
        const scale = screen.getDisplayMatching(captureWindow.getBounds()).scaleFactor
        captureWindow.setContentSize(fullHd ? Math.round(1920 / scale) : 320, fullHd ? Math.round(1080 / scale) : 200)
        if (reconnect) await captureWindow.webContents.executeJavaScript(`(() => {
          const replace = RTCRtpSender.prototype.replaceTrack
          RTCRtpSender.prototype.replaceTrack = async function(track) {
            if (track?.kind === 'video' && !this.track) await new Promise(resolve => setTimeout(resolve, 2850))
            return replace.call(this, track)
          }
        })()`)
        if (privacy) return // Exercise the production approved-screen selector on the synthetic display.
        captureWindow.webContents.session.setDisplayMediaRequestHandler((request,callback)=>{
          assert.equal(request.frame,captureWindow!.webContents.mainFrame);callback({video:request.frame!, ...(request.audioRequested ? { audio:request.frame! } : {})})
        })
        await captureWindow.webContents.executeJavaScript(`(()=>{
          const c=document.createElement('canvas');c.width=${fullHd?1920:320};c.height=${fullHd?1080:200}
          document.body.style.margin='0';Object.assign(c.style,{position:'fixed',inset:'0',width:'100vw',height:'100vh'})
          document.body.appendChild(c)
          const x=c.getContext('2d');let n=0
          function draw(){
            n++;x.fillStyle='#172940';x.fillRect(0,0,c.width,c.height)
            if(${Boolean(testViewer && process.env.KUN_FIXTURE_VIEWER_IMAGES)}) {
              const gradient=x.createLinearGradient(0,0,c.width,c.height)
              gradient.addColorStop(0,'#124b88');gradient.addColorStop(.56,'#52abd1');gradient.addColorStop(1,'#13547c')
              x.fillStyle=gradient;x.fillRect(0,0,c.width,c.height)
              for(let i=0;i<5;i++){
                x.beginPath();x.moveTo(0,90+i*15)
                x.bezierCurveTo(100,190+i*10,200,15+i*25+8*Math.sin(n/30),320,90+i*18)
                x.lineTo(320,200);x.lineTo(0,200);x.fillStyle=['#a1ebec','#68cbd2','#2787a7','#175981','#16365c'][i];x.fill()
              }
              return
            }
            for(let i=0;i<48;i++){
              x.fillStyle='hsl('+((i*13+n)%360)+' 75% 55%)'
              x.fillRect((n*(i%5+2)+i*97)%c.width,(i*83)%c.height,c.width/8,c.height/12)
            }
          }
          draw()
          if(${Boolean(measureSeconds)}) {
            // Request each real canvas frame once. Two independent 60 Hz sampling clocks can otherwise miss frames.
            let sourceTrack, next=performance.now()
            function paint(){
              draw();sourceTrack?.requestFrame()
              next=Math.max(next+1000/60,performance.now());setTimeout(paint,Math.max(0,next-performance.now()))
            }
            paint()
            navigator.mediaDevices.getDisplayMedia=async()=>{
              const stream=c.captureStream(0);sourceTrack=stream.getVideoTracks()[0];sourceTrack.requestFrame()
              return stream
            }
            const Peer=window.RTCPeerConnection
            window.RTCPeerConnection=class extends Peer {
              constructor(...args){super(...args);window.fixturePc=this}
            }
          } else setInterval(draw,${benchmark ? 33 : 100})
        })()`)
      }
      return capture
    }
  }
  if (lockedMac) {
    Object.assign(deps, lockedMac.dependencies)
    authority.scopes.push('desktop.unlock')
  }
  if (privacy || windowsGuard || reconnect || testQuality || testRoutes || testAudio || benchmark || lockedMac) {
    const directory = join(app.getAppPath(), 'control')
    const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))
    const host = new ControlDesktop(deps, async () => controlProcess!.rpc)
    controlProcess = await startControlProcess(directory, manifest, { 'desktop.port': value => host.ports.call(value) },
      (name, value) => {
        if (name === 'desktop.emit') host.emit(value.handle, value.event)
        if (name === 'desktop.diagnostic') states.push(value.value)
      }, () => {})
    await host.attach(controlProcess.rpc)
    pulse = setInterval(() => host.pulse(), 1000)
    service = host
  } else service=new RemoteDesktopService(deps)
  const configured = await service.configureRemoteAccess(true)
  if (testViewer && !privacy) await service.configure({ enabled: true, displayTokens: configured.displays.map(display => display.token),
    ...(testAudio ? { allowGame: true, allowSystemAudio: true } : {}) })
  const testFullscreen = process.env.KUN_FIXTURE_FULLSCREEN === '1'
  const testRelay = process.env.KUN_FIXTURE_RELAY === '1'
  const testLocked = testFullscreen && !testRelay && readFileSync(join(app.getAppPath(), 'control/viewer/index.html'), 'utf8').includes('id="login-recovery"')
  let locked = testLocked
  const title = await viewerTitleBar(join(app.getAppPath(), 'control/viewer/index.html'))
  receiver=new BrowserWindow({...(testViewer ? title.options : {}),width:1180,height:780,show:testFullscreen || !!benchmark || !!lockedMac,webPreferences:{partition:'computer-fixture-receiver',preload:join(app.getAppPath(),'receiver-preload.cjs'),sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}})
  receiver.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false))
  receiver.webContents.session.setPermissionCheckHandler(()=>false)
  receiver.webContents.session.setDisplayMediaRequestHandler((_request,callback)=>callback({}))
  ipcMain.handle(testViewer ? viewer.invoke : 'fixture:invoke', (event, method, params) => {
    assert.equal(event.sender, receiver.webContents)
    if (locked && method === 'desktop.session.start') {
      locked = false
      return { state: 'ended', startId: params.startId, confirmed: true, reason: 'host_inactive' }
    }
    routeTest?.signal(method)
    return service.invoke(method, params, authority)
  })
  ipcMain.handle('fixture:ice', () => iceServers)
  ipcMain.handle('fixture:local-color', (event, kind) => { assert.equal(event.sender,receiver.webContents); return privacyDisplay!.requireColor(kind) })
  ipcMain.handle('fixture:stats',()=>({inputCount,releases,leaseRenewals}))
  ipcMain.handle('fixture:sender-stats', async()=>!captureWindow || captureWindow.isDestroyed() ? null : captureWindow.webContents.executeJavaScript(`(async()=>{
    const pc=window.fixturePc
    const sender=pc?.getSenders().find(s=>s.track?.kind==='video')
    if(!sender)return {}
    const reports=await pc.getStats(), video=[...reports.values()].find(s=>s.type==='outbound-rtp'&&s.kind==='video')
    const source=reports.get(video?.mediaSourceId),transport=reports.get(video?.transportId),pair=reports.get(transport?.selectedCandidatePairId)
    const settings=sender.track.getSettings(), remote=reports.get(video?.remoteId), codec=reports.get(video?.codecId)
    const path=pair && reports.get(pair.localCandidateId)
    const firstCodec=description=>{
      const line=description?.sdp.split('\\r\\n').find(value=>value.startsWith('m=video '))
      const id=line?.split(' ')[3]
      return description?.sdp.split('\\r\\n').filter(value=>value.startsWith('a=rtpmap:'+id+' ')||value.startsWith('a=fmtp:'+id+' ')).join(' ')
    }
    return {framesEncoded:video?.framesEncoded,framesSent:video?.framesSent,encodedWidth:video?.frameWidth,
      encodedHeight:video?.frameHeight,reason:video?.qualityLimitationReason,codec:codec?.mimeType,fmtp:codec?.sdpFmtpLine,
      preferredOffer:firstCodec(pc.localDescription),preferredAnswer:firstCodec(pc.remoteDescription),transport:path?.protocol,route:path?.candidateType,rttMs:1000*(pair?.currentRoundTripTime??0),lost:remote?.packetsLost,
      sourceFps:source?.framesPerSecond,encoder:video?.encoderImplementation,hardware:video?.powerEfficientEncoder,
      sourceFrames:source?.frames,sourceWidth:settings.width,sourceHeight:settings.height,
      bitrateBudget:pair?.availableOutgoingBitrate,targetBitrate:video?.targetBitrate, maxBitrate:sender.getParameters().encodings[0]?.maxBitrate}
  })()`))
  ipcMain.on('fixture:fail',(_event,value)=>{void finish(Error(value))})
  ipcMain.on('fixture:complete',async(event,value)=>{
    try {
      assert.equal(event.sender,receiver.webContents);assert.equal(value.phase,'ended')
      assert.ok(inputCount>=3);assert.ok(releases>0);assert.equal((await service.status()).active,undefined)
      assert.ok(captureWindow?.isDestroyed())
      if (privacyDisplay) await privacyDisplay.requireColor('green')
      console.log(JSON.stringify({computerDesktop:true,privacyScreen:privacy,abruptDisconnect:value.abruptDisconnect===true,electron:process.versions.electron,realFrames:value.frames,viewBeforeControl:true,inputCount,keyboardReleased:true,hostCleanupConfirmed:true,portalFrames:process.env.KUN_FIXTURE_PORTAL==='1',gameAudio:value.gameAudio,measurement:value.measurement,states}))
      await finish()
    } catch(error){await finish(error)}
  })
  if(testViewer){
    const config = {titleBar:title.frame, hostId:'fixture-host', name:'Studio-Mac.local', gameSupported:true, fullscreen:false, systemLogin:title.frame ? 'vnc' : 'rdp'}
    if (benchmark?.relay) Object.assign(config, { forceRelay: true })
    if (lockedMac) {
      config.systemLogin = 'vnc'
      lockedMac.bind(receiver, (method, params) => service.invoke(method, params, authority))
    }
    // Create the stand-in before the viewer starts its short foreground lease.
    const loginClient = testLocked && title.frame ? new BrowserWindow({ show: false, width: 320, height: 220, title: 'Sign-in fixture' }) : undefined
    ipcMain.handle(viewer.systemLogin, async (event, address) => {
      assert.equal(event.sender, receiver.webContents)
      const returning = title.frame && !(await service.status()).active
      assert.equal(address, returning ? config.name : 'office-pc.local:3389')
      if (returning) {
        // Simulate the local OS client taking focus, without contacting any computer.
        assert.ok(loginClient)
        loginClient.show()
        loginClient.focus()
        await new Promise(resolve => setTimeout(resolve, 200))
        loginClient.hide()
        receiver.show()
        if (process.platform === 'darwin') app.focus({ steal: true })
        receiver.focus()
      }
    })
    let firstIceFailure = (testFullscreen || testRelay) && !testLocked
    const toggle = bindViewerFullscreen(receiver, active => receiver.webContents.send(viewer.event, {type:'fullscreen',active}))
    ipcMain.handle(viewer.fullscreen, (_event, active) => toggle(active))
    ipcMain.handle(viewer.configuration, () => config)
    ipcMain.handle(viewer.ice, () => {
      if (firstIceFailure) { firstIceFailure = false; throw Error('DESKTOP_ICE_UNAVAILABLE') }
      return {schemaVersion:1, iceServers:routeTest?.servers() ?? iceServers, expiresAt:benchmark?.expiry() ?? Date.now()+(routeTest ? 70000 : 600000)}
    })
    let pauseHeartbeatsUntil = 0
    ipcMain.on(viewer.heartbeat, event => {
      if (performance.now() >= pauseHeartbeatsUntil) event.sender.send(viewer.event, {type:'lease',validForMs:1500})
    })
    ipcMain.handle(viewer.restart,async()=>{assert.equal((await service.status()).active,undefined);return config})
    await receiver.loadFile(join(app.getAppPath(),'control/viewer/index.html'))
    if (testQuality || routeTest || testAudio || benchmark || lockedMac) {
      const result = lockedMac ? await lockedMac.exercise(receiver, () => service.stopAll('host_inactive'))
        : benchmark ? await benchmark.measure(receiver)
        : routeTest ? await routeTest.exercise(receiver, () => inputCount)
        : testAudio ? await exerciseAudioRecovery(receiver, () => loseAudio!())
        : await exerciseViewerQuality(receiver, () => captureWindow)
      receiver.webContents.send(viewer.event, { type: 'close', reason: 'user_ended' })
      const deadline = Date.now() + 10000
      while ((await service.status()).active) {
        if (Date.now() > deadline) throw Error('Quality test session did not end')
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.ok(releases > 0 && captureWindow?.isDestroyed())
      if (dropHello) assert.ok(droppedHello, 'Expected to suppress the first desktop hello')
      console.log(JSON.stringify({computerDesktop:true, electron:process.versions.electron, hostCleanupConfirmed:true, ...result,
        ...(dropHello ? { recoveredLostHello: true } : {})}))
      await finish()
      return
    }
    if (process.env.KUN_FIXTURE_RECOVERY === '1') {
      await exerciseDisplayRecovery(receiver, async () => {
        await service.stopAll('host_inactive')
        await service.configure({ enabled: true, displayTokens: [configured.displays[1].token] })
      }, async () => !(await service.status()).active)
      console.log(JSON.stringify({computerDesktop:true,displayRecovery:true,viewOnly:true}))
      await finish()
      return
    }
    if (testFullscreen || testRelay) await exerciseViewerSession(receiver, testFullscreen, testRelay ? () => service.stopAll('connection_failed') : undefined,
      testLocked ? () => { pauseHeartbeatsUntil = performance.now() + 1900 } : undefined)
    if (title.frame && !testFullscreen && !testRelay) await exerciseControlCenter(receiver)
    await exerciseViewerGameSwitch(receiver)
    console.log(JSON.stringify({computerDesktop:true,viewerGameSwitch:true,gameAudio:true,returnedToOffice:true,fullscreenAndRetry:testFullscreen,relayRetry:testRelay}))
    await finish()
  }else await receiver.loadFile(join(app.getAppPath(),'receiver.html'))
}).catch(finish)
