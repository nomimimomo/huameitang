import {plannerName} from './planner-store.mjs'
import {createPlanner} from './planner.mjs'
import {localId,bindEntry} from './watch-entry.mjs'
import {getAudioHost} from './audio-host.mjs'
import {createAudioSession} from './audio-session.mjs'
import {createAudioDucking} from './audio-ducking.mjs'
import {translate} from './i18n.mjs'
import {mountAU} from './au.js'
import {mountMusic} from './music.js'
import {mountTalk} from './talk.js'
import {mountStatus} from './status.js'
import {ctx,listenTo,profiles,refresh,picker,el,button} from './common.js'
import {bindProfile} from './preset.mjs'
import {mountWatchShell} from './watch-shell.mjs'
import {createServerBackup} from './server-backup.mjs'
import {createWordCountController} from './word-count.mjs'
import {resolveScopeKey,getActiveGroupAvatars,resolveFloorAvatar,pickProactiveMember,reconcileRenamedAvatar,pruneRemovedMembers} from './group-context.mjs'
import {createMessageSync,routedMessages} from './message-sync.mjs'
import {createMail} from './proactive-mail.mjs'
import {createMailbox,nativeStore} from './storage-idb.mjs'
import {richMessage} from './message-parser.mjs'
import {createSyncBus,bindDbLifecycle} from './sync-bus.mjs'
import {validateFormatPack} from './custom-formats.mjs'
import {buildDiagnosticReport} from './diagnostic-report.mjs'
import {registerHuameitangCommands} from './slash-commands.mjs'
import {createBackgroundNotifier} from './bg-notify.mjs'
import {PRESET_TOGGLE_SHORTCUTS,normalizeToggleShortcut} from './keyboard-ime.mjs'
import {bindLifecycleChannel,runCleanHook} from './cleanup-hook.mjs'
import {BGM_DB_NAME} from './bgm-idb-store.mjs'
import {runStandaloneRestore} from './standalone-restore.mjs'
import {resolveThemeSurface} from './gestures-theme.mjs'
import {createTwoStepExporter,parseAndValidateBackup,planBackupImport,applyBackupImport} from './offline-backup.mjs'
import {createA11yAnnouncer,bindRovingTabindex,createFocusGuard} from './a11y-announcer.mjs'

// No host context, preset, summary or model access in this local view.
function mountSampleTalk(root,deps){
 const note=document.createElement('p'),log=document.createElement('div')
 const input=document.createElement('textarea'),send=document.createElement('button')
 input.placeholder='他为什么没上车？'
 send.type='button'
 send.textContent=deps.tr('hmt.demo.reply')
 log.setAttribute('role','log')
 let turn=0
 deps.resetDiscussion=()=>{
  note.textContent=deps.getCharacterName()+' · 本地示例，仅演示两轮固定回答。可追问「那张票呢？」'
  log.replaceChildren()
  input.value=''
  turn=0
 }
 send.onclick=()=>{
  if(!input.value.trim())return
  const q=document.createElement('p'),a=document.createElement('p')
  q.textContent='你 · '+input.value.trim()
  a.textContent='固定回答 · '+(turn++%2?'那张票留在口袋里，提醒他还有一次选择的机会。':'他在站台上等一个人，决定让这班车先走。')
  log.append(q,a)
  input.value=''
 }
 deps.resetDiscussion()
 root.append(note,log,input,send)
 return {destroy(){delete deps.resetDiscussion}}
}
let active
let cleanResources=null

export async function huameitangCleanHook(){
 const host=window.SillyTavern?.getContext?.()
 const settings=host?.extensionSettings?.huameitang
 const resources=cleanResources
 const scope=resources?.mailScope??settings?.mailScope
 const dbNames=[scope?'hmt:'+scope:null,await plannerName(scope),BGM_DB_NAME].filter(Boolean)
 const deleteServerSnapshots=resources?.deleteServerSnapshots??(host
  ?({timeoutMs})=>createServerBackup({ctx:host,deviceId:'clean-hook'}).deleteServerSnapshots({timeoutMs})
  :undefined)
 return runCleanHook({
  closeLocalDbs:()=>{
   resources?.stopPlanner?.()
   resources?.closeLocalDbs?.()
  },
  dbNames,
  deleteServerSnapshots,
  clearSettings:async()=>{
   try{
    for(let i=localStorage.length-1;i>=0;i--){
     const k=localStorage.key(i)
     if(k?.startsWith('hmt:'))localStorage.removeItem(k)
    }
   }catch{}
   if(host?.extensionSettings&&'huameitang' in host.extensionSettings){
    delete host.extensionSettings.huameitang
    await host.saveSettings?.()
   }
  }
 })
}
function install(demo){
 const locale=window.SillyTavern?.getContext?.()
 const tr=(key,...args)=>translate(locale,key,...args)
 const host=demo?{}:window.SillyTavern?.getContext?.()
 if(!host||!document.body)return
 const deps={demo:!!demo,tr}
 let provider
 if(demo){
  provider=demo.createMusicDemo()
  const getCharacterName=()=>{
   const c=provider.ctx()
   return c.characters[c.characterId].name
  }
  Object.assign(deps,{getCharacterName,musicDemo:provider})

  const swap=provider.swap
  provider.swap=()=>{swap();active.updatePlayer();deps.resetDiscussion?.()}
 }
 async function changeMode(event){
  const b=event.currentTarget
  if(b.disabled)return
  if(!window.confirm(tr('hmt.risk.switch')+
   (demo?tr('hmt.risk.exit'):tr('hmt.risk.enter'))))return
  b.disabled=true
  try{
   const next=demo?null:await import('./demo/music-fixtures.mjs')
   if(!demo&&!b.isConnected)return
   if(demo&&!window.SillyTavern?.getContext?.())throw Error()
   active.destroy()
   active=null
   install(next)?.open()
  }catch{
   window.alert(tr('hmt.error.switch'))
  }finally{b.disabled=false}
 }
 const config=demo?{}:(host.extensionSettings.huameitang??={})
 const settings=el('div'),connections={},pages={},cleanup=[]
 settings.className='hmt-settings'
 const live=()=>{
  const c=ctx(),group=c.groupId!=null
  const id=group?c.chatId:c.getCurrentChatId?.()??c.chatId
  // Keep 0.2 single-chat mailbox keys. Never enumerate host getters in groups.
  const scope=group?resolveScopeKey(c):id && JSON.stringify([null,c.characters?.[c.characterId]?.avatar,id])
  return Object.create(c,{getCurrentChatId:{value:()=>scope||''},customFormats:{value:config.customFormats??null}})
 }
 const member=(c,id)=>c.groupId==null?c.characters?.[c.characterId]:
  getActiveGroupAvatars(c).includes(id)?c.characters?.find(ch=>ch.avatar===id):null
 const character=()=>{
  const c=demo?provider.ctx():ctx()
  const pool=getActiveGroupAvatars(c)
  const recent=c.groupId!=null?c.chat?.findLast(m=>!m.is_user&&!m.is_system&&pool.includes(m.original_avatar)):null
  const ch=member(c,recent?.original_avatar??pool[0])
  let avatar
  if(ch?.avatar && ch.avatar!=='none' && c.getThumbnailUrl){
   const url=new URL(c.getThumbnailUrl('avatar',ch.avatar),location.origin)
   if(url.origin===location.origin && url.pathname==='/thumbnail')avatar=url.href
  }
  return {name:c.groupId!=null?ch?.avatar:ch?.name||c.name2,avatar}
 }
 let mailbox,probe,syncBus,lastErrorCode=null,diagDisposed=false,activeDialog=null,announcer=null,plannerRef=null
 const focusGuard=createFocusGuard({doc:document})
 if(!demo){
  announcer=createA11yAnnouncer({doc:document,root:document.body,formatIncoming:n=>tr('hmt.a11y.incoming',n)})
  deps.announcer=announcer
  cleanup.push(()=>announcer.dispose())
  navigator.storage?.persist?.().catch(()=>{})
  syncBus=createSyncBus({win:window,doc:document})
  cleanup.push(()=>{
   diagDisposed=true
   activeDialog?.remove()
   activeDialog=null
   syncBus.dispose()
  })
  const warn=text=>globalThis.toastr?.warning(text) ?? console.warn(text)
  if(config.schemaVersion!=null && config.schemaVersion!==1){
   warn(tr('hmt.error.version'))
  }else{
   if(!config.mailScope || !config.schemaVersion){
    config.schemaVersion=1
    config.mailScope??=localId()
   }
   // AccountStorage.removeItem schedules a server settings write on ST 1.13.4.
   const legacy={getItem:key=>host.accountStorage?.getItem(key)}
   let dbRef
   const dbLifecycle=bindDbLifecycle({
    getDb:()=>dbRef?.getDb?.()??null,
    clearDb:()=>dbRef?.clearDb?.(),
    bus:syncBus,
    win:window,
    onBlockedTimeout:()=>{lastErrorCode='IDB_BLOCKED';warn(tr('hmt.error.dbBlocked'))}
   })
   cleanup.push(()=>dbLifecycle.dispose())
   dbRef=nativeStore('hmt:'+config.mailScope,{lifecycle:dbLifecycle})
   const offLifecycle=bindLifecycleChannel({
    onCloseIdb:()=>{
     try{dbRef?.getDb?.()?.close?.()}catch{}
     try{dbRef?.clearDb?.()}catch{}
     try{plannerRef?.closeDb?.()}catch{}
    }
   })
   cleanup.push(offLifecycle)
   cleanResources={
    mailScope:config.mailScope,
    stopPlanner:()=>{try{plannerRef?.stopPolling?.()}catch{}},
    closeLocalDbs:()=>{
     try{dbRef?.getDb?.()?.close?.()}catch{}
     try{dbRef?.clearDb?.()}catch{}
     try{plannerRef?.closeDb?.()}catch{}
    },
    deleteServerSnapshots:undefined,
   }
   mailbox=createMailbox({
    scope:config.mailScope,
    legacy,
    warn,
    db:dbRef,
    onError:e=>{lastErrorCode=e?.name==='QuotaExceededError'?'QUOTA_EXCEEDED':'IDB_UNAVAILABLE'}
   })
   // Flush only on visibilitychange hidden. Never open readwrite IDB transactions inside pagehide.
   const onHide=()=>{if(document.visibilityState==='hidden')void mailbox.flush()}
   document.addEventListener('visibilitychange',onHide)
   cleanup.push(()=>document.removeEventListener('visibilitychange',onHide))
  }
 }
 const sync=demo?null:createMessageSync(live,{mailbox,onError:console.warn,autoYield:()=>config.autoYield!==false})
 const mail=createMail(live)
 function listen(type,handler){
  const event=host.eventTypes?.[type]
  if(!event)return
  cleanup.push(listenTo(host.eventSource,event,handler))
 }
 if(!demo){
  for(const [scope,title] of Object.entries({talk:tr('hmt.settings.talk'),music:tr('hmt.nav.music'),au:tr('hmt.settings.au')})){
   const group=el('div')
   settings.append(group)
   const select=connections[scope]=picker(group,title)
   bindProfile(select,scope,ctx)
   cleanup.push(select.destroy)
  }
  settings.append(button(tr('hmt.settings.refresh'),refresh))
  for(const name of ['CONNECTION_PROFILE_UPDATED','CONNECTION_PROFILE_DELETED','CONNECTION_PROFILE_CREATED'])listen(name,refresh)
  const label=el('label',tr('hmt.settings.mail')),enabled=el('input'),interval=el('input')
  enabled.type='checkbox'
  enabled.checked=config.enabled===true
  label.prepend(enabled)
  interval.type='number'
  interval.min=1
  interval.value=config.interval||5
  interval.setAttribute('aria-label',tr('hmt.settings.interval'))
  enabled.onchange=interval.onchange=()=>{
   config.enabled=enabled.checked
   config.interval=Number.isSafeInteger(interval.valueAsNumber)&&interval.valueAsNumber>0?interval.valueAsNumber:5
   interval.value=config.interval
   ctx().saveSettingsDebounced?.()
  }
  settings.append(label,el('label',tr('hmt.settings.interval')),interval,el('small',tr('hmt.risk.connection')))
  const audio=getAudioHost().audio
  let bookmarkHandler=null
  const audioSession=createAudioSession({
   audio,win:window,doc:document,
   onBookmarkTick:info=>bookmarkHandler?.(info)
  })
  deps.audioSession=audioSession
  deps.setBookmarkHandler=fn=>{bookmarkHandler=fn}
  if(Number.isFinite(config.baseVolume)){
   try{audio.volume=config.baseVolume}catch{} // Read-only media volume.
  }
  let base=audio.volume
  const duck=createAudioDucking({
   musicAudio:audio,
   getBaseVolume:()=>base,
   isEnabled:()=>config.duck!==false,
   pauseFallback:true,
   preferPause:()=>audioSession.shouldPreferDuckPause(),
   canResume:()=>audioSession.canDuckResume(),
   onDuckPause:()=>audioSession.setPauseReason('TTS_DUCK_PAUSE'),
   onDuckRestore:()=>{if(audioSession.getState().pauseReason==='TTS_DUCK_PAUSE')audioSession.setPauseReason('NONE')}
  })
  function rememberVolume(){
   if(duck.active||audio.volume===base)return
   config.baseVolume=base=audio.volume
   ctx().saveSettingsDebounced?.()
  }
  audio.addEventListener('volumechange',rememberVolume)
  const onAudioPlay=()=>{
   if(!audio.getAttribute('src')?.startsWith('data:audio/wav;'))syncBus.claimAudio(Date.now())
  }
  audio.addEventListener('play',onAudioPlay)
  const offAudio=syncBus.onAudioClaim(()=>{
   duck.cancelResume()
   audioSession.setPauseReason('TAB_PREEMPTED')
   if(!audio.paused)audio.pause()
  })
  cleanup.push(()=>{
   audio.removeEventListener('volumechange',rememberVolume)
   audio.removeEventListener('play',onAudioPlay)
   offAudio()
   duck.restoreNow()
   duck.dispose()
   audioSession.dispose()
  })
  for(const flag of ['duck','shortcut']){
   const option=el('label',tr('hmt.settings.'+flag)),box=el('input')
   box.type='checkbox'
   box.checked=config[flag]!==false
   box.onchange=()=>{
    config[flag]=box.checked
    if(flag==='duck'&&!box.checked)duck.restoreNow()
    void(ctx().saveSettings?.()??ctx().saveSettingsDebounced?.())
   }
   option.prepend(box)
   settings.append(option)
  }
  const shortcutRow=el('div')
  shortcutRow.className='hmt-inline-actions hmt-shortcut-row'
  const shortcutButtons=PRESET_TOGGLE_SHORTCUTS.filter(Boolean).map(chord=>{
   const btn=button(chord,()=>{
    config.shortcutChord=normalizeToggleShortcut(chord)
    refreshShortcutButtons()
    void(ctx().saveSettings?.()??ctx().saveSettingsDebounced?.())
   })
   btn.dataset.chord=chord
   return btn
  })
  function refreshShortcutButtons(){
   const current=normalizeToggleShortcut(config.shortcutChord||'Alt+Shift+H')
   for(const btn of shortcutButtons){
    btn.setAttribute('aria-pressed',String(btn.dataset.chord===current))
   }
  }
  refreshShortcutButtons()
  shortcutRow.append(...shortcutButtons)
  settings.append(shortcutRow)
  const coexist=el('label',tr('hmt.settings.yield')),yieldInput=el('input')
  yieldInput.type='checkbox'
  yieldInput.checked=config.autoYield!==false
  yieldInput.onchange=()=>{
   config.autoYield=yieldInput.checked
   ctx().saveSettingsDebounced?.()
   sync.refresh().catch(console.warn)
  }
  coexist.prepend(yieldInput)
  settings.append(coexist)
  const notifier=createBackgroundNotifier({
   win:window,doc:document,nav:navigator,
   isDesktopEnabled:()=>config.bgNotify===true,
   isTitleEnabled:()=>config.bgTitle===true,
   formatBody:n=>tr('hmt.notify.body',n),
   titleText:'话梅糖'
  })
  cleanup.push(()=>notifier.dispose())
  const notifyStatus=el('small')
  notifyStatus.setAttribute('role','status')
  const bgNotifyLabel=el('label',tr('hmt.settings.bgNotify')),bgNotifyBox=el('input')
  bgNotifyBox.type='checkbox'
  bgNotifyBox.checked=config.bgNotify===true
  bgNotifyBox.onchange=async()=>{
   if(bgNotifyBox.checked){
    const perm=await notifier.requestDesktopPermission()
    if(perm!=='granted'){
     bgNotifyBox.checked=config.bgNotify=false
     notifyStatus.textContent=tr('hmt.notify.denied')
     ctx().saveSettingsDebounced?.()
     return
    }
   }
   config.bgNotify=bgNotifyBox.checked
   notifyStatus.textContent=''
   ctx().saveSettingsDebounced?.()
  }
  bgNotifyLabel.prepend(bgNotifyBox)
  const bgTitleLabel=el('label',tr('hmt.settings.bgTitle')),bgTitleBox=el('input')
  bgTitleBox.type='checkbox'
  bgTitleBox.checked=config.bgTitle===true
  bgTitleBox.onchange=()=>{
   config.bgTitle=bgTitleBox.checked
   notifier.setUnreadCount(sync?.getUnreadCount()??0)
   ctx().saveSettingsDebounced?.()
  }
  bgTitleLabel.prepend(bgTitleBox)
  settings.append(bgNotifyLabel,bgTitleLabel,notifyStatus)
  deps.notifier=notifier
  config.wordCount??={multiplier:5,minWords:0}
  config.wordCount.enabled=config.wordCount.enabled===true
  const wc=createWordCountController(live,()=>config.wordCount)
  globalThis.huameitangGenerateInterceptor=wc.onGenerateIntercept
  cleanup.push(()=>{
   if(globalThis.huameitangGenerateInterceptor===wc.onGenerateIntercept)delete globalThis.huameitangGenerateInterceptor
   wc.dispose()
  })
  const words=el('div'),toggle=el('input'),title=el('label',tr('hmt.wordCount.title'))
  words.className='hmt-options'
  toggle.type='checkbox'
  toggle.checked=config.wordCount.enabled===true
  title.prepend(toggle)
  const number=(name,min,value)=>{
   const input=el('input')
   input.type='number'
   input.min=min
   input.value=value
   input.setAttribute('aria-label',name)
   return input
  }
  const factor=number(tr('hmt.wordCount.multiplier'),1,config.wordCount.multiplier??5)
  const minimum=number(tr('hmt.wordCount.minimum'),0,config.wordCount.minWords??0)
  const row=el('div'),times=el('label','×'),floor=el('label',tr('hmt.wordCount.minimum'))
  times.append(factor)
  floor.append(minimum)
  row.append(times,floor)
  words.append(title,row)
  settings.append(words)
  toggle.onchange=factor.onchange=minimum.onchange=()=>{
   if(!factor.value||!factor.validity.valid)factor.value=5
   if(!minimum.value||!minimum.validity.valid)minimum.value=0
   config.wordCount={enabled:toggle.checked,multiplier:+factor.value,minWords:+minimum.value,zeroInput:'minWords'}
   wc.onGenerateIntercept([],0,null,'quiet')
   ctx().saveSettingsDebounced?.()
  }
  if(mailbox){
   let deviceId=localId()
   try{
    deviceId=localStorage.getItem('hmt:device')||deviceId
    localStorage.setItem('hmt:device',deviceId)
   }catch{/* session-only device ID when storage is blocked */}
   const backup=createServerBackup({ctx:live,deviceId})
   if(cleanResources)cleanResources.deleteServerSnapshots=opts=>backup.deleteServerSnapshots(opts)
   const box=el('div'),note=el('small'),save=button(tr('hmt.backup.save'),event=>{if(event.isTrusted)void run(true)}),restore=button(tr('hmt.backup.restore'),()=>run(false))
   box.className='hmt-backup'
   note.setAttribute('role','status')
   box.append(el('small',tr('hmt.risk.backup')),save,restore,note)
   const pwaHint=el('small')
   pwaHint.setAttribute('role','status')
   box.append(pwaHint)
   settings.append(box)
   let busy=false,disposed=false,toast
   cleanup.push(()=>{disposed=true;if(toast)globalThis.toastr?.clear(toast)})
   async function run(upload){
    if(disposed||busy)return
    busy=save.disabled=restore.disabled=true
    note.textContent=upload?tr('hmt.backup.saving'):tr('hmt.backup.restoring')
    const work=async()=>{
     if(disposed)return
     const local=await mailbox.snapshot()
     if(disposed)return
     if(upload&&!local.letters.length){note.textContent=tr('hmt.backup.empty');return}
     const result=upload?await backup.upload(local):await backup.probeRecovery()
     if(disposed)return
     if(!result.snapshot){note.textContent=tr('hmt.backup.missing');return}
     await mailbox.snapshot(result.snapshot)
     await sync.reload()
     syncBus.markDirty('backup',live().getCurrentChatId()||'all',result.snapshot.revision??Date.now())
     note.textContent=tr(result.written?'hmt.backup.saved':'hmt.backup.restored',result.snapshot.payload.letters.length)
     if(!upload)globalThis.toastr?.success(note.textContent)
    }
    try{
     await syncBus.withSafeLease('hmt:backup',work,{ifAvailable:false})
    }catch{
     lastErrorCode='BACKUP_FAILED'
     note.textContent=tr('hmt.error.backup')
     globalThis.toastr?.warning(note.textContent)
    }finally{busy=save.disabled=restore.disabled=false}
   }
   probe=async()=>{
    if(disposed)return
    const standaloneResult=await runStandaloneRestore({
     win:window,
     nav:navigator,
     getLocalCount:async()=>(await mailbox.snapshot()).letters.length,
     probeRecovery:()=>backup.probeRecovery(),
     applySnapshot:async snapshot=>{
      await mailbox.snapshot(snapshot)
      await sync.reload()
      syncBus.markDirty('backup',live().getCurrentChatId()||'all',snapshot.revision??Date.now())
     }
    })
    if(disposed)return
    if(standaloneResult.showLocalBgmHint)pwaHint.textContent=tr('hmt.pwa.bgmHint')
    if(standaloneResult.restored){
     note.textContent=tr('hmt.pwa.restored',standaloneResult.count)
     globalThis.toastr?.success(note.textContent)
     return
    }
    if((await mailbox.snapshot()).letters.length||disposed)return
    const {count}=await backup.probeRecovery()
    if(count&&!disposed&&!busy)toast=globalThis.toastr?.info(tr('hmt.backup.available',count),'话梅糖',{onclick:()=>run(false)})
   }
  }
  const offlineBox=el('div'),offlineActions=el('div'),offlineNote=el('small')
  offlineBox.className='hmt-backup'
  offlineActions.className='hmt-inline-actions'
  offlineNote.setAttribute('role','status')
  const exporter=createTwoStepExporter({
   collectData:async()=>{
    const safeSettings={}
    for(const flag of ['enabled','interval','duck','shortcut','shortcutChord','autoYield','bgNotify','bgTitle']){
     if(flag in config)safeSettings[flag]=config[flag]
    }
    const snap=mailbox?await mailbox.snapshot():{letters:[]}
    return {
     settings:safeSettings,
     mailboxes:Array.isArray(snap?.letters)?snap.letters:[],
     customFormats:config.customFormats?[config.customFormats]:[],
    }
   }
  })
  cleanup.push(()=>exporter.dispose())
  const dlBtn=button(tr('hmt.offline.download'),()=>{
   try{exporter.triggerDownload()}catch{offlineNote.textContent=tr('hmt.offline.invalid')}
  })
  dlBtn.disabled=true
  const shareBtn=button(tr('hmt.offline.share'),()=>{
   void exporter.triggerShare().then(res=>{if(!res.ok)offlineNote.textContent=tr('hmt.offline.invalid')})
  })
  shareBtn.hidden=true
  const prepBtn=button(tr('hmt.offline.prepare'),async()=>{
   prepBtn.disabled=true
   try{
    const info=await exporter.prepare()
    dlBtn.disabled=!info.ready
    shareBtn.hidden=!info.canShareFiles
    offlineNote.textContent=info.fileName+' · '+Math.max(1,Math.round(info.byteLength/1024))+' KB'
   }catch{
    offlineNote.textContent=tr('hmt.offline.invalid')
   }finally{prepBtn.disabled=false}
  })
  const importInput=el('input')
  importInput.type='file'
  importInput.accept='.json,application/json'
  importInput.hidden=true
  importInput.setAttribute('aria-label',tr('hmt.offline.import'))
  importInput.onchange=async()=>{
   const file=importInput.files?.[0]
   importInput.value=''
   if(!file)return
   try{
    const incoming=parseAndValidateBackup(await file.arrayBuffer())
    const existingSnap=mailbox?await mailbox.snapshot():{letters:[]}
    const existing={
     settings:{
      enabled:config.enabled===true,interval:config.interval||5,
      duck:config.duck!==false,shortcut:config.shortcut!==false,
      autoYield:config.autoYield!==false,bgNotify:config.bgNotify===true,bgTitle:config.bgTitle===true
     },
     mailboxes:Array.isArray(existingSnap?.letters)?existingSnap.letters:[],
     customFormats:config.customFormats?[config.customFormats]:[],
    }
    const summary=planBackupImport({incoming,existing,mode:'merge'})
    const added=Object.values(summary).reduce((n,s)=>n+(s.added||0),0)
    const updated=Object.values(summary).reduce((n,s)=>n+(s.updated||0),0)
    const skipped=Object.values(summary).reduce((n,s)=>n+(s.skipped||0),0)
    if(!window.confirm(tr('hmt.offline.confirm',added,updated,skipped)))return
    let mergedLetters=[]
    const res=await applyBackupImport({
     incoming,existing,mode:'merge',
     writeBatch:async(table,rows)=>{
      if(table==='settings'&&rows[0]){
       for(const flag of ['enabled','interval','duck','shortcut','autoYield','bgNotify','bgTitle']){
        if(Object.hasOwn(rows[0],flag))config[flag]=rows[0][flag]
       }
       await(ctx().saveSettings?.()??ctx().saveSettingsDebounced?.())
      }else if(table==='customFormats'&&rows[0]?.rules){
       try{config.customFormats=validateFormatPack(rows[0])}catch{}
      }else if(table==='mailboxes'){
       mergedLetters.push(...rows)
      }
     }
    })
    if(mailbox&&mergedLetters.length){
     const byId=new Map()
     for(const row of existingSnap?.letters??[]){
      const k=row?.id??row?.msgKey
      if(k!=null)byId.set(k,row)
     }
     for(const row of mergedLetters){
      const k=row?.id??row?.msgKey
      if(k!=null)byId.set(k,row)
     }
     await mailbox.snapshot({
      schemaVersion:1,
      revision:(existingSnap?.revision??0)+1,
      parentRevision:existingSnap?.revision??0,
      updatedAt:Date.now(),
      deviceId:'offline-import',
      payload:{letters:[...byId.values()],deletedIds:existingSnap?.deletedIds??[]}
     })
     await sync?.reload()
    }
    offlineNote.textContent=tr('hmt.offline.done',res.batchesWritten)
   }catch{
    offlineNote.textContent=tr('hmt.offline.invalid')
   }
  }
  offlineActions.append(prepBtn,dlBtn,shareBtn,button(tr('hmt.offline.import'),()=>importInput.click()))
  offlineBox.append(importInput,offlineActions,offlineNote)
  settings.append(offlineBox)
 }
 if(!demo){
  const formatBox=el('details'),formatSummary=el('summary',tr('hmt.formats.title'))
  const formatArea=el('textarea'),formatActions=el('div'),formatNote=el('small')
  formatBox.className='hmt-options'
  formatArea.rows=4
  formatArea.placeholder=tr('hmt.formats.placeholder')
  formatArea.setAttribute('aria-label',tr('hmt.formats.title'))
  if(config.customFormats)formatArea.value=JSON.stringify(config.customFormats,null,2)
  formatActions.className='hmt-inline-actions'
  formatNote.setAttribute('role','status')
  const applyFormat=button(tr('hmt.formats.apply'),()=>{
   try{
    const pack=validateFormatPack(JSON.parse(formatArea.value))
    config.customFormats=pack
    ctx().saveSettingsDebounced?.()
    sync?.refresh().catch(console.warn)
    formatNote.textContent=tr('hmt.formats.saved',pack.rules.length)
   }catch{
    formatNote.textContent=tr('hmt.formats.invalid')
   }
  })
  const clearFormat=button(tr('hmt.formats.clear'),()=>{
   delete config.customFormats
   formatArea.value=''
   ctx().saveSettingsDebounced?.()
   sync?.refresh().catch(console.warn)
   formatNote.textContent=tr('hmt.formats.cleared')
  })
  formatActions.append(applyFormat,clearFormat)
  formatBox.append(formatSummary,formatArea,formatActions,formatNote)
  settings.append(formatBox)

  const collectMetrics=()=>{
   const convs=sync?sync.getConversations():[]
   const messageCount=convs.reduce((n,g)=>n+(sync?.getMessages(g.convId).length||0),0)
   const pinnedCount=Object.values(config.thread_meta||{}).filter(m=>m?.pinned).length
   const out={
    messageCount,
    conversationCount:convs.length,
    unreadCount:sync?sync.getUnreadCount():0,
    pinnedCount,
    storageMode:mailbox?'indexedDB':'memory',
    syncMode:syncBus?.mode??'disabled',
   }
   if(lastErrorCode)out.lastErrorCode=lastErrorCode
   return out
  }
  async function openDiagnosticDialog(){
   const opener=document.activeElement
   const reportText=await buildDiagnosticReport({
    ctx:host,win:window,doc:document,extensionVersion:'1.4',hmtMetrics:collectMetrics()
   })
   if(diagDisposed)return
   activeDialog?.remove()
   const dialog=el('dialog')
   dialog.className='hmt-dialog'
   const title=el('strong',tr('hmt.diag.title'))
   const pre=el('pre',reportText)
   const status=el('small')
   status.setAttribute('role','status')
   const actions=el('div')
   actions.className='hmt-inline-actions'
   const copy=button(tr('hmt.diag.copy'),async()=>{
    try{
     if(navigator.clipboard?.writeText){
      await navigator.clipboard.writeText(reportText)
     }else{
      const temp=el('textarea')
      temp.value=reportText
      temp.readOnly=true
      temp.style.cssText='position:fixed;opacity:0;pointer-events:none'
      dialog.append(temp)
      temp.select()
      const ok=document.execCommand('copy')
      temp.remove()
      if(!ok)throw Error('copy failed')
     }
     status.textContent=tr('hmt.diag.copied')
    }catch{
     status.textContent=tr('hmt.diag.copyFailed')
    }
   })
   const dismiss=button(tr('hmt.nav.close'),()=>{
    if(dialog.open&&typeof dialog.close==='function')dialog.close()
    else dialog.remove()
   })
   actions.append(copy,dismiss)
   dialog.append(title,pre,actions,status)
   dialog.addEventListener('keydown',e=>{
    if(e.key==='Escape')e.stopPropagation()
   })
   dialog.addEventListener('cancel',e=>{
    if(e.cancelable)dialog.close()
   })
   dialog.addEventListener('close',()=>{
    dialog.remove()
    if(activeDialog===dialog)activeDialog=null
    if((!opener?.isConnected||document.activeElement?.id==='send_textarea')&&ctx().isMobile?.()){
     const ta=document.getElementById('send_textarea')
     if(ta&&document.activeElement===ta)ta.blur()
    }
   })
   document.body.append(dialog)
   activeDialog=dialog
   if(typeof dialog.showModal==='function')dialog.showModal()
   else dialog.setAttribute('open','')
  }
  settings.append(button(tr('hmt.diag.open'),()=>void openDiagnosticDialog()))
  const cleanNote=el('small')
  cleanNote.setAttribute('role','status')
  const cleanBtn=button(tr('hmt.clean.button'),async()=>{
   if(!window.confirm(tr('hmt.clean.confirm')))return
   cleanBtn.disabled=true
   try{
    const res=await huameitangCleanHook()
    const ok=!res.timedOut&&res.settingsCleared&&res.idbResults.every(r=>r.ok)&&(!res.serverResult||res.serverResult.ok!==false)
    cleanNote.textContent=tr(ok?'hmt.clean.done':'hmt.clean.partial')
   }catch{
    cleanNote.textContent=tr('hmt.clean.partial')
   }finally{cleanBtn.disabled=false}
  })
  settings.append(cleanBtn,cleanNote)
  if(typeof host.registerDebugFunction==='function')
   host.registerDebugFunction('huameitang-diagnostic',tr('hmt.diag.title'),tr('hmt.diag.desc'),()=>{if(!diagDisposed)void openDiagnosticDialog()})
 }
 settings.append(button(demo?tr('hmt.settings.exitDemo'):tr('hmt.settings.demo'),changeMode))
 function options(id){
  const c=ctx(),ch=member(c,id),profileId=connections.talk.value
  return {
   avatar:ch?.avatar,profileId:ch&&profiles().some(p=>p.id===profileId)?profileId:null,
   summary:(ch?.name||id)+' '+(ch?.description||'').slice(0,140),
   phone:sync.getMessages(id).slice(-4).map(m=>m.sender+'：'+m.text),
   onReply({chatId,text,draft}){
    if(member(ctx(),id)?.avatar!==ch?.avatar||(!draft&&!config.enabled)||connections.talk.value!==profileId||!profiles().some(p=>p.id===profileId))throw Error()
    if(draft&&!sync.appendOutgoing(id,{chatId,text:draft}))throw Error()
    if(!sync.appendProactive(id,{chatId,text,sender:id}))throw Error()
   }
  }
 }
 const planner=!demo&&config.mailScope?createPlanner(ctx,plannerName(config.mailScope),()=>pages.music?.selectSubTab?.('podcast')):null
 plannerRef=planner
 if(planner)listen('CHAT_CHANGED',planner.refresh)
 const shell=mountWatchShell({planner,ctx:locale,richMessage,sync,character,
  getToggleShortcut:()=>config.shortcut===false?false:normalizeToggleShortcut(config.shortcutChord||'Alt+Shift+H'),
  threadKey:id=>JSON.stringify([live().getCurrentChatId(),id]),
  threadMeta:config.thread_meta??={},
  saveThreads:()=>{ctx().saveSettingsDebounced?.();syncBus?.markDirty('pin',live().getCurrentChatId()||'all',Date.now())},
  showMoreMessages:async delta=>(await import('/script.js')).showMoreMessages(delta),
  async send(key,text,id){
   if(!sync||!id||!live().getCurrentChatId())return false
   return await mail.send(options(id),text)==='sent'
  },
  mountPage(key,list,audio,page){
   if(key==='settings')list.append(settings)
   if(key==='music')pages.music=mountMusic(list,{...deps,connection:connections.music,onTrack:t=>shell.updatePlayer(t)})
   if(key==='role'){
    const row=page.querySelector('.hmt-compose')
    if(demo){row.hidden=true;pages.role=mountSampleTalk(list,deps)}
    else pages.role=mountTalk(list,{connection:connections.talk,input:row.querySelector('textarea'),send:row.querySelector('button'),announcer})
   }
   if(demo && key==='conversation')page.querySelector('.hmt-compose').hidden=true
   if(demo && ['conversation','create'].includes(key))list.append(el('p',tr('hmt.demo.only')))
   if(!demo && key==='manage')pages.manage=mountStatus(list)
   if(!demo && key==='create')pages.create={list}
  },
  onPage(key){
   if(key==='calendar')planner?.refresh()
   if(key==='music')pages.music?.selectSubTab?.('music')
   if(key==='settings')refresh()
   if(key==='create'&&pages.create?.list)pages.create=mountAU(pages.create.list,{connection:connections.au})
   if(key==='manage')pages.manage.refresh()
   for(const [name,page] of Object.entries(pages))page?.onVisibilityChange?.(name===key)
  }
 })
 function applyThemeSurface(){
  const root=document.querySelector('.hmt-watch')
  if(!root)return
  const css=getComputedStyle(root)
  const bgColor=css.getPropertyValue('--SmartThemeBlurTintColor').trim()||'#171717'
  const fgColor=css.getPropertyValue('--SmartThemeBodyColor').trim()||'#f2f2f2'
  const surface=resolveThemeSurface({bgColor,fgColor,minAlpha:0.92,clampedAlpha:0.94,minContrast:4.6,doc:document})
  root.style.setProperty('--watch-bg',surface.bgRgba)
  root.style.setProperty('--edge',surface.borderRgba)
  for(const name of ['BodyColor','QuoteColor','EmColor'])root.style.setProperty('--watch-'+name,surface.fgRgba)
 }
 if(!demo){
  cleanup.push(bindEntry(shell))
  applyThemeSurface()
  listen('THEME_UPDATED',applyThemeSurface)
  const navEl=document.querySelector('.hmt-watch nav')
  if(navEl){
   const roving=bindRovingTabindex(navEl,{orientation:'horizontal'})
   cleanup.push(()=>roving.dispose())
  }
  const origOpen=shell.open,origClose=shell.close
  if(typeof origOpen==='function')shell.open=(...args)=>{focusGuard.capture();return origOpen(...args)}
  if(typeof origClose==='function')shell.close=(...args)=>{const res=origClose(...args);focusGuard.restore(document.querySelector('.hmt-watch .hmt-face button'));return res}
 }
 if(sync){
  let state={}
  let activeChatScope=live().getCurrentChatId()
  listen('CHAT_CHANGED',()=>{activeChatScope=live().getCurrentChatId();state={};mail.chatChanged();pages.manage.reset()})
  const reconcile=(oldAvatar,newAvatar)=>{
   const c=live()
   if(c.groupId==null)return
   mail.chatChanged()
   state=pruneRemovedMembers(reconcileRenamedAvatar(state,oldAvatar,newAvatar),getActiveGroupAvatars(c))
   return sync.refresh()
  }
  listen('GROUP_UPDATED',()=>reconcile())
  listen('CHARACTER_RENAMED_IN_PAST_CHAT',(...args)=>reconcile(...args.slice(-2)))
  sync.mount().then(()=>probe?.()).catch(()=>console.warn('话梅糖：无法检查本地或远端信箱'))
  if(deps.notifier){
   cleanup.push(sync.subscribe(event=>{
    const count=sync.getUnreadCount()
    if(!event.silent&&event.added?.length){
     deps.notifier.notifyIncoming({unreadCount:count})
     announcer?.queueIncoming(event.added.length)
    }else deps.notifier.setUnreadCount(count)
   }))
  }
  const cmds=registerHuameitangCommands({
   getCtx:ctx,
   onOpen:page=>shell.open(page),
   onClose:()=>shell.close(),
   getUnreadCount:()=>sync.getUnreadCount(),
   onBgmAction:action=>pages.music?.handleBgmCommand?.(action)??'idle',
  })
  cleanup.push(()=>cmds.dispose())
  if(syncBus){
   cleanup.push(sync.subscribe(event=>{
    if(['read','outgoing','proactive'].includes(event.type)&&event.chatId)
     syncBus.markDirty('read',event.chatId,Date.now())
   }))
   cleanup.push(syncBus.onDirty((scopes,entries)=>{
    const currentChat=live().getCurrentChatId()
    if(scopes.includes('backup')||entries.some(e=>e.scope==='read'&&e.key===currentChat))
     sync.reload().catch(console.warn)
    else if(scopes.includes('pin'))
     sync.refresh().catch(console.warn)
   }))
  }
  listen('CHARACTER_MESSAGE_RENDERED',(i,type)=>{
   const c=live(),floor=c.chat[i]
   if(!floor||type!=='normal'||!c.getCurrentChatId())return
   const group=c.groupId!=null
   if(group&&!getActiveGroupAvatars(c).includes(resolveFloorAvatar(floor,c)))return
   const id=group?pickProactiveMember(c.chat,c,state.lastPickedAvatar)?.avatar:character().name
   if(!id)return
   const current=state
   const startChatId=c.getCurrentChatId()
   activeChatScope=startChatId
   void Promise.resolve(mail.rendered(Number(i),type,{...options(id),enabled:config.enabled===true,interval:config.interval||5,
    hasLetter:routedMessages(floor,c).some(m=>m.unread)})).then(status=>{
     if(group&&status==='sent'&&activeChatScope===startChatId&&live().getCurrentChatId()===startChatId)current.lastPickedAvatar=id
    })
  })
 }
 const name=decodeURIComponent(new URL('.',import.meta.url).pathname.split('/extensions/').pop().slice(0,-1))
 const disabled=e=>{if(e.target.closest?.('.toggle_disable')?.dataset.name===name)stop()}
 document.addEventListener('click',disabled,true)
 cleanup.push(()=>document.removeEventListener('click',disabled,true))
 return active={...shell,destroy(){
  mail.chatChanged()
  sync?.teardownAll()
  for(const fn of cleanup)fn()
  for(const page of Object.values(pages))page?.destroy?.()
  shell.destroy()
  cleanResources=null
  active=null
 }}
}
export function stop(){active?.destroy()}
export function start(){return active||install(null)}
if(!start()){
 const timer=setInterval(()=>{if(start())clearInterval(timer)},500)
 setTimeout(()=>clearInterval(timer),30000)
}
