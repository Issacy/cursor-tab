const assert = require('node:assert/strict')
const test = require('node:test')
const {readFileSync} = require('node:fs')
const {EventEmitter} = require('node:events')
const {Readable} = require('node:stream')
const {setTimeout: wait} = require('node:timers/promises')
const body = readFileSync(require.resolve('../dist/extension.js'),'utf8')

// Deterministic delivery for tests that advance a single event-loop tick.
// Real worker integration tests below use Node's own Worker and the packaged bundle.
class LocalWorker extends EventEmitter {
  runtime = new (require('../../core/build/dist/js/productionLibrary/cursor-tab-core.js').WorkerRuntime)()
  postMessage(value) {
    const copy = structuredClone(value)
    queueMicrotask(()=>{
      const reply = this.runtime.handle(copy)
      if(reply) this.emit('message',structuredClone(reply))
    })
  }
  terminate(){this.removeAllListeners()}
}

async function session(grants, root, messages = {}, initial = {}, host = {}) {
  const config = {remindProposedApi:false,...initial}
  const terminal = {state:{shell:'pwsh'},shellIntegration:{}}
  const state = {payloads:[],connections:[],commands:{},sent:[],config,terminal}
  const event = () => ({dispose(){}})
  const events = new EventEmitter()
  const vscode = {
    version:'1.151.0',InlineCompletionEndOfLifeReasonKind:{Accepted:0,Rejected:1,Ignored:2},
    ProgressLocation:{Notification:1},DiagnosticSeverity:{Error:0},
    Position:class {constructor(line,character){this.line=line;this.character=character}
      isEqual(other){return this.line===other.line&&this.character===other.character}},
    Selection:class {constructor(anchor,active){this.anchor=anchor;this.active=active;this.isEmpty=anchor.isEqual(active)}},
    TextEditorRevealType:{InCenterIfOutsideViewport:2},
    EventEmitter:class {
      bus=new EventEmitter()
      event=fn=>{this.bus.on('change',fn);return {dispose:()=>this.bus.off('change',fn)}}
      fire(value){this.bus.emit('change',value)}
      dispose(){this.bus.removeAllListeners()}
    },
    MarkdownString:class {appendText(){} appendCodeblock(){}},
    InlineCompletionItem:class {constructor(text,range){this.insertText=text;this.range=range}}, Range:class {constructor(start,end){this.start=start;this.end=end}},
    l10n:{t:(key,...args)=>(messages[key]??key).replace(/\{(\d+)\}/g,(_,n)=>args[n])},
    env:{appRoot:root,remoteName:host.remoteName}, ConfigurationTarget:{}, StatusBarAlignment:{}, ThemeColor:class{},
    OverviewRulerLane:{Right:4},
    RelativePattern:class {constructor(root){this.root=root}}, Uri:{joinPath:(_, ...parts)=>parts.join("/"),parse:v=>({fsPath:v})},
    window:{
      createOutputChannel(name){
        assert.equal(name,'Cursor Tab')
        state.output=[]
        return {appendLine:line=>state.output.push(line),show(){state.shown=true},dispose(){}}
      },
      activeTerminal:terminal,activeTextEditor:{document:{uri:{scheme:'file'},lineCount:1,lineAt:()=>({range:{end:{line:0,character:0}}}),offsetAt:()=>0}},
      state:{focused:host.focused??true},
      onDidChangeWindowState:fn=>{state.windowState=fn;return {dispose(){state.windowState=undefined}}},
      showWarningMessage:host.warn??(async()=> 'Enable'),showInformationMessage(){},showErrorMessage(){},
      createTextEditorDecorationType:event,createStatusBarItem:()=> (state.status={show(){}}),
      onDidChangeActiveTerminal:event,onDidCloseTerminal:event,
      onDidChangeActiveTextEditor:fn=>{state.activateEditor=fn;return event()},
      onDidChangeVisibleTextEditors:fn=>{state.visible=fn;return event()},
      onDidChangeTextEditorVisibleRanges:fn=>{state.scroll=fn;return event()},visibleTextEditors:[],onDidChangeTextEditorSelection:fn=>{state.select=fn;return event()},
      registerTerminalCompletionProvider(provider,...triggers){
        state.provider=provider
        state.terminalTriggers=triggers
        return {dispose(){state.provider=undefined}}
      }
    },
    languages:{getDiagnostics:()=>[],onDidChangeDiagnostics:fn=>{state.diagnostics=fn;return event()},registerInlineCompletionItemProvider(selector,provider,metadata){
      state.selector=selector
      state.inline=provider
      state.metadata=metadata
      return {dispose(){state.metadata=undefined}}
    }},
    workspace:{
      isTrusted:host.trusted??true, getWorkspaceFolder:()=>({uri:{scheme:'file',toString:()=>'file:///demo'}}),
      onDidCloseTextDocument:fn=>{state.close=fn;return event()},onDidOpenTextDocument:fn=>{state.open=fn;return event()},
      onDidChangeWorkspaceFolders:event,onDidChangeTextDocument:fn=>{state.change=fn;return event()},
      onDidChangeConfiguration:fn=>{events.on('config',fn);return {dispose:()=>events.off('config',fn)}},
      getConfiguration:()=>({
        get:(key,fallback)=>config[key]??require('../package.json').contributes.configuration.properties['cursorTab.'+key]?.default??fallback,
        update:async (key,value)=>{config[key]=value; events.emit('config',{affectsConfiguration:k=>k==='cursorTab.'+key})}
      })
    },
    commands:{registerCommand:(id,fn)=>{state.commands[id]=fn},executeCommand:()=>{}}
  }
  const http = {constants:require('node:http2').constants,connect:()=>{
    if(state.connect)return state.connect()
    const client = new EventEmitter()
    state.connections.push(client)
    client.destroyed=false
    client.destroy=()=>{client.destroyed=true}
    client.request = (_, {signal}) => {
      const stream=state.stream=new Readable({read(){},signal})
      state.signal=signal
      stream.end=data=>{
        const payload=JSON.parse(data.subarray(5))
        state.payloads.push(payload)
        state.sent.push(payload.currentFile)
        queueMicrotask(()=>{
          if (!state.delayHeaders)stream.emit('response',{':status':state.httpStatus??200})
          state.beforeFrames?.()
          if(state.deferred)return
          for(const [flag,obj] of state.frames ?? [[0,{text:'g --all'}],[2,{}]]) {
            pushFrame(stream,obj,flag)
          }
          stream.push(null)
        })
      }
      return stream
    }
    return client
  }}
  const mod={exports:{}}
  const load=name=>host[name]??(name==='node:worker_threads'?{Worker:LocalWorker}:name==='vscode'?vscode:name==='node:http2'?http:require(name))
  new Function('module','exports','require','process','fetch','__dirname',body)(
    mod,mod.exports,load,host.process??process,host.fetch,require('node:path').dirname(require.resolve('../dist/extension.js')))
  state.vscode=vscode
  let credential=host.signedOut?undefined:'fake'
  const changes=new vscode.EventEmitter()
  state.setCredential=value=>{credential=value;changes.fire({key:'cursorTab.accessToken'})}
  state.secrets={get:async()=>credential,onDidChange:changes.event,
    store:async(_,value)=>state.setCredential(value),delete:async()=>state.setCredential(undefined)}
  await mod.exports.activate({globalStorageUri:{fsPath:host.storage??root},subscriptions:state.subscriptions=[],extension:{packageJSON:{version:require('../package.json').version,enabledApiProposals:grants}},
    logUri:{fsPath:host.log},secrets:state.secrets})
  state.command = key=>state.commands['cursorTab.'+key]()
  state.request = line=>state.provider.provideTerminalCompletions(terminal,
    {commandLine:line,cursorIndex:line.length},{isCancellationRequested:false,onCancellationRequested:event})
  return state
}

test('no proposals keeps standard editor registration and no terminal',async()=>{
  const s=await session([])
  await s.command('toggle')
  assert.equal(s.metadata,undefined)
  assert.equal(s.provider,undefined)
})
test('Copilot exclusion follows the editor session and releases on sign out',async()=>{
  const s=await session(['inlineCompletionsAdditions'])
  assert.equal(s.metadata,undefined)
  await s.command('toggle')
  assert.deepEqual(s.metadata.excludes,['completions','nes','github.copilot'])
  await s.command('toggle')
  assert.equal(s.metadata,undefined)
  await s.command('toggle')
  await s.command('signOut')
  assert.equal(s.metadata,undefined)
})
test('native terminal is independent and cancels on replacement and toggle off',async()=>{
  const s=await session(['terminalCompletionProvider'])
  assert.equal(s.provider,undefined)
  await s.command('toggleTerminal')
  assert.deepEqual(s.terminalTriggers,[])
  assert.deepEqual(await s.request('git lo\nnext'),[])
  const old=s.request('git st')
  const result=await s.request('git lo')
  assert.deepEqual(await old,[])
  assert.equal(result[0].label,'log --all')
  assert.deepEqual(result[0].replacementRange,[4,6])
  const pending=s.request('git ch')
  await wait(25)
  await s.command('toggleTerminal')
  assert.deepEqual(await pending,[])
  assert.equal(s.provider,undefined)
  assert.deepEqual(s.sent,[{relativeWorkspacePath:'terminal.ps1',contents:'git lo',cursorPosition:{line:0,column:6},languageId:'powershell'}])
})

test('Proposed API reminder is shared across windows and reloads for one launch',async t=>{
  const fs=require('node:fs/promises')
  const {join}=require('node:path')
  const root=await fs.mkdtemp(join(__dirname,'../build/reminder-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  await fs.writeFile(join(root,'product.json'),JSON.stringify({nameShort:'Code',applicationName:'code'}))
  const prompts=[]
  async function open(id,launch='20261219T203423',focused=false) {
    const log=join(root,'logs',launch,'window'+id,'exthost','Issacy.cursor-tab')
    await fs.mkdir(log,{recursive:true})
    return session([],root,{}, {remindProposedApi:true},{
      log,focused,warn:async title=>{prompts.push([id,title]);return 'Later'}
    })
  }
  const windows=await Promise.all(Array.from({length:7},(_,i)=>open(i+1)))
  await Promise.all(windows.map(s=>s.windowState?.({focused:true})))
  await wait(50)
  assert.equal(prompts.length,1)
  assert.match(prompts[0][1],/Enable Proposed API/)
  const other=prompts[0][0]===1?2:1
  await windows[other-1].command('enableProposedApi')
  assert.equal(prompts.length,2)
  await open(other,undefined,true)
  const late=await open(8)
  await late.windowState?.({focused:false})
  await late.windowState?.({focused:true})
  await wait(50)
  assert.equal(prompts.length,2)
  const next=await open(1,'20261219T213423')
  assert.equal(prompts.length,2)
  await next.windowState?.({focused:true})
  assert.equal(prompts.length,3)
})

test('restart dialog appears after verified grants and quits only with explicit consent', async t => {
  const fs = require('node:fs/promises')
  const {join} = require('node:path')
  const root = await fs.mkdtemp(join(__dirname,'../build/dialog-'))
  t.after(() => fs.rm(root,{recursive:true,force:true}))
  const file = join(root,'product.json')
  await fs.writeFile(file,JSON.stringify({nameShort:'Code',applicationName:'code'}))
  const s=await session([],root)
  const {window,commands}=s.vscode
  const dialogs=[],executed=[]
  let choice='Later'
  window.showInformationMessage=async (title,options,...buttons)=>{
    dialogs.push({title,options,buttons})
    return buttons.find(b=>b.title===choice)
  }
  commands.getCommands=async()=>['workbench.action.quit']
  commands.executeCommand=async id=>executed.push(id)
  await s.command('enableProposedApi')
  assert.equal(dialogs[0].options?.modal,true)
  assert.match(dialogs[0].options.detail,/Backup/)
  assert.deepEqual(dialogs[0].buttons.map(b=>b.title),['Quit VS Code','Later'])
  assert.equal(dialogs[0].buttons[1].isCloseAffordance,true)
  const after=await fs.readFile(file,'utf8')
  choice=undefined
  await s.command('enableProposedApi')
  assert.equal(dialogs[1].options.modal,true)
  assert.deepEqual(executed,[])
  choice='Quit VS Code'
  await s.command('enableProposedApi')
  assert.deepEqual(executed,['workbench.action.quit'])
  assert.equal(await fs.readFile(file,'utf8'),after)
  commands.getCommands=async()=>[]
  await s.command('enableProposedApi')
  assert.match(dialogs.at(-1).title,/manually/)
  commands.getCommands=async()=>['workbench.action.quit']
  commands.executeCommand=async()=>{throw Error('quit unavailable')}
  await s.command('enableProposedApi')
  assert.match(dialogs.at(-1).title,/manually/)
  const ready=await session(['inlineCompletionsAdditions','terminalCompletionProvider'],root)
  ready.vscode.window.showInformationMessage=window.showInformationMessage
  await ready.command('enableProposedApi')
  assert.equal(dialogs.at(-1).options,undefined)
  assert.match(dialogs.at(-1).title,/enabled/)
})

test('Simplified Chinese covers the manifest and preserves the command IDs',()=>{
  const manifest = require('../package.json')
  const en = require('../package.nls.json')
  const zh = require('../package.nls.zh-cn.json')
  assert.deepEqual(Object.keys(zh).sort(),Object.keys(en).sort())
  for (const [,key] of JSON.stringify(manifest).matchAll(/%([\w.]+)%/g)) {
    assert.ok(en[key])
    assert.match(zh[key],/[\u4e00-\u9fff]/)
  }
  assert.equal(zh['command.enableProposedApi'],'启用 Proposed API')
  assert.equal(manifest.contributes.commands.length,11)
  for(const cmd of manifest.contributes.commands) {
    assert.equal(cmd.title,'%command.'+cmd.command.slice('cursorTab.'.length)+'%')
  }
})

test('Chinese dialogs preserve grant, defer, opt out, and editor and terminal consent',async t=>{
  const zh=require('../l10n/bundle.l10n.zh-cn.json')
  for(const [en,cn] of Object.entries(zh)){
    assert.deepEqual(cn.match(/\{\d+\}/g)?.sort(),en.match(/\{\d+\}/g)?.sort())
  }
  const fs=require('node:fs/promises')
  const {join}=require('node:path')
  const root=await fs.mkdtemp(join(__dirname,'../build/zh-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const file=join(root,'product.json')
  const initial=JSON.stringify({nameShort:'Code',applicationName:'code'})
  await fs.writeFile(file,initial)
  const s=await session([],root,zh)
  const ui=s.vscode.window
  const events=[]
  let answer='不再提示'
  ui.showWarningMessage=async (...args)=>{events.push(args);return answer}
  ui.showInformationMessage=async (...args)=>{events.push(args);return args.at(-1)}
  await s.command('enableProposedApi')
  assert.equal(s.config.remindProposedApi,false)
  assert.equal(await fs.readFile(file,'utf8'),initial)
  assert.equal(events[0][0],'要为 Cursor Tab 启用 Proposed API 吗？')
  assert.deepEqual(events[0].slice(2),['启用','稍后','不再提示'])
  assert.ok(events[0][1].detail.includes(file))
  answer='启用'
  await s.command('enableProposedApi')
  assert.deepEqual(events.at(-1).slice(2).map(b=>b.title),['退出 VS Code','稍后'])
  assert.match(events.at(-1)[1].detail,/备份/)
  assert.match(s.status.text,/已关闭/)
  await s.command('toggle')
  assert.match(s.status.text,/已开启/)
  const shell=await session(['terminalCompletionProvider'],root,zh)
  shell.vscode.window.showWarningMessage=ui.showWarningMessage
  await shell.command('toggleTerminal')
  assert.match(events.at(-1)[1].detail,/命令行/)
  assert.ok(shell.provider)
})

for (const chinese of [false,true]) test('Options in '+(chinese?'zh-cn':'en')+' preserve consent and reflect changes',async()=>{
  const zh=chinese?require('../l10n/bundle.l10n.zh-cn.json'):{}
  const s=await session(['inlineCompletionsAdditions','terminalCompletionProvider'],undefined,zh)
  const ui=s.vscode.window
  const off=chinese?'已关闭':'Off',on=chinese?'已开启':'On'
  const labels=chinese?['编辑器补全','终端补全','排除 Copilot 补全','Proposed API 授权提醒','调试日志']:
    ['Editor suggestions','Terminal suggestions','Exclude Copilot suggestions','Proposed API reminders','Debug logging']
  let allow=false, opens=0, prompts=0
  s.vscode.commands.executeCommand=async id=>s.commands[id]?.()
  ui.showWarningMessage=async()=>{prompts++;return allow?(chinese?'启用':'Enable'):undefined}
  ui.showInformationMessage=async()=>{prompts++}
  const picker={
    activeItems:[],show(){opens++},dispose(){this.disposed=true},
    onDidAccept(fn){this.accept=fn},onDidHide(fn){this.hide=fn}
  }
  ui.createQuickPick=()=>picker
  await s.command('options')
  assert.equal(picker.title,chinese?'Cursor Tab 选项':'Cursor Tab Options')
  assert.deepEqual(picker.items.map(i=>i.label),labels)
  const pick=async n=>{
    picker.activeItems=[picker.items[n]]
    await picker.accept()
    assert.equal(picker.activeItems[0],picker.items[n])
    assert.equal(picker.disposed,undefined)
  }
  assert.deepEqual(picker.items.map(i=>i.description),[off,off,on,off,off])
  assert.deepEqual(s.config,{remindProposedApi:false})
  await pick(0)
  await pick(1)
  assert.equal(s.metadata,undefined)
  assert.equal(s.provider,undefined)
  allow=true
  await pick(0)
  await pick(1)
  assert.ok(s.metadata)
  assert.ok(s.provider)
  await pick(2)
  assert.equal(s.metadata,undefined)
  await pick(3)
  const before=prompts
  await pick(4)
  assert.equal(s.shown,true)
  assert.deepEqual(picker.items.map(i=>i.description),[on,on,off,on,on])
  await pick(4)
  assert.equal(picker.items[4].description,off)
  await s.command('showLog')
  assert.equal(s.config.verbose,undefined)
  assert.equal(prompts,before)
  assert.equal(opens,1)
  picker.hide()
  assert.equal(picker.disposed,true)
  assert.equal(s.config.remindProposedApi,true)
  assert.equal(s.config.excludeCopilot,false)
})

test('status bar uses the custom mark and keeps the extension name accessible',async()=>{
  const manifest=require('../package.json')
  const s=await session([])
  assert.equal(s.status.text,'$(cursor-tab-mark) Off')
  assert.equal(s.status.command,'cursorTab.toggle')
  assert.match(s.status.accessibilityInformation.label,/Cursor Tab.*Off/)
  await s.command('toggle')
  assert.equal(s.status.text,'$(cursor-tab-mark) On')
  assert.match(s.status.accessibilityInformation.label,/Cursor Tab.*On/)
  const icon=manifest.contributes.icons['cursor-tab-mark'].default
  assert.equal(icon.fontCharacter,'\\E001')
  const png=readFileSync(require.resolve('../'+manifest.icon))
  assert.equal(png.toString('ascii',1,4),'PNG')
  assert.equal(png.readUInt32BE(16),256)
  assert.equal(png.readUInt32BE(20),256)
  const font=readFileSync(require.resolve('../'+icon.fontPath))
  assert.equal(font.readUInt32BE(0),0x10000)
})

function shellEditor(s) {
  const doc = {
    version:1,languageId:'shellscript',lineCount:2,lineAt:()=>({text:'',range:{end:{line:1,character:0}}}),uri:{scheme:'file',path:'/private/path.sh'},
    getText:range=>range?'# secret_source\n'.slice(doc.offsetAt(range.start),doc.offsetAt(range.end)):'# secret_source\n', offsetAt:()=>16
  }
  const pos={line:1,character:0,isEqual:other=>other===pos}
  s.vscode.window.activeTextEditor={document:doc,selections:[{}],selection:{active:pos,isEmpty:true},setDecorations(){}}
  s.vscode.workspace.asRelativePath=uri=>!s.vscode.workspace.getWorkspaceFolder(uri)?uri.path:uri.path.replace(/^\/(repo\/)?/,'')
  return doc
}

test('desktop UI host accepts virtual workspaces but requires workspace trust',()=>{
  const manifest=require('../package.json')
  assert.deepEqual(manifest.extensionKind,['ui'])
  assert.equal(manifest.capabilities.virtualWorkspaces.supported,true)
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported,false)
})

for (const [scheme,remoteName] of [['vscode-remote','ssh-remote'],['customfs',undefined]]) {
  for (const native of [false,true]) test('trusted '+scheme+' editor suggestions with native='+native,async()=>{
    const s=await session(native?['inlineCompletionsAdditions']:[],undefined,{}, {},{remoteName})
    const doc=shellEditor(s)
    const root={scheme,authority:'test-host',path:'/repo',toString:()=>scheme+'://test-host/repo'}
    doc.uri={scheme,authority:root.authority,path:'/repo/private/path.sh'}
    s.vscode.workspace.getWorkspaceFolder=uri=>uri===doc.uri?{uri:root}:undefined
    await s.command('toggle')
    assert.match(s.status.text,/ On$/)
    if(native){
      assert.equal(s.selector.scheme,scheme)
      assert.equal(s.selector.pattern.root.toString(),root.toString())
      assert.ok(s.metadata.excludes.includes('github.copilot'))
    }else{
      assert.ok([scheme,'*'].includes(s.selector.scheme))
    }
    await s.command('suggest')
    assert.equal(s.sent.length,1)
    assert.equal(s.sent[0].relativeWorkspacePath,'private/path.sh')
    assert.equal(s.sent[0].contents,doc.getText())
    const pos=s.vscode.window.activeTextEditor.selection.active
    assert.ok(s.inline.provideInlineCompletionItems(doc,pos)[0])
    await s.command('dismiss')
    doc.uri.path='/repo/keys/private.key'
    await s.command('suggest')
    assert.equal(s.sent.length,1)
    doc.uri.path='/repo/file.sh'
    s.vscode.workspace.getWorkspaceFolder=()=>undefined
    await s.command('suggest')
    assert.equal(s.sent.length,2)
    assert.equal(s.sent[1].relativeWorkspacePath,'/repo/file.sh')
  })
}

test('manual suggestions keep the VS Code path in loose and untitled buffers across languages',async()=>{
  for(const [scheme,path,languageId] of [['file','/private/login.txt','plaintext'],['untitled','Untitled-1','log'],['vscode-remote','/home/user/app.cfg','dotenv']]){
    const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true})
    const doc=shellEditor(s)
    doc.uri={scheme,path,authority:'private-host'}
    doc.languageId=languageId
    s.vscode.workspace.getWorkspaceFolder=()=>undefined
    s.vscode.workspace.asRelativePath=(uri,includeRoot)=>{assert.equal(includeRoot,false);return uri.path}
    await s.command('suggest')
    assert.equal(s.sent[0]?.relativeWorkspacePath,path)
    assert.equal(s.sent[0].languageId,languageId)
    if(languageId==='plaintext')assert.equal(s.metadata,undefined)
    else assert.ok(s.metadata.excludes.includes('github.copilot'))
  }
})

test('language defaults match Copilot for automatic suggestions only',async()=>{
  const setting=require('../package.json').contributes.configuration.properties['cursorTab.editor.enabledLanguages']
  assert.deepEqual(setting.default,{'*':true,plaintext:false,markdown:false,scminput:false})
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true})
  const doc=shellEditor(s)
  let armed=false
  s.vscode.commands.executeCommand=(cmd,key,value)=>{if(key==='cursorTab.active')armed=value}
  s.vscode.window.showInformationMessage=()=>assert.fail('unexpected prompt')
  await s.command('toggleLog')
  for (const language of ['plaintext','markdown','scminput']) {
    doc.languageId=language
    s.open(doc)
    s.change({document:doc,contentChanges:[{range:{start:{line:0}},rangeOffset:15,rangeLength:0,text:'\n'}]})
    assert.equal(armed,false)
    assert.equal(s.metadata,undefined)
    assert.match(s.output.at(-1),/auto result=language .*cursorTab.editor.enabledLanguages/)
    assert.ok(s.output.at(-1).includes('language='+language))
    const count=s.sent.length
    await s.command('suggest')
    assert.equal(s.sent.length,count+1)
    assert.ok(s.inline.provideInlineCompletionItems(doc,s.vscode.window.activeTextEditor.selection.active)[0])
    await s.command('dismiss')
  }
  doc.languageId='shellscript'
  s.open(doc)
  assert.ok(s.metadata)
  s.change({document:doc,contentChanges:[{range:{start:{line:0}},rangeOffset:15,rangeLength:0,text:'\n'}]})
  await wait(420)
  assert.equal(s.sent.at(-1).languageId,'shellscript')
})

test('language overrides beat the wildcard, update live and do not suppress manual requests',async()=>{
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true,'editor.enabledLanguages':{'*':false,plaintext:true}})
  const doc=shellEditor(s)
  const type=()=>s.change({document:doc,contentChanges:[{range:{start:{line:0}},rangeOffset:15,rangeLength:0,text:'\n'}]})
  type()
  assert.equal(s.metadata,undefined)
  doc.languageId='plaintext'
  s.open(doc)
  type()
  await wait(420)
  assert.equal(s.sent.length,1)
  assert.ok(s.metadata)
  await s.vscode.workspace.getConfiguration().update('editor.enabledLanguages',{'*':true,plaintext:false})
  assert.equal(s.metadata,undefined)
  type()
  await wait(420)
  assert.equal(s.sent.length,1)
  doc.uri.path='/private/.env'
  await s.command('suggest')
  assert.equal(s.sent.length,1)
})

test('loose edits debounce normally and changing exclusions cancels work',async()=>{
  const s=await session([],undefined,{}, {'editor.enabled':true})
  const doc=shellEditor(s)
  s.vscode.workspace.getWorkspaceFolder=()=>undefined
  s.deferred=true
  s.change({document:doc,contentChanges:[{range:{start:{line:0}},rangeOffset:15,rangeLength:0,text:'\n'}]})
  await wait(420)
  assert.equal(s.sent.length,1)
  await s.vscode.workspace.getConfiguration().update('editor.excludeGlobs',['**/*.sh'])
  assert.equal(s.signal.aborted,true)
})

test('file glob overrides replace defaults with debug-only feedback and allow files beyond 100k',async()=>{
  const s=await session([],undefined,{}, {'editor.enabled':true})
  const doc=shellEditor(s)
  const update=s.vscode.workspace.getConfiguration().update
  s.vscode.window.showInformationMessage=()=>assert.fail('unexpected notification')
  doc.uri.path='/private/.env'
  await s.command('suggest')
  assert.equal(s.output,undefined)
  await s.command('toggleLog')
  s.change({document:doc,contentChanges:[{range:{start:{line:0}},rangeOffset:15,rangeLength:0,text:'\n'}]})
  assert.match(s.output.at(-1),/auto result=protected-file .*editor.excludeGlobs/)
  s.frames=[[2,{}]]
  for(const name of ['.env.local','a.pem','x/y.key','a.cert','a.crt','.dev.vars','secrets.yml']){
    doc.uri.path='/'+name
    await s.command('suggest')
    assert.match(s.output.at(-1),/manual result=protected-file .*editor.excludeGlobs/)
  }
  assert.equal(s.sent.length,0)
  await update('editor.excludeGlobs',[])
  await s.command('suggest')
  assert.equal(s.sent.length,1)
  await update('editor.excludeGlobs',['private/**'])
  doc.uri.path='/private/login.txt'
  await s.command('suggest')
  assert.equal(s.sent.length,1)
  doc.uri.path='/src/credentials'
  doc.getText=()=> 'a'.repeat(100001)
  await s.command('suggest')
  assert.equal(s.sent.length,2)
  assert.equal(s.sent.at(-1).contents.length,100001)
  assert.doesNotMatch(s.output.join(' '),/private|secrets.yml|credentials|secret_source/)
})

function contextEditor(s,name,text,first=0,last=0){
  const uri={path:'/'+name,scheme:'file',toString:()=>'file:///'+name}
  const position=(line,character=0)=>({line,character,isEqual:o=>o.line===line&&o.character===character})
  const range=(a,x,b,y)=>({start:position(a,x),end:position(b,y)})
  const lines=()=>text.split('\n')
  const doc={version:1,languageId:'typescript',uri,
    get lineCount(){return lines().length},
    lineAt:i=>({text:lines()[i],range:range(i,0,i,lines()[i].length)}),
    offsetAt:p=>lines().slice(0,p.line).reduce((n,v)=>n+v.length+1,0)+p.character,
    getText:r=>r?text.slice(doc.offsetAt(r.start),doc.offsetAt(r.end)):text}
  const editor={document:doc,selections:[{}],selection:{active:position(0),isEmpty:true},
    visibleRanges:[range(first,0,last,lines()[last].length)],setDecorations(){}}
  editor.replace=(start,len,value)=>{
    const change={range:range(0,start,0,start+len),rangeOffset:start,rangeLength:len,text:value}
    text=text.slice(0,start)+value+text.slice(start+len)
    doc.version++
    editor.selection.active=position(0,start+value.length)
    s.change({document:doc,contentChanges:[change]})
  }
  return editor
}

async function contextSession(policy={},settings={}){
  const configs=[]
  const s=await session(['terminalCompletionProvider'],undefined,{}, {'editor.enabled':true,...settings},{
    fetch:async(url,options)=>{
      configs.push([String(url),JSON.parse(options.body)])
      return typeof policy==='function'?policy():Response.json(policy)
    }
  })
  s.configs=configs
  s.frames=[[2,{}]]
  s.vscode.workspace.asRelativePath=uri=>uri.path.slice(1)
  s.focus=(editor,...others)=>{
    s.vscode.window.activeTextEditor=editor
    s.vscode.window.visibleTextEditors=[editor,...others]
    s.activateEditor(editor)
    s.visible?.([editor,...others])
  }
  await tick()
  return s
}

test('editor context joins prior file edits, live errors and visible snippets in a single suggestion',async()=>{
  const s=await contextSession({enableRvfTracking:true,shouldFetchRvfText:true})
  const a=contextEditor(s,'a.ts','oldName\nnot-visible')
  const b=contextEditor(s,'b.ts','newCall')
  s.focus(a)
  await s.command('toggleLog')
  a.replace(0,7,'newNam')
  a.replace(6,0,'e')
  s.focus(b,a)
  const range={start:{line:0,character:1},end:{line:0,character:4}}
  const error={range,message:'unknown function',severity:0,source:'ts',relatedInformation:[
    {message:'declared here',location:{uri:a.document.uri,range}}]}
  s.vscode.languages.getDiagnostics=()=>[error,{...error,severity:1,message:'warning'}]
  await s.command('suggest')
  assert.equal(s.payloads.length,1)
  const body=s.payloads[0]
  assert.deepEqual(body.fileDiffHistories,[{fileName:'a.ts',diffHistory:['1-|oldName\n1+|newName\n'],diffHistoryTimestamps:[]}])
  assert.equal(body.linterErrors.relativeWorkspacePath,'b.ts')
  assert.equal(body.linterErrors.errors.length,1)
  assert.equal(body.linterErrors.errors[0].severity,1)
  assert.deepEqual(body.linterErrors.errors[0].range.startPosition,{line:1,column:2})
  assert.equal(body.linterErrors.errors[0].relatedInformation[0].message,'declared here')
  assert.deepEqual(body.additionalFiles[0].visibleRangeContent,['newName'])
  assert.equal(body.additionalFiles[0].isOpen,true)
  assert.doesNotMatch(JSON.stringify(body),/not-visible/)
  assert.doesNotMatch(s.output.join(' '),/a\.ts|b\.ts|newName|unknown function|oldName/)
  assert.equal(s.configs.length,1)
  assert.match(s.configs[0][0],/AiService\/CppConfig$/)
  s.focus(b)
  await s.command('suggest')
  assert.equal(s.payloads[1].additionalFiles[0].isOpen,false)
  assert.deepEqual(s.payloads[1].additionalFiles[0].visibleRangeContent,['newName'])
})

test('editor context honors existing exclusions and clears retained content on policy changes',async()=>{
  const s=await contextSession({enableRvfTracking:true,shouldFetchRvfText:true},{'terminal.enabled':true})
  const a=contextEditor(s,'a.ts','removedBody')
  const b=contextEditor(s,'b.ts','target')
  const secret=contextEditor(s,'.env','notForCursor')
  s.focus(a)
  a.replace(0,11,'addedBody')
  s.focus(b,a,secret)
  await s.command('suggest')
  assert.match(JSON.stringify(s.payloads[0]),/removedBody/)
  assert.doesNotMatch(JSON.stringify(s.payloads[0]),/notForCursor|\.env/)
  await s.vscode.workspace.getConfiguration().update('editor.excludeGlobs',['**/a.ts','**/.env'])
  await s.command('suggest')
  assert.doesNotMatch(JSON.stringify(s.payloads[1]),/addedBody|removedBody|a\.ts|notForCursor/)
  await s.request('git st')
  assert.equal(s.payloads[2].fileDiffHistories,undefined)
  assert.equal(s.payloads[2].additionalFiles,undefined)
  assert.equal(s.payloads[2].linterErrors,undefined)
})

test('editor context handles multiple cursors in CRLF documents, then forgets edits on account switch',async()=>{
  const s=await contextSession({enableRvfTracking:true,shouldFetchRvfText:true})
  const a=contextEditor(s,'a.ts','abc\r\nxyz')
  const b=contextEditor(s,'b.ts','current')
  s.focus(a)
  a.document.getText=()=> 'a😀c\r\nx!z'
  a.document.version++
  s.change({document:a.document,contentChanges:[
    {rangeOffset:1,rangeLength:1,text:'😀',range:{start:{line:0}}},
    {rangeOffset:6,rangeLength:1,text:'!',range:{start:{line:1}}}
  ]})
  s.focus(b)
  await s.command('suggest')
  assert.deepEqual(s.payloads[0].fileDiffHistories[0].diffHistory,['1-|abc\n2-|xyz\n1+|a😀c\n2+|x!z\n'])
  s.setCredential('other')
  await tick()
  await s.command('suggest')
  assert.doesNotMatch(JSON.stringify(s.payloads[1]),/a\.ts|abc|xyz|😀/)
  assert.equal(s.configs.length,2)
})

test('editor context drops even closed snippets and old edits after language or size changes',async()=>{
  const s=await contextSession({enableRvfTracking:true,shouldFetchRvfText:true},{'editor.maxFileChars':12,'editor.largeFileThresholdChars':12})
  const one=contextEditor(s,'one.ts','before')
  const two=contextEditor(s,'two.ts','before')
  const main=contextEditor(s,'main.ts','main')
  s.focus(one)
  one.replace(0,6,'after')
  s.focus(two)
  two.replace(0,6,'after')
  two.replace(5,0,' beyond limit')
  s.close(one.document)
  const reopened=contextEditor(s,'one.ts','markdown')
  reopened.document.languageId='markdown'
  s.open(reopened.document)
  s.focus(main)
  await s.command('suggest')
  assert.deepEqual(s.payloads[0].additionalFiles,[])
  assert.deepEqual(s.payloads[0].fileDiffHistories,[])
})

test('editor context uses recent unresolved errors and drops stale, invalid and resolved errors',async t=>{
  t.mock.timers.enable({apis:['Date'],now:10000})
  const s=await contextSession()
  const editor=contextEditor(s,'a.ts','a')
  s.focus(editor)
  const problem=(message,character=0)=>({severity:0,message,range:{start:{line:0,character},end:{line:0,character}}})
  const seen=problem('seen')
  let list=[seen,problem('resolved')]
  s.vscode.languages.getDiagnostics=()=>list
  s.select({textEditor:editor})
  list=[problem('invalid',9999),...Array.from({length:10},(_,i)=>problem(String(i))),seen,seen]
  await s.command('suggest')
  assert.deepEqual(s.payloads[0].linterErrors.errors.map(e=>e.message),['0','1','2','3','4','5','6','7','8','9','seen'])
  t.mock.timers.tick(20001)
  await s.command('suggest')
  assert.equal(s.payloads[1].linterErrors.errors.length,10)
})

test('editor context follows RVF flags, range positions, Unicode clipping and expiry',async t=>{
  t.mock.timers.enable({apis:['Date'],now:10000})
  const s=await contextSession({enableRvfTracking:true,excludeRecentlyViewedFilesPatterns:['omit']})
  const main=contextEditor(s,'main.ts','main')
  const secondary=contextEditor(s,'sub.ts','invisible\n'+'x'.repeat(511)+'😀\nlast\nhidden',1,2)
  const omit=contextEditor(s,'omit.ts','ignore')
  s.focus(main,secondary,omit)
  await s.command('suggest')
  const files=s.payloads[0].additionalFiles
  assert.equal(files.length,1)
  assert.deepEqual(files[0].visibleRangeContent,['x'.repeat(511)+'...\nlast'])
  assert.deepEqual(files[0].startLineNumberOneIndexed,[2])
  assert.deepEqual(files[0].visibleRanges,[{startLineNumber:2,endLineNumberInclusive:3}])
  s.focus(main)
  s.close(secondary.document)
  await s.command('suggest')
  assert.deepEqual(s.payloads[1].additionalFiles[0].visibleRangeContent,[''])
  t.mock.timers.tick(900001)
  await s.command('suggest')
  assert.deepEqual(s.payloads[2].additionalFiles,[])
})

test('editor context never waits for CppConfig and ignores late responses after credentials change',async()=>{
  let release
  const s=await contextSession(()=>new Promise(resolve=>{release=resolve}))
  const main=contextEditor(s,'main.ts','main')
  s.focus(main,contextEditor(s,'sub.ts','notVisibleWithoutConfig'))
  await s.command('suggest')
  assert.deepEqual(s.payloads[0].additionalFiles,[])
  const first=release
  s.setCredential('different')
  await tick()
  first(Response.json({enableRvfTracking:true}))
  release(Response.error())
  await tick()
  await s.command('suggest')
  assert.deepEqual(s.payloads[1].additionalFiles,[])
})

const target=(path='lib/callee.ts',line=2,early=false)=>[0,{cursorPredictionTarget:{
  relativePath:path,lineNumberOneIndexed:line,shouldRetriggerCpp:early
}}]
async function crossSession({split=false,policy={},sourceText='call'}={}){
  const s=await contextSession(policy)
  const vs=s.vscode
  const root={scheme:'vscode-remote',authority:'ssh-remote+dev',path:'/repo',toString:()=>'vscode-remote://ssh-remote+dev/repo'}
  const folder={uri:root,name:'repo'}
  const uri=path=>({...root,path,toString:()=>root.toString()+path.slice(5)})
  vs.workspace.workspaceFolders=[folder]
  vs.workspace.getWorkspaceFolder=()=>folder
  vs.workspace.asRelativePath=u=>u.path.slice(6)
  vs.Uri.joinPath=(base,...parts)=>uri(base.path+'/'+parts.join('/'))
  const make=(name,text,column)=>{
    const e=contextEditor(s,name,text)
    e.viewColumn=column
    e.document.uri=uri('/repo/'+name)
    e.decorations=new Map()
    e.setDecorations=(type,rows)=>e.decorations.set(type,rows)
    e.marks=()=>[...e.decorations.values()].flat()
    e.revealRange=range=>{s.revealed=range}
    const at=e.selection.active
    e.document.lineAt=(lineAt=>i=>{
      const line=lineAt(i)
      return {...line,firstNonWhitespaceCharacterIndex:line.text.length-line.text.trimStart().length,
        isEmptyOrWhitespace:!line.text.trim()}
    })(e.document.lineAt)
    e.document.positionAt=offset=>{
      const lines=e.document.getText().slice(0,offset).split('\n')
      return {...at,line:lines.length-1,character:lines.at(-1).length,
        isEqual(other){return this.line===other.line&&this.character===other.character}}
    }
    return e
  }
  s.source=make('main.ts',sourceText,1)
  s.dest=make('lib/callee.ts','head\n  call()',2)
  s.source.selection.active=s.source.document.positionAt(4)
  s.focus(s.source,...(split?[s.dest]:[]))
  vs.workspace.textDocuments=vs.window.visibleTextEditors.map(e=>e.document)
  s.opens=[]
  vs.workspace.openTextDocument=async u=>{
    s.opens.push(u)
    if(u.toString()!==s.dest.document.uri.toString())throw Error('missing')
    vs.workspace.textDocuments.push(s.dest.document)
    s.open(s.dest.document)
    return s.dest.document
  }
  s.shows=[]
  vs.window.showTextDocument=async(doc,opts)=>{
    assert.equal(doc,s.dest.document)
    s.shows.push(opts)
    vs.window.activeTextEditor=undefined
    s.activateEditor(undefined)
    s.focus(s.dest,s.source)
    return s.dest
  }
  s.keys={}
  vs.commands.executeCommand=(cmd,k,v)=>{if(cmd==='setContext')s.keys[k]=v}
  s.ask=async(...frames)=>{s.frames=[...frames,[2,{}]];await s.command('suggest');await tick()}
  await s.command('toggleLog')
  return s
}

test('cross-file target-only response offers a hint, jumps via Tab and requests one edit in the destination',async()=>{
  const s=await crossSession()
  await s.ask(target())
  assert.equal(s.keys['cursorTab.pending'],true)
  assert.equal(s.shows.length,0)
  assert.match(JSON.stringify(s.source.marks()),/callee\.ts.*2/)
  assert.equal(s.opens[0].authority,'ssh-remote+dev')
  s.frames=[[0,{text:'extra'}],[2,{}]]
  await s.command('accept')
  await tick()
  assert.equal(s.shows.length,1)
  assert.equal(s.source.marks().length,0)
  assert.equal(s.dest.document.getText(),'head\n  call()')
  assert.equal(s.revealed.start.line,1)
  assert.equal(s.revealed.start.character,2)
  assert.equal(s.payloads.length,2)
  assert.equal(s.payloads[1].currentFile.relativeWorkspacePath,'lib/callee.ts')
  assert.deepEqual(s.payloads[1].currentFile.cursorPosition,{line:1,column:2})
  assert.equal(s.payloads[1].cppIntentInfo.source,'cursor_prediction')
  assert.equal(s.inline.provideInlineCompletionItems(s.dest.document,s.dest.selection.active)[0].insertText,'extra')
  assert.doesNotMatch(s.output.join(' '),/callee|main\.ts|ssh-remote|call\(\)/)
})

test('cross-file visible target follows accepted edits, reuses the split and does not double request',async()=>{
  const s=await crossSession({split:true})
  await s.ask([0,{text:'s'}],target('lib/callee.ts',2,true))
  assert.equal(s.source.marks().length,0)
  assert.equal(s.payloads.length,1)
  s.frames=[[0,{text:'new'}],[2,{}]]
  s.source.replace(4,0,'s')
  s.select({textEditor:s.source})
  await tick()
  assert.equal(s.keys['cursorTab.pending'],true)
  assert.ok(s.dest.marks().length)
  assert.equal(s.shows.length,0)
  assert.equal(s.payloads[1].currentFile.relativeWorkspacePath,'lib/callee.ts')
  await s.command('accept')
  await tick()
  assert.equal(s.opens.length,0)
  assert.match(s.output.join(' '),/jump result=queued/)
  assert.equal(s.shows[0].viewColumn,2)
  assert.equal(s.payloads.length,2)
  assert.equal(s.inline.provideInlineCompletionItems(s.dest.document,s.dest.selection.active)[0].insertText,'new')
})

test('cross-file jumps are withdrawn on dismiss and destination changes',async()=>{
  const s=await crossSession({split:true})
  await s.ask(target())
  assert.ok(s.dest.marks().length)
  await s.command('dismiss')
  assert.equal(s.dest.marks().length,0)
  await s.command('accept')
  assert.equal(s.shows.length,0)
  await s.ask(target())
  s.dest.replace(0,4,'other')
  await s.command('accept')
  assert.equal(s.shows.length,0)
  assert.equal(s.source.marks().length,0)
})

test('cross-file delayed stream target wins over continuation after an early acceptance',async()=>{
  const s=await crossSession()
  s.deferred=true
  const done=s.command('suggest')
  await tick()
  const stream=s.stream
  pushFrame(stream,ranged(1,1,'calls'))
  await tick()
  s.source.replace(4,0,'s')
  s.select({textEditor:s.source})
  pushFrame(stream,target()[1])
  assert.equal(s.shows.length,0)
  pushFrame(stream,{},2)
  stream.push(null)
  await done
  await tick()
  assert.equal(s.payloads.length,1)
  assert.ok(s.source.marks().length)
  s.deferred=false
  s.frames=[target('main.ts',1),[0,{text:'new'}],target('main.ts',1),[2,{}]]
  await s.command('accept')
  await tick()
  assert.equal(s.payloads.length,2)
  assert.equal(s.dest.marks().length,0)
  assert.equal(s.inline.provideInlineCompletionItems(s.dest.document,s.dest.selection.active)[0].insertText,'new')
  s.dest.replace(7,0,'new')
  s.dest.selection.active=s.dest.document.positionAt(10)
  s.select({textEditor:s.dest})
  await tick()
  assert.equal(s.payloads.length,2)
  assert.match(JSON.stringify(s.dest.marks()),/Tab → main\.ts:1/)
  assert.equal(s.keys['cursorTab.pending'],true)
  await s.command('dismiss')
  assert.equal(s.dest.marks().length,0)
  assert.equal(s.keys['cursorTab.pending'],false)
})

test('cross-file late opens cannot resurrect a dismissed hint or a stale session',async()=>{
  for(const action of ['dismiss','signOut']){
    const s=await crossSession()
    let release
    s.vscode.workspace.openTextDocument=()=>new Promise(resolve=>{release=resolve})
    await s.ask(target())
    await s.command(action)
    release(s.dest.document)
    await tick()
    assert.equal(s.source.marks().length,0)
    await s.command('accept')
    assert.equal(s.shows.length,0)
  }
})

test('each segment keeps its first jump and resumes a queued edit before the next jump',async()=>{
  const s=await crossSession({sourceText:'call\n  next\n  last'})
  await s.ask(target('main.ts',0),target('main.ts',2),target(),
    [0,{beginEdit:true,...ranged(2,2,'  xnext')}],target('main.ts',3),target())
  assert.match(JSON.stringify(s.source.marks()),/Tab → main\.ts:2/)
  s.frames=[[2,{}]]
  await s.command('accept')
  await tick()
  assert.equal(s.source.selection.active.line,1)
  assert.equal(s.sent.length,1)
  assert.equal(s.inline.provideInlineCompletionItems(s.source.document,s.source.selection.active)[0].insertText,'x')
  s.source.replace(7,0,'x')
  s.select({textEditor:s.source})
  await tick()
  assert.match(JSON.stringify(s.source.marks()),/Tab → main\.ts:3/)
  assert.equal(s.opens.length,0)
  await s.command('accept')
  assert.equal(s.source.selection.active.line,2)
  assert.equal(s.sent.length,2)
})

test('queued edits after the first jump suppress duplicate same-file retriggers',async()=>{
  const s=await crossSession({sourceText:'call\n  next\n  last'})
  await s.ask([0,ranged(1,1,'calls')],target('main.ts',2,true),target(),
    [0,ranged(2,2,'  xnext')],target('main.ts',3),target())
  s.frames=[[2,{}]]
  s.source.replace(4,0,'s')
  s.select({textEditor:s.source})
  await tick()
  assert.match(JSON.stringify(s.source.marks()),/Tab → main\.ts:2/)
  await s.command('accept')
  await tick()
  assert.equal(s.sent.length,1)
  assert.equal(s.inline.provideInlineCompletionItems(s.source.document,s.source.selection.active)[0].insertText,'x')
  s.source.replace(8,0,'x')
  s.select({textEditor:s.source})
  await tick()
  assert.match(JSON.stringify(s.source.marks()),/Tab → main\.ts:3/)
  await s.command('dismiss')
  assert.equal(s.sent.length,1)
  assert.equal(s.opens.length,0)
})

test('later jump accounts for earlier line shifts but ignores an edit below the destination',async()=>{
  const s=await crossSession({sourceText:'call\n  destination\n  tail'})
  await s.ask([0,ranged(1,1,'call\nnew')],target('main.ts',3),
    [0,ranged(3,3,'  tail\nmore')],target('main.ts',2))
  s.source.replace(4,0,'\nnew')
  s.source.selection.active=s.source.document.positionAt(8)
  s.select({textEditor:s.source})
  await tick()
  assert.match(s.status.text,/main\.ts:4/)
  await s.command('accept')
  const end=s.source.document.getText().length
  s.source.replace(end,0,'\nmore')
  s.source.selection.active=s.source.document.positionAt(end+5)
  s.select({textEditor:s.source})
  await tick()
  assert.match(s.status.text,/main\.ts:3/)
})

test('first jump after an unchanged edit opens its own file without replaying source edits there',async()=>{
  const s=await crossSession({sourceText:'call\nnext'})
  await s.ask([0,ranged(1,1,'call')],target(),target('main.ts',1),
    [0,ranged(2,2,'next()')],target('main.ts',1))
  assert.match(JSON.stringify(s.source.marks()),/Tab → lib\/callee\.ts:2/)
  s.frames=[[2,{}]]
  await s.command('accept')
  await tick()
  assert.equal(s.sent.length,2)
  assert.equal(s.sent.at(-1).relativeWorkspacePath,'lib/callee.ts')
  assert.equal(s.source.document.getText(),'call\nnext')
  assert.equal(s.dest.document.getText(),'head\n  call()')
})

test('Tab allows adjacent jumps but stops when the follow-up only has more jumps',async()=>{
  const s=await crossSession({sourceText:'    \n  next\n  last'})
  await s.ask(target('main.ts',2))
  assert.match(JSON.stringify(s.source.marks()),/Tab → main\.ts:2/)
  s.frames=[target('main.ts',3),target(),[2,{}]]
  await s.command('accept')
  await tick()
  assert.equal(s.source.selection.active.line,1)
  assert.equal(s.source.marks().length,0)
  assert.equal(s.keys['cursorTab.pending'],false)
  assert.equal(s.opens.length,0)
  assert.equal(s.sent.length,2)
  assert.equal(s.source.document.getText(),'    \n  next\n  last')
  await s.ask(target('main.ts',3))
  assert.match(JSON.stringify(s.source.marks()),/Tab → main\.ts:3/)
})

test('Tab skips jumps around unchanged ranges and resumes navigation after a real edit',async()=>{
  for(const followup of [false,true]){
    const s=await crossSession({sourceText:'call\n  next\n  last'})
    const tail=[[0,ranged(1,1,'call')],target(),target('main.ts',1),
      [0,ranged(2,2,'  xnext')],target('main.ts',3)]
    await s.ask(target('main.ts',2),...(followup?[]:tail))
    s.frames=followup?[target(),...tail,[2,{}]]:[[2,{}]]
    await s.command('accept')
    await tick()
    assert.equal(s.source.selection.active.line,1)
    assert.equal(s.opens.length,0)
    assert.equal(s.inline.provideInlineCompletionItems(s.source.document,s.source.selection.active)[0].insertText,'x')
    s.source.replace(7,0,'x')
    s.select({textEditor:s.source})
    await tick()
    assert.match(JSON.stringify(s.source.marks()),/Tab → main\.ts:3/)
    assert.equal(s.sent.length,followup?2:1)
  }
})

test('accepting the edit after skipped jumps runs the normal NES continuation once',async()=>{
  const s=await crossSession({sourceText:'call\n  next'})
  await s.ask(target('main.ts',2))
  s.frames=[target(),target('main.ts',1),[0,ranged(2,2,'  xnext')],[2,{}]]
  await s.command('accept')
  await tick()
  assert.equal(s.sent.length,2)
  assert.equal(s.payloads[1].cppIntentInfo.source,'cursor_prediction')
  assert.equal(s.inline.provideInlineCompletionItems(s.source.document,s.source.selection.active)[0].insertText,'x')
  s.frames=[[0,{text:'more'}],[2,{}]]
  s.source.replace(7,0,'x')
  s.select({textEditor:s.source})
  await tick()
  assert.equal(s.sent.length,3)
  assert.equal(s.sent[2].contents,'call\n  xnext')
  assert.equal(s.output.filter(x=>x.includes('continuation start')).length,1)
  assert.equal(s.inline.provideInlineCompletionItems(s.source.document,s.source.selection.active)[0].insertText,'more')
})

test('a prefetched cross-file prediction skips another jump and keeps the insertion',async()=>{
  const s=await crossSession({split:true})
  await s.ask([0,{text:'s'}],target('lib/callee.ts',2,true))
  s.frames=[target('main.ts',1),[0,{text:'new'}],[2,{}]]
  s.source.replace(4,0,'s')
  s.select({textEditor:s.source})
  await tick()
  s.frames=[[2,{}]]
  await s.command('accept')
  await tick()
  assert.equal(s.sent.length,2)
  assert.equal(s.inline.provideInlineCompletionItems(s.dest.document,s.dest.selection.active)[0].insertText,'new')
})

test('cross-file skips invalid, excluded and missing targets, keeps continuation',async()=>{
  const s=await crossSession()
  for(const frame of [target('../outside'),target('command:foo'),target('lib/callee.ts',0),
    target('lib/callee.ts',1.5),target('lib/callee.ts',30),target('missing.ts')]){
    await s.ask(frame)
    assert.equal(s.source.marks().length,0)
    await s.command('accept')
  }
  assert.equal(s.shows.length,0)
  assert.equal(s.opens.some(u=>u.path.includes('outside')||u.path.includes('command:')),false)
  await s.vscode.workspace.getConfiguration().update('editor.excludeGlobs',['**/callee.ts'])
  await s.ask([0,{text:'s'}],target())
  const before=s.sent.length
  s.frames=[[2,{}]]
  s.source.replace(4,0,'s')
  s.select({textEditor:s.source})
  await tick()
  assert.equal(s.sent.length,before+1)
  assert.equal(s.sent.at(-1).relativeWorkspacePath,'main.ts')
  assert.equal(s.source.marks().length,0)
})

test('cross-file accepts a non-edit target after unchanged text, suppresses repeated dismissals until an edit',async()=>{
  const s=await crossSession()
  for(let i=0;i<2;i++){
    await s.ask([0,ranged(1,1,'call')],target())
    assert.ok(s.source.marks().length)
    await s.command('dismiss')
  }
  await s.ask(target())
  assert.equal(s.source.marks().length,0)
  s.source.replace(4,0,'s')
  await s.ask(target())
  assert.ok(s.source.marks().length)
  await s.command('dismiss')
})

test('cross-file pretrigger is cancelled by Escape and survives a valid Tab mid-stream',async()=>{
  for(const cancel of [true,false]){
    const s=await crossSession({split:true})
    await s.ask([0,{text:'s'}],target('lib/callee.ts',2,true))
    s.deferred=true
    s.source.replace(4,0,'s')
    s.select({textEditor:s.source})
    await tick()
    assert.equal(s.sent.length,2)
    const stream=s.stream
    if(cancel){
      await s.command('dismiss')
      assert.ok(s.signal.aborted)
      assert.equal(s.shows.length,0)
      continue
    }
    await s.command('accept')
    pushFrame(stream,{text:'rename'})
    pushFrame(stream,{},2)
    stream.push(null)
    await tick()
    assert.equal(s.sent.length,2)
    assert.equal(s.inline.provideInlineCompletionItems(s.dest.document,s.dest.selection.active)[0].insertText,'rename')
  }
})

test('cross-file user activity during editor activation supersedes the predicted caret',async()=>{
  for(const action of ['click','source-edit','other-editor']){
    const s=await crossSession({split:true})
    await s.ask(target())
    let finish
    s.vscode.window.showTextDocument=async()=>{
      s.focus(s.dest,s.source)
      await new Promise(resolve=>{finish=resolve})
      return s.dest
    }
    const opening=s.command('accept')
    await tick()
    if(action==='click')s.select({textEditor:s.dest,kind:2})
    else if(action==='source-edit')s.source.replace(0,4,'different')
    else s.focus(contextEditor(s,'else.ts','more'))
    finish()
    await opening
    assert.equal(s.dest.selection.active.line,0)
    assert.equal(s.payloads.length,1)
    assert.equal(s.keys['cursorTab.pending'],false)
  }
})

test('cross-file absolute paths prefer the current remote when paths collide',async()=>{
  const s=await crossSession({split:true})
  const other=contextEditor(s,'lib/callee.ts','other\nremote')
  other.document.uri={...s.dest.document.uri,authority:'other',toString:()=>'vscode-remote://other/repo/lib/callee.ts'}
  s.vscode.workspace.textDocuments.unshift(other.document)
  await s.ask(target('/repo/lib/callee.ts'))
  assert.ok(s.dest.marks().length)
  await s.command('dismiss')
})

test('editor debounce follows the live setting and only delays typing',async t=>{
  const s=await session([],undefined,{}, {'editor.enabled':true})
  const doc=shellEditor(s)
  s.frames=[[2,{}]]
  const type=()=>{
    doc.version++
    s.change({document:doc,contentChanges:[{range:{start:{line:0}},rangeOffset:15,rangeLength:0,text:'\n'}]})
  }
  t.mock.timers.enable({apis:['setTimeout']})
  type()
  t.mock.timers.tick(200)
  type()
  t.mock.timers.tick(249)
  await tick()
  assert.equal(s.sent.length,0)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(s.sent.length,1)
  const setting=require('../package.json').contributes.configuration.properties['cursorTab.editor.debounceMs']
  assert.equal(setting.default,250)
  assert.equal(setting.scope,'application')
  assert.equal(setting.minimum,0)
  for(const [value,ms] of [[960,960],[0,0],[-2,250],['1',250],[1.5,250],[2147483648,250]]){
    await s.vscode.workspace.getConfiguration().update('editor.debounceMs',value)
    const count=s.sent.length
    type()
    if(ms>0){
      t.mock.timers.tick(ms-1)
      await tick()
      assert.equal(s.sent.length,count)
    }
    t.mock.timers.tick(ms?1:0)
    await tick()
    assert.equal(s.sent.length,count+1)
  }
  await s.vscode.workspace.getConfiguration().update('editor.debounceMs',3000)
  type()
  const before=s.sent.length
  await s.command('suggest')
  t.mock.timers.tick(3000)
  await tick()
  assert.equal(s.sent.length,before+1)
})

test('single undo and redo request fresh predictions at the restored caret after debounce',async t=>{
  const s=await crossSession()
  const change=s.change
  t.mock.timers.enable({apis:['setTimeout']})
  s.frames=[[2,{}]]
  for(const reason of [1,2]){
    s.change=event=>change({...event,reason})
    s.source.replace(0,1,reason===1?'C':'c')
    s.source.selection.active=s.source.document.positionAt(4)
    s.select({textEditor:s.source})
    t.mock.timers.tick(249)
    await tick()
    assert.equal(s.sent.length,reason-1)
    t.mock.timers.tick(1)
    await tick()
    assert.equal(s.sent.length,reason)
    assert.equal(s.sent.at(-1).cursorPosition.column,4)
    assert.equal(s.sent.at(-1).contents,s.source.document.getText())
  }
})

test('terminal shares live debounce and starts the 10 second request timeout after waiting',async t=>{
  const delays=[],timeouts=[]
  const timeout=AbortSignal.timeout
  t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);return timeout(ms)})
  const s=await session(['terminalCompletionProvider'],undefined,{}, {'terminal.enabled':true},{
    'node:timers/promises':{setTimeout:async ms=>{delays.push(ms);assert.equal(timeouts.length,0)}}
  })
  for(const ms of [250,710,0]){
    if(ms!==250)s.config['editor.debounceMs']=ms
    timeouts.length=delays.length=0
    const items=await s.request('git lo')
    assert.equal(items.length,1)
    assert.deepEqual(delays,ms?[ms]:[])
    assert.deepEqual(timeouts,[10000])
  }
})

test('large editor requests preserve line numbers and plan edits against the original text',async()=>{
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true})
  const doc=shellEditor(s)
  const lines=Array.from({length:1200},(_,i)=>String(i)+'x'.repeat(50)+'😀')
  const text=lines.join('\r\n')
  const pos={line:600,character:lines[600].length,isEqual:other=>pos===other}
  const caret=lines.slice(0,601).join('\r\n').length
  const editor=s.vscode.window.activeTextEditor
  editor.selection.active=pos
  doc.getText=()=>text
  doc.lineCount=lines.length
  doc.offsetAt=p=>p===pos?caret:text.length
  s.frames=[[0,ranged(601,601,lines[600]+'!')],[0,ranged(602,602,lines[601]+'?')],[2,{}]]
  await s.command('toggleLog')
  await s.command('suggest')
  const request=s.sent[0]
  const expected=lines.map((x,i)=>i>=300&&i<900?x:'').join('\r\n')
  assert.equal(request.contents.length,expected.length)
  assert.equal(request.contents,expected)
  assert.deepEqual(request.cursorPosition,{line:600,column:pos.character})
  assert.equal(s.inline.provideInlineCompletionItems(doc,pos)[0].insertText,'!')
  const next=caret+1+2+lines[601].length
  assert.ok(s.output.some(line=>line.includes('offsets='+caret+'..'+caret+'(1),'+next+'..'+next+'(1)')))
  assert.ok(s.output.some(line=>line.includes('sentChars='+expected.length)))
  assert.doesNotMatch(s.output.join(' '),/xxxxx/)
})

test('editor file length uses one inclusive configurable limit and never arms Esc on skip',async()=>{
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true,largeFileOptimizations:false})
  const doc=shellEditor(s)
  const end={line:0,character:0}
  let length=0,armed=false
  s.vscode.commands.executeCommand=(cmd,key,value)=>{if(key==='cursorTab.active')armed=value}
  doc.lineAt=index=>{assert.equal(index,doc.lineCount-1);return {range:{end}}}
  doc.offsetAt=pos=>pos===end?length:16
  const read=doc.getText
  s.frames=[[2,{}]]
  s.vscode.window.showInformationMessage=()=>assert.fail('unexpected notification')
  await s.command('toggleLog')
  for(const [limit,units,skip] of [[undefined,5000000,false],[undefined,5000001,true],[0,6000000,true],[1000000,1000001,true],[16,16,false],[16,17,true]]){
    doc.lineCount=units>300001?300001:2
    length=units
    doc.version++
    doc.getText=skip?()=>assert.fail('read oversized text'):read
    if(limit===16)await s.vscode.workspace.getConfiguration().update('editor.largeFileThresholdChars',16)
    if(limit!==undefined)await s.vscode.workspace.getConfiguration().update('editor.maxFileChars',limit)
    s.change({document:doc,contentChanges:[{range:{start:{line:0}},rangeOffset:15,rangeLength:0,text:'\n'}]})
    assert.equal(armed,!skip)
    assert.equal(!!s.metadata,!skip)
    if(skip)assert.match(s.output.at(-1),/auto result=size .*editor.maxFileChars/)
    const before=s.sent.length
    await s.command('suggest')
    assert.equal(s.sent.length,before+(skip?0:1))
    if(skip){
      assert.match(s.output.at(-1),/manual result=size .*editor.maxFileChars/)
      assert.ok(s.output.at(-1).includes(`chars=${units} limit=${limit||5000000}`))
      assert.doesNotMatch(s.output.at(-1),/frames=|http=/)
    }
  }
})

test('opted-in terminal sends arguments unchanged without credential scanning',async()=>{
  const s=await session(['terminalCompletionProvider'],undefined,{}, {'terminal.enabled':true})
  s.terminal.state.shell='nu'
  s.terminal.shellIntegration=undefined
  const line='export API_KEY=fake'
  await s.request(line)
  assert.equal(s.sent.length,1)
  assert.equal(s.sent[0]?.contents,line)
})

test('trusted remote terminal can complete independently using local sign-in',async()=>{
  const s=await session(['terminalCompletionProvider'],undefined,{}, {},{remoteName:'custom-remote'})
  s.vscode.window.showInformationMessage=()=>assert.fail('unexpected toast')
  await s.command('toggleTerminal')
  assert.ok(s.provider)
  assert.equal((await s.request('git lo'))[0].label,'log --all')
  assert.match(s.status.text,/ Off$/)
  await s.command('toggleTerminal')
  assert.equal(s.provider,undefined)
})

test('untrusted remote workspaces cannot send editor or terminal input',async()=>{
  const s=await session(['inlineCompletionsAdditions','terminalCompletionProvider'],undefined,{},
    {'editor.enabled':true,'terminal.enabled':true},{remoteName:'ssh-remote',trusted:false})
  shellEditor(s).uri.scheme='vscode-remote'
  await s.command('suggest')
  assert.equal(s.sent.length,0)
  assert.equal(s.metadata,undefined)
  assert.equal(s.provider,undefined)
})

for (const chinese of [false,true]) test('synced switches respect local sign-in and Off priority '+(chinese?'zh-cn':'en'),async()=>{
  const s=await session(['inlineCompletionsAdditions','terminalCompletionProvider'],undefined,
    chinese?require('../l10n/bundle.l10n.zh-cn.json'):{},
    {'editor.enabled':true,'terminal.enabled':true},{signedOut:true})
  const label=chinese?'未登录':'Not signed in'
  const expectStatus=value=>assert.equal(s.status.text,'$(cursor-tab-mark) '+value)
  const off=chinese?'已关闭':'Off'
  shellEditor(s)
  expectStatus(label)
  assert.equal(s.status.command,'cursorTab.signIn')
  assert.ok(s.status.accessibilityInformation.label.includes(label))
  assert.equal(s.metadata,undefined)
  assert.equal(s.provider,undefined)
  await s.command('suggest')
  assert.equal(s.connections.length,0)
  expectStatus(label)
  const picker={activeItems:[],onDidAccept(){},onDidHide(fn){this.hide=fn},dispose(){},show(){}}
  s.vscode.window.createQuickPick=()=>picker
  await s.command('options')
  assert.deepEqual(picker.items.slice(0,2).map(i=>i.description),[label,label])
  await s.command('toggle')
  expectStatus(off)
  assert.equal(s.status.command,'cursorTab.toggle')
  await s.vscode.workspace.getConfiguration().update('editor.enabled',true)
  expectStatus(label)
  s.setCredential('other window')
  await tick()
  expectStatus(chinese?'已开启':'On')
  assert.ok(s.metadata)
  assert.ok(s.provider)
  assert.equal(picker.items[0].description,chinese?'已开启':'On')
  s.setCredential(undefined)
  await tick()
  expectStatus(label)
  assert.equal(s.config['editor.enabled'],true)
  assert.equal(s.metadata,undefined)
  assert.equal(s.provider,undefined)
  picker.hide()
  await s.command('signOut')
  expectStatus(off)
})

test('clicking Not signed in signs in with the existing switch and logs out to Off',async()=>{
  const s=await session([],undefined,{}, {'editor.enabled':true},{
    signedOut:true,'node:timers/promises':{setTimeout:async()=>{}},
    fetch:async()=>Response.json({accessToken:'fake-login'})
  })
  let opened=0
  s.vscode.env.openExternal=async()=>{opened++;return true}
  s.vscode.window.withProgress=(_,run)=>run(null,{onCancellationRequested:()=>({dispose(){}})})
  await s.commands[s.status.command]()
  assert.equal(opened,1)
  assert.match(s.status.text,/ On$/)
  assert.equal(s.config['editor.enabled'],true)
  await s.command('signOut')
  assert.match(s.status.text,/ Off$/)
  assert.equal(await s.secrets.get(),undefined)
})

test('missing token during prediction and secret read failures never imply server denial',async()=>{
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true})
  shellEditor(s)
  s.secrets.get=async()=>undefined
  await s.command('suggest')
  assert.match(s.status.text,/Not signed in/)
  s.secrets.get=async()=>{throw new Error('storage error')}
  s.setCredential('unreadable')
  await tick()
  assert.match(s.status.text,/Sign-in unavailable/)
  assert.equal(s.connections.length,0)
  assert.equal(s.metadata,undefined)
  await s.command('toggle')
  assert.match(s.status.text,/ Off$/)
})

test('a stale credential check cannot override a newer sign-out',async()=>{
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true})
  let finish
  s.secrets.get=()=>new Promise(resolve=>{finish=resolve})
  s.setCredential('old')
  assert.equal(s.metadata,undefined)
  s.secrets.get=async()=>undefined
  s.setCredential(undefined)
  await tick()
  finish('stale')
  await tick()
  assert.match(s.status.text,/Not signed in/)
  assert.equal(s.metadata,undefined)
})

test('server denial stays distinct from missing local credentials',async()=>{
  const s=await session(['terminalCompletionProvider'],undefined,{}, {'editor.enabled':true,'terminal.enabled':true})
  shellEditor(s)
  s.httpStatus=403
  await s.command('suggest')
  assert.match(s.status.text,/Access denied/)
  await s.command('toggle')
  assert.match(s.status.text,/Off$/)
  const picker={activeItems:[],onDidAccept(){},onDidHide(fn){this.hide=fn},dispose(){},show(){}}
  s.vscode.window.createQuickPick=()=>picker
  await s.command('options')
  assert.equal(s.provider,undefined)
  assert.deepEqual(picker.items.slice(0,2).map(i=>i.description),['Off','Access denied'])
  await s.command('toggleTerminal')
  const commands=[]
  s.vscode.commands.executeCommand=async name=>commands.push(name)
  await s.command('toggleTerminal')
  assert.deepEqual(commands,['cursorTab.signIn'])
  assert.equal(s.provider,undefined)
  await s.vscode.workspace.getConfiguration().update('terminal.enabled',true)
  assert.equal(s.provider,undefined)
  s.setCredential('new login')
  await tick()
  assert.ok(s.provider)
  assert.deepEqual(picker.items.slice(0,2).map(i=>i.description),['Off','On'])
  picker.hide()
})

test('removing local credentials cancels pending consent and releases active requests',async()=>{
  const s=await session(['terminalCompletionProvider','inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true})
  shellEditor(s)
  let answer
  s.vscode.window.showWarningMessage=()=>new Promise(resolve=>{answer=resolve})
  const enabling=s.command('toggleTerminal')
  s.deferred=true
  const pending=s.command('suggest')
  await tick()
  assert.equal(s.signal.aborted,false)
  s.setCredential(undefined)
  answer('Enable')
  await Promise.all([pending,enabling])
  assert.equal(s.signal.aborted,true)
  assert.notEqual(s.config['terminal.enabled'],true)
  assert.equal(s.provider,undefined)
  assert.equal(s.metadata,undefined)
  assert.match(s.status.text,/Not signed in/)
})

test('editor enablement survives reload, covers multiple roots and honors scope and sign out', async()=>{
  const manifest=require('../package.json')
  assert.equal(manifest.contributes.configuration.properties['cursorTab.verbose'],undefined)
  const setting=manifest.contributes.configuration.properties['cursorTab.editor.enabled']
  assert.equal(setting.default,false)
  assert.equal(setting.scope,'application')
  const first=await session([])
  await first.command('toggle')
  const s=await session([],undefined,{},first.config)
  const doc=shellEditor(s)
  s.frames=[[2,{}]]
  assert.match(s.status.text,/On/)
  await s.command('suggest')
  s.vscode.workspace.getWorkspaceFolder=()=>({uri:{scheme:'file',toString:()=>'file:///other'}})
  await s.command('suggest')
  assert.equal(s.sent.length,2)
  s.vscode.workspace.isTrusted=false
  await s.command('suggest')
  s.vscode.workspace.isTrusted=true
  doc.uri.path='/private/.env'
  await s.command('suggest')
  doc.uri.path='/private/path.sh'
  s.vscode.workspace.getWorkspaceFolder=()=>undefined
  await s.command('suggest')
  assert.equal(s.sent.length,3)
  assert.equal(s.sent[2].relativeWorkspacePath,'/private/path.sh')
  await s.command('signOut')
  assert.equal(s.config['editor.enabled'],false)
  assert.match(s.status.text,/Off/)
})


test('debug snapshot explains terminal triggering and registration without disclosing settings',async()=>{
  const s=await session(['terminalCompletionProvider','inlineCompletionsAdditions'],undefined,{},{
    'editor.enabled':true,'terminal.enabled':true,enabled:true,
    quickSuggestions:{commands:'off',arguments:'on',unknown:'secret_value'},suggestOnTriggerCharacters:false
  },{remoteName:'ssh-remote'})
  shellEditor(s)
  await s.command('toggleLog')
  const log=s.output.join('\n')
  assert.match(log,/extension=\d+\.\d+\.\d+ vscode=1.151.0/)
  assert.match(log,/trusted=true remote=ssh-remote.*auth=ready/)
  assert.match(log,/editor enabled=true inlineSuggest=true.*copilotExclusion=true/)
  assert.match(log,/terminal enabled=true providerRegistered=true.*suggest=true/)
  assert.match(log,/quickSuggestions commands=off arguments=on unknown=-.*suggestOnTriggerCharacters=false/)
  assert.match(log,/proposed inlineEdits=true terminal=true/)
  assert.doesNotMatch(log,/secret|private|fake/)
  await s.request('secret_command\nnext')
  assert.match(s.output.at(-1),/result=terminal-input .*reason=multiline/)
  assert.doesNotMatch(s.output.at(-1),/frames=|http=|secret/)
  await s.request(' ')
  assert.match(s.output.at(-1),/reason=blank/)
  const provider=s.provider
  await s.command('toggleTerminal')
  await provider.provideTerminalCompletions(s.terminal,{}, {})
  assert.match(s.output.at(-1),/result=provider-disabled/)
})

test('debug traces separate input matching from native acceptance, continuations and cancellation',async()=>{
  const s=await streamingEditor()
  pushFrame(s.stream,ranged(2,2,'hello'))
  pushFrame(s.stream,ranged(3,2,'world'))
  pushFrame(s.stream,{},2)
  s.stream.push(null)
  await s.requestDone
  const [first]=s.inlineItems()
  s.inline.handleDidShowCompletionItem(first)
  s.insert('hello')
  assert.doesNotMatch(s.output.join(' '),/event=accepted/)
  s.inline.handleEndOfLifetime(first,{kind:0})
  const [second]=s.inlineItems()
  s.insert('\nworld')
  s.inline.handleEndOfLifetime(second,{kind:2})
  await tick()
  await s.command('dismiss')
  const log=s.output.join('\n')
  assert.match(log,/event=preview kind=ghost/)
  assert.match(log,/event=inline-triggered/)
  assert.match(log,/event=accepted edit=1\/2/)
  assert.match(log,/event=edit-matched edit=2\/2/)
  assert.match(log,/event=inline-ended .*reason=ignored/)
  assert.equal(s.output.filter(line=>line.includes('event=accepted')).length,1)
  assert.match(log,/#2 continuation start parent=1/)
  s.insert('x')
  s.move()
  s.move()
  assert.match(s.output.at(-1),/result=cancelled stage=debounce .*cause=selection-changed/)
})

test('diagnostics measure input through visibility and report only recognized network codes',async()=>{
  const s=await streamingEditor()
  await s.command('dismiss')
  await s.requestDone
  s.deferred=false
  s.insert('x')
  await wait(420)
  s.inline.handleDidShowCompletionItem(s.inlineItems()[0])
  const log=s.output.join('\n')
  assert.match(log,/auto result=inline .*debounceMs=\d+.*firstDataMs=\d+/)
  assert.ok(Number(/inputToShownMs=(\d+)/.exec(log)?.[1])>=225)
  await s.command('dismiss')
  s.connections.at(-1).emit('goaway')
  for(const code of ['ECONNRESET','secret_code']){
    s.connect=()=>{throw Object.assign(Error('secret_message'),{code})}
    await s.command('suggest')
    if(code==='ECONNRESET')assert.match(s.output.at(-1),/code=ECONNRESET/)
  }
  assert.doesNotMatch(s.output.join(' '),/secret|private|fake/)
})

test('verbose output separates empty responses, filtered edits, errors and inline handoff without data',async()=>{
  const s=await session([])
  shellEditor(s)
  await s.command('toggle')
  s.frames=[[2,{}]]
  await s.command('suggest')
  assert.equal(s.output,undefined)
  await s.command('toggleLog')
  await s.command('showLog')
  assert.equal(s.shown,true)
  const cases=[
    [[],/result=no-frames .*http=200 frames=0/],
    [[{arbitrary:'secret_field'}],/result=no-text .*other=1/],
    [[{cursorPredictionTarget:{relativePath:'secret_path'}}],/result=cursor-only .*targets=1/],
    [[{text:''}],/result=empty-text .*candidates=1 edits=0/],
    [[{rangeToReplace:{startLineNumber:1,endLineNumberInclusive:1}},{text:'# secret_source'}],/result=unchanged .*ranges=1 .*candidates=1 edits=0/],
    [[{text:123,details:'secret_failure'}],/result=failed stage=decode/],
    [[{text:'secret_prediction'}],/result=inline .*candidates=1 edits=1/]
  ]
  for(const [frames,pattern] of cases) {
    s.frames=[...frames.map(o=>[0,o]),[2,{}]]
    await s.command('suggest')
    assert.match(s.output.at(-1),pattern)
  }
  assert.doesNotMatch(s.output.join(' '),/fake|secret|private|path\.sh|arbitrary/)
  await s.command('toggleLog')
  const length=s.output.length
  await s.command('suggest')
  assert.equal(s.output.length,length)
  await s.command('toggleLog')
  s.beforeFrames=()=>{
    void s.command('toggleLog')
    void s.command('toggleLog')
  }
  await s.command('suggest')
  assert.match(s.output.at(-1),/^env proposed /)
})

test('terminal isolates the original command from prepend and append edits in either order',async()=>{
  const s=await session(['terminalCompletionProvider'],undefined,{}, {'terminal.enabled':true,'editor.debounceMs':0})
  await s.command('toggleLog')
  const before=ranged(1,0,'prefix')
  const after=ranged(2,1,'git status')
  const completion=ranged(1,1,'git log --oneline')
  const raw={text:'g --oneline',doneEdit:true}
  for(const edits of [[completion,after],[before,completion],[after,completion,before],[raw,after]]){
    s.frames=[...edits.map(f=>[0,f]),[2,{}]]
    assert.deepEqual(await s.request('git lo'),[{label:'log --oneline',replacementRange:[4,6],detail:'Cursor Tab'}])
    assert.match(s.output.at(-1),/result=terminal-suggestion/)
    assert.doesNotMatch(s.output.at(-1),/reason=|oneline|prefix|status/)
  }
  s.frames=[[0,ranged(1,0,'12345')],[0,ranged(1,1,'Xgit lo')],[2,{}]]
  assert.deepEqual(await s.request('git lo'),[])
  s.frames=[[0,ranged(1,1,'git status')],[0,completion],[2,{}]]
  assert.equal((await s.request('git lo'))[0].label,'log --oneline')
})

test('terminal offers only the first line of raw and ranged completions',async()=>{
  const s=await session(['terminalCompletionProvider'],undefined,{}, {'terminal.enabled':true,'editor.debounceMs':0})
  for(const frame of [{text:'g --oneline\r\nsecond'},ranged(1,1,'git log --oneline\nsecond')]){
    s.frames=[[0,frame],[2,{}]]
    assert.deepEqual(await s.request('git lo'),[{label:'log --oneline',replacementRange:[4,6],detail:'Cursor Tab'}])
  }
})

test('terminal logging omits sensitive input and identifies filtered output',async()=>{
  const s=await session(['terminalCompletionProvider'],undefined,{}, {verbose:true})
  await s.command('toggleLog')
  await s.command('toggleTerminal')
  await s.request('export API_KEY=test-value')
  assert.equal(s.sent[0]?.contents,'export API_KEY=test-value')
  s.frames=[[0,{text:'\nsecret_output'}],[2,{}]]
  await s.request('git lo')
  assert.match(s.output.at(-1),/terminal result=terminal-filtered .*reason=multiline/)
  for(const [frames,reason] of [
    [[{text:'a\x1b'}],'control-character'], [[{text:' '}],'blank'],
    [[ranged(1,1,'git status')],'replacement'], [[ranged(1,1,'git status'),ranged(2,1,'Y')],'replacement']
  ]){
    s.frames=[...frames.map(f=>[0,f]),[2,{}]]
    assert.deepEqual(await s.request('git lo'),[])
    assert.match(s.output.at(-1),new RegExp('result=terminal-filtered .*reason='+reason))
  }
  assert.doesNotMatch(s.output.join(' '),/API_KEY|test-value|secret|git lo|fake/)
})

test('invalid config values cannot opt in to editor, terminal or logging', async()=>{
  const s=await session(['terminalCompletionProvider'],undefined,{},{
    'editor.enabled':'false','terminal.enabled':{},verbose:'true'
  })
  shellEditor(s)
  await s.command('suggest')
  assert.equal(s.sent.length,0)
  assert.equal(s.provider,undefined)
  assert.equal(s.output,undefined)
})

test('sign out during consent prevents a late editor enable',async()=>{
  const s=await session([])
  let resolve
  s.vscode.window.showWarningMessage=()=>new Promise(done=>{resolve=done})
  const enable=s.command('toggle')
  await wait(0)
  await s.command('signOut')
  resolve('Enable')
  await enable
  assert.equal(s.config['editor.enabled'],false)
})

test('sign out pauses requests before the settings write completes',async()=>{
  const s=await session([],undefined,{}, {'editor.enabled':true})
  shellEditor(s)
  let finish
  const config=s.vscode.workspace.getConfiguration()
  s.vscode.workspace.getConfiguration=()=>({...config,update:()=>new Promise(resolve=>{finish=resolve})})
  const signingOut=s.command('signOut')
  await s.command('suggest')
  finish()
  await signingOut
  assert.equal(s.sent.length,0)
})

test('log commands toggle directly, viewing is read only and invalid edits have a safe reason',async()=>{
  const s=await session([],undefined,{}, {'editor.enabled':true})
  shellEditor(s)
  s.vscode.window.showInformationMessage=()=>assert.fail('unexpected prompt')
  const warnings=[]
  s.vscode.window.showWarningMessage=message=>warnings.push(message)
  await s.command('showLog')
  assert.equal(s.config.verbose,undefined)
  await s.command('toggleLog')
  assert.equal(s.config.verbose,undefined)
  const edit=(first,last,text)=>[0,{beginEdit:true,rangeToReplace:{startLineNumber:first,endLineNumberInclusive:last},text,doneEdit:true}]
  s.frames=[edit(2,2,'secret_primary'),edit(2,2,'private_secondary'),[2,{}]]
  await s.command('suggest')
  assert.match(s.output.join(' '),/plan lines=2 spans=2\.\.2\(14\),2\.\.2\(17\)/)
  assert.match(s.output.at(-1),/result=inline .*edits=1 .*candidate=2 issue=overlap fallback=caret/)
  s.frames=[edit(3,3,'private_first'),[2,{}]]
  await s.command('suggest')
  assert.match(s.output.at(-1),/result=failed stage=plan .*candidate=1 issue=out-of-bounds fallback=none/)
  s.frames=[[0,{text:{hidden:'private_error'}}],[2,{}]]
  await s.command('suggest')
  assert.match(s.output.at(-1),/result=failed stage=decode .*issue=text-type/)
  s.httpStatus=429
  await s.command('suggest')
  assert.match(warnings[0],/edits do not match/)
  assert.match(warnings[1],/Invalid response format/)
  assert.match(warnings[2],/HTTP 429/)
  assert.doesNotMatch(s.output.join(' '),/secret|private|test-only|fake|path\.sh/)
  await s.command('toggleLog')
  assert.equal(s.config.verbose,undefined)
  const n=s.output.length
  await s.command('showLog')
  await s.command('suggest')
  assert.equal(s.output.length,n)
})

test('logging belongs to one activation, even with a legacy setting, and show events follow their own request',async()=>{
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true,verbose:true})
  const doc=shellEditor(s)
  await s.command('suggest')
  assert.equal(s.output,undefined)
  await s.command('toggleLog')
  await s.command('suggest')
  const [item]=s.inline.provideInlineCompletionItems(doc,s.vscode.window.activeTextEditor.selection.active)
  assert.match(s.output.at(-1),/#1 manual event=inline-provided/)
  s.inline.handleDidShowCompletionItem(item)
  assert.match(s.output.at(-1),/#1 manual event=inline-shown/)
  const reload=await session([],undefined,{},s.config)
  shellEditor(reload)
  await reload.command('suggest')
  assert.equal(reload.output,undefined)
  assert.equal(reload.inline.handleDidShowCompletionItem,undefined)
  await s.command('toggleLog')
  await s.command('toggleLog')
  s.inline.handleDidShowCompletionItem(item)
  assert.match(s.output.at(-1),/^env proposed /)
})

function pushFrame(stream,obj,flag=0) {
  const data=Buffer.from(JSON.stringify(obj)),head=Buffer.alloc(5)
  head[0]=flag
  head.writeUInt32BE(data.length,1)
  stream.push(Buffer.concat([head,data]))
}

const ranged=(start,end,text)=>({rangeToReplace:{startLineNumber:start,endLineNumberInclusive:end},text,doneEdit:true})
const tick=()=>new Promise(resolve=>setImmediate(resolve))

async function streamingEditor(languageId='shellscript') {
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true})
  const doc=shellEditor(s),editor=s.vscode.window.activeTextEditor
  let source=doc.getText(),offset=source.length
  doc.getText=()=>source
  doc.offsetAt=()=>offset
  s.inlineItems=()=>s.inline.provideInlineCompletionItems(doc,editor.selection.active)
  s.insert=text=>{
    const start=offset
    source+=text
    doc.version++
    offset+=text.length
    s.change({document:doc,contentChanges:[{range:{start:{line:1}},rangeOffset:start,rangeLength:0,text}]})
    s.select({textEditor:editor})
  }
  s.move=()=>{offset--;s.select({textEditor:editor})}
  s.deferred=true
  await s.command('toggleLog')
  doc.languageId=languageId
  s.requestDone=s.command('suggest')
  await tick()
  return s
}

test('manual edits in a disabled language can be accepted without auto continuation or stale Escape',async()=>{
  const s=await streamingEditor('markdown')
  let armed=true
  s.vscode.commands.executeCommand=(cmd,key,value)=>{if(key==='cursorTab.active')armed=value}
  pushFrame(s.stream,ranged(2,2,'hello'))
  pushFrame(s.stream,{},2)
  s.stream.push(null)
  await s.requestDone
  assert.equal(s.inlineItems()[0].insertText,'hello')
  s.insert('hello')
  await wait(10)
  assert.equal(s.sent.length,1)
  assert.equal(armed,false)
  assert.match(s.output.join(' '),/continuation result=language/)
})

test('complete edits stream before end, accepting early preserves the next prediction exactly once',async()=>{
  const s=await streamingEditor()
  const {stream,signal}=s
  pushFrame(stream,{beginEdit:true,rangeToReplace:{startLineNumber:2,endLineNumberInclusive:2},text:'le'})
  await tick()
  assert.equal(s.inlineItems().length,0)
  pushFrame(stream,{text:'t',doneEdit:true})
  await tick()
  const [first]=s.inlineItems()
  assert.equal(first.insertText,'let')
  assert.equal(first.isInlineEdit,undefined)
  s.inline.handleDidShowCompletionItem(first)
  s.insert('let')
  await wait(5)
  assert.equal(signal.aborted,false)
  assert.equal(s.inlineItems().length,0)
  pushFrame(stream,ranged(3,2,'next'))
  await tick()
  assert.equal(s.inlineItems()[0].insertText,'\nnext')
  assert.equal(s.sent.length,1)
  assert.equal(s.output.some(x=>x.includes('result=')),false)
  pushFrame(stream,{},2)
  stream.push(null)
  await s.requestDone
  assert.match(s.output.at(-1),/result=inline .*edits=2 .*connection=new firstEditMs=\d+ firstPresentMs=\d+ firstShownMs=\d+/)
  assert.equal(s.output.filter(x=>x.includes('next-queued')).length,1)
  assert.equal(s.inlineItems()[0].insertText,'\nnext')
  await s.command('dismiss')
})

test('moved caret, typing and dismissal block late streamed previews',async()=>{
  for(const action of ['move','type','dismiss']){
    const s=await streamingEditor()
    pushFrame(s.stream,ranged(2,2,'first'))
    await tick()
    assert.equal(s.inlineItems().length,1)
    if(action==='move')s.move()
    if(action==='type')s.insert('other')
    if(action==='dismiss')await s.command('dismiss')
    assert.ok(s.signal.aborted)
    await s.requestDone
    assert.equal(s.inlineItems().length,0)
    assert.match(s.output.at(-1),/result=cancelled/)
    await s.command('dismiss')
  }
})

test('a truncated stream retracts pending previews, deletion waits for complete response',async()=>{
  const s=await streamingEditor()
  pushFrame(s.stream,ranged(2,2,'first'))
  await tick()
  assert.equal(s.inlineItems().length,1)
  s.stream.push(null)
  await s.requestDone
  assert.equal(s.inlineItems().length,0)
  assert.match(s.output.at(-2),/result=failed stage=decode .*issue=missing-end/)
  assert.match(s.output.at(-1),/event=dismissed .*reason=failed/)
  const t=await streamingEditor()
  pushFrame(t.stream,ranged(1,1,''))
  await tick()
  assert.equal(t.inlineItems().length,0)
  assert.equal(t.output.some(line=>line.includes('result=')),false)
  await t.command('dismiss')
  await t.requestDone
})

test('session reuse survives stream abort, retires on GOAWAY and closes at sign out',async()=>{
  const s=await streamingEditor()
  const [first]=s.connections
  await s.command('dismiss')
  await s.requestDone
  assert.equal(first.destroyed,false)
  s.deferred=false
  await s.command('suggest')
  assert.match(s.output.at(-1),/connection=reused/)
  assert.equal(s.connections.length,1)
  first.emit('goaway')
  await s.command('suggest')
  assert.equal(first.destroyed,true)
  assert.equal(s.connections.length,2)
  assert.match(s.output.at(-1),/connection=new/)
  s.connections[1].emit('error',Error('test-only'))
  await s.command('suggest')
  assert.equal(s.connections.length,3)
  await s.command('signOut')
  assert.equal(s.connections[2].destroyed,true)
})

test('real loopback HTTP/2 multiplexes editor and terminal, cancelling only the editor stream',async t=>{
  const http=require('node:http2')
  const server=http.createServer()
  const clients=new Set()
  let connections=0, streams=0, resumeTerminal
  const gate=new Promise(resolve=>{resumeTerminal=resolve})
  server.on('session',()=>connections++)
  server.on('stream',stream=>{
    streams++
    stream.on('error',()=>{})
    const chunks=[]
    stream.on('data',part=>chunks.push(part))
    stream.on('end',async()=>{
      const request=JSON.parse(Buffer.concat(chunks).subarray(5))
      stream.respond({':status':200})
      const send=(obj,flag)=>pushFrame({push:data=>stream.write(data)},obj,flag)
      if(request.currentFile.contents.includes('secret_source')){
        send(ranged(2,2,'first'))
        return
      }
      await gate
      send({text:'g --all'})
      send({},2)
      stream.end()
    })
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  t.after(()=>{for(const c of clients)c.destroy(); server.close()})
  const s=await session(['terminalCompletionProvider'],undefined,{}, {'editor.enabled':true,'terminal.enabled':true})
  shellEditor(s)
  s.connect=()=>{
    const client=http.connect('http://127.0.0.1:'+server.address().port)
    clients.add(client)
    return client
  }
  await s.command('toggleLog')
  const editor=s.command('suggest')
  const terminal=s.request('git lo')
  for(let i=0;i<200 && streams<2;i++)await wait(10)
  assert.equal(streams,2)
  await s.command('dismiss')
  await editor
  resumeTerminal()
  assert.equal((await terminal).length,1)
  assert.equal((await s.request('git lo')).length,1)
  assert.equal(connections,1)
  assert.equal(streams,3)
  assert.match(s.output.join('\n'),/result=cancelled .*connectMs=\d+ firstDataMs=\d+ cause=dismissed/)
  assert.match(s.output.at(-1),/connection=reused .*debounceMs=\d+ connectMs=- firstDataMs=\d+/)
  await s.command('signOut')
})

test('a known conflict retracts a pending replacement before the stream ends',async()=>{
  const s=await streamingEditor()
  const editor=s.vscode.window.activeTextEditor
  editor.document.positionAt=offset=>({line:0,character:offset})
  const events=[]
  s.vscode.commands.executeCommand=async name=>events.push(name)
  pushFrame(s.stream,ranged(1,1,'REPLACE'))
  await tick()
  assert.equal(s.inlineItems()[0].isInlineEdit,true)
  pushFrame(s.stream,ranged(1,1,'CONFLICT'))
  await tick()
  assert.equal(s.inlineItems().length,0)
  assert.ok(events.includes('editor.action.inlineSuggest.hide'))
  assert.equal(s.signal.aborted,false)
  pushFrame(s.stream,{},2)
  s.stream.push(null)
  await s.requestDone
  assert.match(s.output.at(-1),/issue=overlap fallback=none/)
})

test('a partial acceptance preserves the queue and only the last edit triggers a continuation',async()=>{
  const s=await streamingEditor()
  pushFrame(s.stream,ranged(2,2,'--release --verbose'))
  await tick()
  s.insert('-')
  s.insert('-release')
  s.insert(' ')
  assert.equal(s.inlineItems()[0].insertText,'--verbose')
  pushFrame(s.stream,ranged(3,2,'next'))
  pushFrame(s.stream,{},2)
  s.stream.push(null)
  await s.requestDone
  s.insert('--verbose')
  await wait(5)
  assert.equal(s.inlineItems()[0].insertText,'\nnext')
  assert.equal(s.sent.length,1)
  s.deferred=false
  s.frames=[[2,{}]]
  s.insert('\nnext')
  await tick()
  assert.equal(s.sent.length,2)
  assert.ok(s.sent[1].contents.endsWith('--release --verbose\nnext'))
  await wait(380)
  assert.equal(s.sent.length,2)
  assert.equal(s.inlineItems().length,0)
})

test('early acceptance waits for stream success, then continues once for each full acceptance',async()=>{
  const s=await streamingEditor()
  pushFrame(s.stream,ranged(2,2,'hello'))
  await tick()
  s.insert('hello')
  await wait(380)
  assert.equal(s.sent.length,1)
  s.deferred=false
  s.frames=[[0,{text:'world'}],[2,{}]]
  pushFrame(s.stream,{},2)
  s.stream.push(null)
  await s.requestDone
  await tick()
  assert.equal(s.sent.length,2)
  assert.ok(s.sent[1].contents.endsWith('hello'))
  assert.equal(s.inlineItems()[0].insertText,'world')
  s.insert('wo')
  await tick()
  assert.equal(s.sent.length,2)
  s.frames=[[2,{}]]
  s.insert('rld')
  await tick()
  assert.equal(s.sent.length,3)
  assert.ok(s.sent[2].contents.endsWith('helloworld'))
  assert.equal(s.output.filter(x=>x.includes('continuation start')).length,2)
})

test('no continuation after a truncated response even if the preview was accepted',async()=>{
  const s=await streamingEditor()
  pushFrame(s.stream,ranged(2,2,'hello'))
  await tick()
  s.insert('hello')
  s.stream.push(null)
  await s.requestDone
  await tick()
  assert.equal(s.sent.length,1)
  assert.match(s.output.at(-1),/issue=missing-end/)
})

test('dismiss stops predictions, undo replaces a continuation, typing caches it',async()=>{
  const states=await Promise.all(['dismiss','undo','type'].map(async action=>{
    const s=await streamingEditor()
    pushFrame(s.stream,ranged(2,2,'hello'))
    pushFrame(s.stream,{},2)
    s.stream.push(null)
    await s.requestDone
    s.insert('hello')
    await tick()
    assert.equal(s.sent.length,2)
    const signal=s.signal
    if(action==='dismiss')await s.command('dismiss')
    if(action==='undo')s.change({document:s.vscode.window.activeTextEditor.document,reason:1,
      contentChanges:[{range:{start:{line:1}},rangeOffset:s.sent[0].contents.length,rangeLength:5,text:''}]})
    if(action==='type')s.insert('!')
    assert.equal(signal.aborted,action!=='type')
    assert.equal(s.sent.length,2)
    return s
  }))
  await wait(400)
  assert.deepEqual(states.map(s=>s.sent.length),[2,3,3])
  assert.ok(states[2].sent[2].contents.endsWith('hello!'))
  await states[1].command('dismiss')
  await states[2].command('dismiss')
})

test('new requests hide stale native inline items before triggering a replacement',async()=>{
  const s=await session([],undefined,{}, {'editor.enabled':true})
  shellEditor(s)
  const events=[]
  s.vscode.commands.executeCommand=async (command,...args)=>{
    if(command.startsWith('editor.'))events.push(command)
  }
  s.frames=[[0,{text:'old'}],[2,{}]]
  await s.command('suggest')
  s.frames=[[0,{text:'new'}],[2,{}]]
  await s.command('suggest')
  s.frames=[[2,{}]]
  await s.command('suggest')
  assert.deepEqual(events,['trigger','hide','trigger','hide'].map(x=>'editor.action.inlineSuggest.'+x))
})

test('moving away or dismissing before the debounce deadline suppresses automatic work',async()=>{
  const s=await streamingEditor()
  await s.command('dismiss')
  await s.requestDone
  s.insert('x')
  await s.command('toggleLog')
  await s.command('toggleLog')
  const last=s.output.length
  s.move()
  await wait(370)
  assert.equal(s.sent.length,1)
  assert.equal(s.output.length,last)
  s.insert('y')
  await s.command('dismiss')
  await wait(370)
  assert.equal(s.sent.length,1)
})

test('Tab is the only next edit shortcut and yields to native editor contexts',()=>{
  const keys=require('../package.json').contributes.keybindings
  const tab=keys.find(k=>k.key==='tab')
  assert.match(tab.when,/cursorTab.pending/)
  assert.doesNotMatch(tab.when,/canTab/)
  assert.match(tab.when,/!cursorTab.nativeEdit \|\| inlineEditIsVisible/)
  assert.deepEqual(keys.filter(k=>k.key==='tab'||k.command==='cursorTab.accept'),[tab])
  assert.match(tab.when,/!inlineSuggestionVisible/)
  for(const k of keys){
    assert.match(k.when,/!suggestWidgetVisible/)
    assert.match(k.when,/!inSnippetMode/)
  }
})

test('delayed selection events preserve the prefix and next edit without reviving dismissed work',async()=>{
  const s=await streamingEditor()
  const editor=s.vscode.window.activeTextEditor
  const doc=editor.document
  let text=doc.getText(),offset=text.length
  doc.getText=()=>text
  doc.offsetAt=()=>offset
  pushFrame(s.stream,ranged(2,2,'hello'))
  pushFrame(s.stream,ranged(3,2,'world'))
  await tick()
  for(const part of ['he','llo']){
    const change={range:{start:{line:1}},rangeOffset:offset,rangeLength:0,text:part}
    text+=part
    doc.version++
    s.change({document:doc,contentChanges:[change]})
    await wait(320)
    assert.equal(s.signal.aborted,false)
    offset+=part.length
    s.select({textEditor:editor})
    await tick()
    assert.equal(s.inlineItems()[0].insertText,part==='he'?'llo':'\nworld')
  }
  s.command('dismiss')
  await s.requestDone
  assert.equal(s.inlineItems().length,0)
})

test('native Tab may replace a typed prefix with the whole suggestion, only an exact match keeps NES', async()=>{
  for(const initial of ['--rele','--test']){
    const s=await streamingEditor()
    const editor=s.vscode.window.activeTextEditor,doc=editor.document
    const start=doc.getText().length
    const whole='--release --verbose'
    pushFrame(s.stream,ranged(2,2,whole))
    pushFrame(s.stream,ranged(3,2,'next'))
    await tick()
    s.insert('--rele')
    const text=initial+whole.slice(6)
    doc.version++
    doc.offsetAt=()=>start+text.length
    s.change({document:doc,contentChanges:[{range:{start:{line:1}},rangeOffset:start,rangeLength:6,text}]})
    s.select({textEditor:editor})
    await wait(8)
    if(initial==='--rele') assert.equal(s.inlineItems()[0].insertText,'\nnext')
    else assert.equal(s.inlineItems().length,0)
    await s.command('dismiss')
    await s.requestDone
  }
})

test('native edit uses the target range, stays visible on jump, and never opens a hover',async()=>{
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true,excludeCopilot:false})
  const doc=shellEditor(s),editor=s.vscode.window.activeTextEditor
  const position=offset=>({line:0,character:offset,isEqual(other){return other.line===0&&other.character===offset}})
  doc.positionAt=position
  doc.offsetAt=pos=>pos.line===0?pos.character:16
  const events=[]
  s.vscode.commands.executeCommand=async name=>events.push(name)
  editor.setDecorations=()=>assert.fail('native edit must not use decorations')
  const provide=()=>s.inline.provideInlineCompletionItems(doc,editor.selection.active)
  s.frames=[[0,ranged(1,1,'echo 42\necho 43')],[2,{}]]
  await s.command('suggest')
  const [item]=provide()
  assert.equal(item.isInlineEdit,true)
  assert.equal(item.range.start.character,0)
  assert.equal(item.range.end.character,15)
  assert.equal(item.insertText,'echo 42\necho 43')
  editor.selection.active=position(0)
  s.select({textEditor:editor})
  assert.equal(provide()[0].isInlineEdit,true)
  assert.ok(!events.includes('editor.action.showHover'))
  doc.version++
  assert.deepEqual(provide(),[])
  await s.command('dismiss')
  assert.ok(events.includes('editor.action.inlineSuggest.hide'))
})

test('ungranted or disabled inline edits keep the fallback and highlight both snippets as shell',async()=>{
  for(const grants of [[],['inlineCompletionsAdditions']]){
    const s=await session(grants,undefined,{}, {'editor.enabled':true,'inlineSuggest.enabled':!grants.length})
    const doc=shellEditor(s),editor=s.vscode.window.activeTextEditor
    await s.command('toggleLog')
    const blocks=[],commands=[]
    s.vscode.MarkdownString=class {
      appendText(){}
      appendCodeblock(text,lang){blocks.push([text,lang])}
    }
    doc.positionAt=offset=>({line:0,character:offset})
    doc.offsetAt=pos=>pos.line===0?pos.character:16
    s.vscode.commands.executeCommand=async name=>commands.push(name)
    s.frames=[[0,ranged(1,1,'echo 42\necho 43')],[2,{}]]
    await s.command('suggest')
    assert.deepEqual(blocks,[['# secret_source','shellscript'],['echo 42\necho 43','shellscript']])
    assert.deepEqual(s.inline.provideInlineCompletionItems(doc,editor.selection.active),[])
    editor.selection.active={line:0,character:0,isEqual:other=>other.line===0&&other.character===0}
    s.select({textEditor:editor})
    assert.ok(commands.includes('editor.action.showHover'))
    await s.command('dismiss')
    assert.ok(commands.includes('editor.action.hideHover'))
    assert.match(s.output.join('\n'),/event=preview kind=decoration .*visibility=unavailable/)
    assert.match(s.output.at(-1),/event=dismissed .*reason=dismiss-command/)
  }
})

test('another provider showing an edit cannot arm our pending Tab or accept command',async()=>{
  const s=await session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true,excludeCopilot:false})
  const doc=shellEditor(s),editor=s.vscode.window.activeTextEditor
  const pos=editor.selection.active
  doc.positionAt=()=>pos
  const keys={}
  let applied=0
  await s.command('toggleLog')
  editor.edit=async()=>{applied++;return true}
  s.vscode.commands.executeCommand=async (name,key,value)=>{if(name==='setContext')keys[key]=value}
  const provide=()=>s.inline.provideInlineCompletionItems(doc,pos)[0]
  s.frames=[[0,ranged(1,1,'REPLACE')],[2,{}]]
  await s.command('suggest')
  const stale=provide()
  await s.command('suggest')
  const current=provide()
  for(const item of [stale, new s.vscode.InlineCompletionItem('OTHER')]){
    s.inline.handleDidShowCompletionItem(item)
    assert.equal(keys['cursorTab.pending'],false)
    await s.command('accept')
    assert.equal(applied,0)
  }
  s.inline.handleDidShowCompletionItem(current)
  assert.equal(keys['cursorTab.pending'],true)
  const replacement=provide()
  s.inline.handleDidShowCompletionItem(replacement)
  s.inline.handleEndOfLifetime(current)
  assert.equal(keys['cursorTab.pending'],true)
  s.inline.handleEndOfLifetime(replacement)
  s.inline.handleDidShowCompletionItem(replacement)
  assert.equal(keys['cursorTab.pending'],false)
  await s.command('accept')
  assert.equal(applied,0)
  const final=provide()
  s.inline.handleDidShowCompletionItem(final)
  await s.command('accept')
  s.inline.handleEndOfLifetime(final,{kind:0})
  assert.equal(applied,1)
  assert.equal(s.output.filter(x=>x.includes('event=accepted edit=1/1')).length,1)
  await s.command('dismiss')
})

async function protectedInstall(t, {stage='write',code='EACCES',platform='win32',exit=0,change,zh=false}={}) {
  const fs=require('node:fs/promises')
  const {join}=require('node:path')
  const root=await fs.mkdtemp(join(__dirname,"../build/o'测试 $-"))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const app=join(root,'resources','app')
  await fs.mkdir(app,{recursive:true})
  const file=join(app,'product.json')
  const original=JSON.stringify({nameShort:'Code',applicationName:'code',extensionEnabledApiProposals:{other:['keep']}})
  await fs.writeFile(file,original)
  const deny=()=>{throw Object.assign(new Error(code+' denied'),{code})}
  const notices=[],warnings=[],calls=[]
  const host={
    storage:root,
    process:{platform,env:{SystemRoot:process.env.SystemRoot||'C:\\Windows'}},
    'node:fs/promises':{...fs,
      async open(path,...args){
        if(stage==='write'&&path.startsWith(file+'.'))deny()
        if(stage==='backup'&&path.endsWith('.product.json'))deny()
        const fileHandle=await fs.open(path,...args)
        if(stage==='partial'&&path.endsWith('.product.json')){
          return {
            async writeFile(){await fileHandle.writeFile('partial');deny()},
            close:()=>fileHandle.close()
          }
        }
        return fileHandle
      },
      async rename(from,to){
        if(stage==='rename'&&to===file)deny()
        return fs.rename(from,to)
      }
    },
    'node:child_process':{execFile(exe,args,options,done){
      calls.push({exe,args,options})
      if(change)change(file,root)
      if(exit==='helper'){
        // Exercise the launcher with normal user permissions only.
        const launcher=args.at(-1).replace("$info.Verb = 'runas'","$info.Verb = 'open'")
        assert.doesNotMatch(launcher,/runas/i)
        return require('node:child_process').execFile(exe,[...args.slice(0,-1),launcher],options,done)
      }
      done(exit?Object.assign(new Error('private command'),{code:exit}):null,'','')
    }}
  }
  const s=await session([],app,zh?require('../l10n/bundle.l10n.zh-cn.json'):{},{},host)
  s.vscode.window.showWarningMessage=async (title,options,enable)=>{
    if(enable)return enable
    warnings.push(title)
  }
  s.vscode.window.showInformationMessage=async (title,options)=>{notices.push({title,options})}
  await s.command('enableProposedApi')
  const after=await fs.readFile(file,'utf8')
  assert.deepEqual(await fs.readdir(app),['product.json'])
  assert.ok(!(await fs.readdir(root)).some(name=>name.endsWith('.tmp')))
  if(stage==='partial')assert.deepEqual(await fs.readdir(root),['resources'])
  return {after,original,notices,warnings,calls}
}

test('Windows permission fallback separates cancellation, failed writes and unverified success',{skip:process.platform!=='win32'},async t=>{
  const cancel=await protectedInstall(t,{exit:1223,zh:true})
  assert.equal(cancel.calls.length,1)
  assert.match(cancel.notices[0].title,/取消/)
  assert.equal(cancel.notices[0].options,undefined)
  assert.deepEqual(cancel.warnings,[])
  assert.equal(cancel.after,cancel.original)
  const failed=await protectedInstall(t,{stage:'rename',code:'EPERM',exit:5})
  assert.equal(failed.calls.length,1)
  assert.match(failed.warnings[0],/5/)
  assert.doesNotMatch(failed.warnings[0],/private command/)
  assert.equal(failed.notices.length,0)
  const unchanged=await protectedInstall(t)
  assert.equal(unchanged.calls.length,1)
  assert.match(unchanged.warnings[0],/verification/i)
  assert.equal(unchanged.notices.length,0)
})

test('backup failures, other errors and other platforms never launch elevation',async t=>{
  for(const opts of [{stage:'backup'},{stage:'partial',code:'ENOSPC'},{code:'ENOSPC'},{platform:'linux'}]){
    const result=await protectedInstall(t,opts)
    assert.equal(result.calls.length,0)
    assert.equal(result.after,result.original)
    assert.match(result.warnings[0],new RegExp(opts.code||'EACCES'))
  }
})

test('Windows helper verifies original and staged bytes and only then allows restart',
  {skip:process.platform!=='win32'},async t=>{
    const success=await protectedInstall(t,{exit:'helper'})
    assert.deepEqual(success.warnings,[])
    assert.equal(success.calls.length,1)
    assert.match(success.calls[0].args.at(-1),/runas/i)
    assert.match(success.notices[0].options.detail,/Backup/)
    assert.deepEqual(JSON.parse(success.after).extensionEnabledApiProposals,
      {other:['keep'],'issacy.cursor-tab':['inlineCompletionsAdditions','terminalCompletionProvider']})
    const race=await protectedInstall(t,{exit:'helper',change:file=>require('node:fs').writeFileSync(file,'{}')})
    assert.equal(race.after,'{}')
    assert.equal(race.notices.length,0)
    assert.match(race.warnings[0],/changed during/)
    const tamper=await protectedInstall(t,{exit:'helper',change:(_,root)=>{
      const fs=require('node:fs')
      const stage=fs.readdirSync(root).find(name=>name.endsWith('.tmp'))
      fs.writeFileSync(require('node:path').join(root,stage),'{}')
    }})
    assert.equal(tamper.after,tamper.original)
    assert.equal(tamper.notices.length,0)
    assert.match(tamper.warnings[0],/temporary update failed verification/)
  })

test('followup same-file cursor predictions navigate without opening a second editor',async()=>{
  const s=await crossSession({sourceText:'call\na\nb\n  destination'})
  await s.ask(target('main.ts',4))
  assert.ok(s.keys['cursorTab.pending'])
  s.frames=[[2,{}]]
  await s.command('accept')
  assert.equal(s.shows.length,0)
  assert.deepEqual(s.sent.at(-1).cursorPosition,{line:3,column:2})
  assert.equal(s.payloads.at(-1).cppIntentInfo.source,'cursor_prediction')
})

test('followup qualified context resolves short target to the file that supplied it',async()=>{
  const s=await crossSession({policy:{enableRvfTracking:true}})
  const w=s.vscode.workspace
  const rootB={name:'B',uri:{...w.workspaceFolders[0].uri,path:'/other',toString:()=>'/other'}}
  w.workspaceFolders.push(rootB)
  w.getWorkspaceFolder=u=>w.workspaceFolders[u.path.startsWith('/other/')?1:0]
  w.asRelativePath=(u,include)=>{const root=w.getWorkspaceFolder(u);return (include?root.name+'/':'')+u.path.slice(root.uri.path.length+1)}
  const b=contextEditor(s,'other/lib/callee.ts','visible-B\n  target')
  b.document.uri={...rootB.uri,path:'/other/lib/callee.ts',toString:()=>'/other/lib/callee.ts'}
  w.textDocuments.push(s.dest.document,b.document)
  s.focus(s.source,b)
  await s.ask(target())
  assert.equal(s.sent.at(-1).relativeWorkspacePath,'repo/main.ts')
  assert.equal(s.payloads.at(-1).additionalFiles[0].relativeWorkspacePath,'B/lib/callee.ts')
  assert.match(s.status.text,/B\/lib\/callee.ts:2/)
  await s.command('dismiss')
  s.focus(s.source,b,s.dest)
  await s.ask(target())
  assert.equal(s.keys['cursorTab.pending'],false)
  await s.ask(target('repo/lib/callee.ts'))
  assert.match(s.status.text,/repo\/lib\/callee.ts:2/)
  await s.command('dismiss')
})

test('followup radius controls only the body at threshold, file limit floors at threshold',async()=>{
  const s=await crossSession({split:true,policy:{enableRvfTracking:true}})
  const c=s.vscode.workspace.getConfiguration()
  await c.update('editor.largeFileThresholdChars',4)
  await c.update('editor.largeFileContextRadius',0)
  await c.update('editor.maxFileChars',1)
  await s.ask()
  assert.equal(s.sent.at(-1).contents,'call')
  await c.update('editor.maxFileChars',100)
  s.source.replace(4,0,'s\nmore')
  s.source.selection.active=s.source.document.positionAt(4)
  await s.ask()
  assert.equal(s.sent.at(-1).contents,'calls\n')
  assert.ok(s.payloads.at(-1).fileDiffHistories.length)
  assert.ok(s.payloads.at(-1).additionalFiles.length)
  await c.update('editor.largeFileThresholdChars',11)
  await s.ask()
  assert.equal(s.sent.at(-1).contents,'calls\nmore')
})

test('followup late error after empty continuation retries exactly once',async()=>{
  const s=await crossSession()
  const doc=s.source.document
  const errors=Array.from({length:12},(_,i)=>({message:'old'+i,severity:0,range:doc.lineAt(0).range}))
  s.vscode.languages.getDiagnostics=()=>errors
  await s.ask([0,{text:'s'}])
  s.frames=[[2,{}]]
  s.source.replace(4,0,'s')
  s.select({textEditor:s.source})
  await tick()
  assert.equal(s.sent.length,2)
  errors.push({message:'missing',severity:0,range:doc.lineAt(0).range})
  s.diagnostics({uris:[doc.uri]})
  await tick()
  s.diagnostics({uris:[doc.uri]})
  await tick()
  assert.equal(s.sent.length,3)
  assert.equal(s.payloads.at(-1).cppIntentInfo.source,'lint_errors')
  assert.equal(s.payloads.at(-1).linterErrors.errors[0].message,'missing')
})

test('followup slow navigation warns once for missing editor and open, cancel clears timer',async t=>{
  const s=await crossSession()
  t.mock.timers.enable({apis:['setTimeout']})
  const warnings=[]
  s.vscode.window.showWarningMessage=async m=>warnings.push(m)
  let finish
  s.vscode.workspace.openTextDocument=()=>new Promise(resolve=>{finish=resolve})
  await s.ask(target())
  t.mock.timers.tick(2999)
  assert.equal(warnings.length,0)
  t.mock.timers.tick(4000)
  assert.equal(warnings.length,1)
  finish(s.dest.document)
  await tick()
  s.vscode.window.showTextDocument=()=>{
    s.vscode.window.activeTextEditor=undefined
    s.activateEditor(undefined)
    return new Promise(resolve=>{finish=resolve})
  }
  const jump=s.command('accept')
  t.mock.timers.tick(3000)
  assert.match(warnings[1],/no active/i)
  await s.command('dismiss')
  finish(s.dest)
  await jump
  t.mock.timers.tick(3000)
  assert.equal(warnings.length,2)
})

test('followup line rebasing after acceptance keeps the intended same-file target',async()=>{
  const s=await crossSession({sourceText:'call\na\nb\n  destination'})
  await s.ask([0,{text:'\nnew'}],target('main.ts',4,true))
  s.frames=[[0,{text:'cached'}],[2,{}]]
  s.source.replace(4,0,'\nnew')
  s.source.selection.active=s.source.document.positionAt(8)
  s.select({textEditor:s.source})
  await tick()
  assert.match(s.status.text,/main.ts:5/)
  await s.command('accept')
  assert.equal(s.shows.length,0)
  assert.equal(s.sent.length,2)
  assert.deepEqual(s.sent.at(-1).cursorPosition,{line:4,column:2})
  assert.equal(s.inline.provideInlineCompletionItems(s.source.document,s.source.selection.active)[0].insertText,'cached')
})

test('followup ignores late diagnostics after an explicit cancel, move, or timeout',async t=>{
  t.mock.timers.enable({apis:['Date']})
  for (const reason of ['dismiss','move','timeout','warning']) {
    const s=await crossSession()
    await s.ask([0,{text:'s'}])
    s.frames=[[2,{}]]
    s.source.replace(4,0,'s')
    s.select({textEditor:s.source})
    await tick()
    if(reason==='dismiss')await s.command('dismiss')
    if(reason==='move'){
      s.source.selection.active=s.source.document.positionAt(2)
      s.select({textEditor:s.source})
    }
    if(reason==='timeout')t.mock.timers.tick(2001)
    const doc=s.source.document
    s.vscode.languages.getDiagnostics=()=>[{message:'missing',severity:reason==='warning'?1:0,range:doc.lineAt(0).range}]
    s.diagnostics({uris:[doc.uri]})
    await tick()
    assert.equal(s.sent.length,2,reason)
  }
})

test('followup same-file NES line shift depends on the edit, independent of the initial caret',async()=>{
  const sourceText='call\n1\n2\n  dest\n4\n5\n6\ntail'
  for (const above of [true,false]){
    const s=await crossSession({sourceText})
    const offset=above?4:sourceText.length
    const row=above?1:8
    const prefix=above?'call':'tail'
    s.source.selection.active=s.source.document.positionAt(above?sourceText.length:4)
    await s.ask([0,ranged(row,row,prefix+'\nadded')],target('main.ts',4))
    s.frames=[[2,{}]]
    s.source.replace(offset,0,'\nadded')
    s.source.selection.active=s.source.document.positionAt(offset+6)
    s.select({textEditor:s.source})
    await tick()
    await s.command('accept')
    assert.deepEqual(s.sent.at(-1).cursorPosition,{line:above?4:3,column:2})
  }
})

test('followup slow stream does not extend the diagnostic watch after acceptance',async t=>{
  t.mock.timers.enable({apis:['Date'],now:5000})
  const s=await crossSession()
  s.deferred=true
  const request=s.command('suggest')
  await tick()
  pushFrame(s.stream,ranged(1,1,'calls'))
  await tick()
  s.source.replace(4,0,'s')
  s.select({textEditor:s.source})
  t.mock.timers.tick(1700)
  s.frames=[[2,{}]]
  s.deferred=false
  pushFrame(s.stream,{},2)
  s.stream.push(null)
  await request
  await tick()
  t.mock.timers.tick(350)
  const doc=s.source.document
  s.vscode.languages.getDiagnostics=()=>[{message:'late',severity:0,range:doc.lineAt(0).range}]
  s.diagnostics({uris:[doc.uri]})
  await tick()
  assert.equal(s.sent.length,2)
})

async function cacheSession(){
  const s=await crossSession()
  s.deferred=true
  s.start=async()=>{
    const done=s.command('suggest')
    await tick()
    return {stream:s.stream,signal:s.signal,done}
  }
  s.items=()=>s.inline.provideInlineCompletionItems(s.source.document,s.source.selection.active)
  s.type=(text,back=0,delay=false)=>{
    const e=s.source, offset=e.document.offsetAt(e.selection.active)
    const previous=e.selection.active
    e.replace(offset,0,text)
    e.selection.active=delay?previous:e.document.positionAt(offset+text.length-back)
    if (!delay)s.select({textEditor:e})
  }
  return s
}
function finishStream(stream,...messages){
  for (const msg of messages)pushFrame(stream,msg)
  pushFrame(stream,{},2)
  stream.push(null)
}

test('suggestion cache matches late text before debounce and keeps next edit offsets',async t=>{
  const s=await cacheSession()
  t.mock.timers.enable({apis:['setTimeout']})
  const old=await s.start()
  s.type('b')
  s.type('a')
  finishStream(old.stream,ranged(1,1,'callback'),ranged(2,1,'second'))
  await old.done
  assert.equal(s.items()[0]?.insertText,'ck')
  t.mock.timers.tick(300)
  await tick()
  assert.equal(s.sent.length,1)
  assert.match(s.output.join(' '),/event=cache-hit/)
  assert.doesNotMatch(s.output.join(' '),/callback|second|main\.ts/)
  s.type('ck')
  await tick()
  assert.equal(s.items()[0]?.insertText,'\nsecond')
  await s.command('dismiss')
})

test('suggestion cache waits for the real caret and accounts for an automatic pair',async()=>{
  const s=await cacheSession()
  const old=await s.start()
  s.type('()',0,true)
  finishStream(old.stream,{text:'(value)'})
  await old.done
  assert.equal(s.items().length,0)
  s.source.selection.active=s.source.document.positionAt(5)
  s.select({textEditor:s.source})
  assert.equal(s.items()[0]?.insertText,'value')
  await s.command('dismiss')
})

test('suggestion cache lets the first usable reply win without replacing a newer preview',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for (const first of ['old','new']){
    const s=await cacheSession()
    const old=await s.start()
    s.type('a')
    t.mock.timers.tick(251)
    await tick()
    const fresh=s.stream
    assert.equal(s.sent.length,2)
    if(first==='old') finishStream(old.stream,{text:'abc'})
    else finishStream(fresh,{text:'fresh'})
    await tick()
    assert.equal(s.items()[0]?.insertText,first==='old'?'bc':'fresh')
    assert.equal(first==='old'?s.signal.aborted:old.signal.aborted,true)
    await s.command('dismiss')
    await old.done
  }
})

test('suggestion cache drops misses and malformed replies without losing the normal request',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const action of ['mismatch','no-tail','exact','off-caret','error']){
    const s=await cacheSession()
    const old=await s.start()
    s.type('a')
    if(action==='error')old.stream.destroy(Error('broken'))
    else if(action==='no-tail'){
      pushFrame(old.stream,ranged(1,1,'callback'))
      old.stream.push(null)
    }else finishStream(old.stream,action==='off-caret'?ranged(1,1,'different'):{text:action==='exact'?'a':'xyz'})
    await old.done
    assert.equal(s.items().length,0)
    t.mock.timers.tick(251)
    await tick()
    assert.equal(s.sent.length,2,action)
    assert.equal(s.sent[1].contents,'calla')
    await s.command('dismiss')
  }
})

test('suggestion cache invalidates on escape, focus, undo, incompatible edits, stale versions and settings',async()=>{
  for(const action of ['dismiss','focus','undo','newline','settings','manual','close','gap','seventh']){
    const s=await cacheSession()
    const old=await s.start()
    s.type('a')
    assert.equal(old.signal.aborted,false)
    if(action==='dismiss')await s.command('dismiss')
    if(action==='focus')s.focus(s.dest)
    if(action==='undo')s.change({document:s.source.document,reason:1,contentChanges:[{text:'',rangeOffset:4,rangeLength:1}]})
    if(action==='newline')s.type('\n')
    if(action==='settings')await s.vscode.workspace.getConfiguration().update('editor.enabled',false)
    if(action==='manual')await s.start()
    if(action==='close')s.close(s.source.document)
    if(action==='gap'){s.source.document.version++;s.type('b')}
    if(action==='seventh')for(let i=0;i<6;i++)s.type('x')
    assert.equal(old.signal.aborted,true,action)
    await old.done
    assert.equal(s.items().length,0)
    await s.command('dismiss')
  }
})

test('suggestion cache keeps at most five outstanding replies and tracks six edits',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const s=await cacheSession()
  const old=await s.start()
  const second=[]
  for(let i=0;i<6;i++){
    s.type('a')
    t.mock.timers.tick(251)
    await tick()
    second.push({signal:s.signal,stream:s.stream})
  }
  assert.equal(old.signal.aborted,true)
  assert.equal(second[0].signal.aborted,false)
  s.type('a')
  assert.equal(second[0].signal.aborted,true)
  finishStream(second[1].stream,{text:'aaaaaLeft'})
  await tick()
  assert.equal(s.items()[0]?.insertText,'Left')
  assert.ok(second.slice(2).every(o=>o.signal.aborted))
  await s.command('dismiss')
  const six=await cacheSession()
  const original=await six.start()
  for(let i=0;i<6;i++)six.type('x')
  finishStream(original.stream,{text:'xxxxxxY'})
  await original.done
  assert.equal(six.items()[0].insertText,'Y')
  await six.command('dismiss')
})

test('suggestion cache restores a continuation and preserves the original navigation target',async()=>{
  const s=await cacheSession()
  const first=await s.start()
  finishStream(first.stream,{text:'s'})
  await first.done
  s.type('s')
  await tick()
  assert.equal(s.sent.length,2)
  s.type('(')
  finishStream(s.stream,{text:'(value)'},target()[1])
  await tick()
  assert.equal(s.items()[0]?.insertText,'value)')
  s.type('value)')
  await tick()
  assert.match(s.status.text,/lib\/callee.ts:2/)
  assert.equal(s.sent.length,2)
  await s.command('dismiss')
})

test('suggestion cache handles middle-of-line replacement and preserves unchanged text',async()=>{
  const s=await crossSession({sourceText:'callXXX;'})
  s.deferred=true
  const done=s.command('suggest')
  await tick()
  s.source.replace(4,0,'a')
  s.select({textEditor:s.source})
  finishStream(s.stream,ranged(1,1,'callable;'))
  await done
  assert.equal(s.source.document.getText(),'callaXXX;')
  assert.equal(s.keys['cursorTab.pending'],true)
  let edit
  s.source.edit=async f=>{f({replace:(range,text)=>{edit=[range.start.character,range.end.character,text]}});return true}
  await s.command('accept')
  assert.deepEqual(edit,[5,8,'ble'])
  await s.command('dismiss')
})

test('suggestion cache respects access denial before the next automatic request',async t=>{
  const s=await cacheSession()
  t.mock.timers.enable({apis:['setTimeout']})
  s.delayHeaders=true
  const old=await s.start()
  s.type('b')
  old.stream.emit('response',{':status':403})
  old.stream.push(null)
  await old.done
  t.mock.timers.tick(500)
  await tick()
  assert.equal(s.sent.length,1)
  assert.match(s.status.text,/Access denied/)
})

test('suggestion cache zero debounce never predicts from the interim position inside a pair',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const hit of [true,false]){
    const s=await cacheSession()
    s.config['editor.debounceMs']=0
    const old=await s.start()
    s.type('()',0,true)
    finishStream(old.stream,{text:hit?'(arg)':'different'})
    await old.done
    t.mock.timers.tick(10)
    await tick()
    assert.equal(s.sent.length,1)
    s.source.selection.active=s.source.document.positionAt(5)
    s.select({textEditor:s.source})
    await tick()
    t.mock.timers.tick(300)
    await tick()
    assert.equal(s.sent.length,hit?1:2)
    if(hit)assert.equal(s.items()[0].insertText,'arg')
    else assert.equal(s.sent[1].cursorPosition.column,5)
    await s.command('dismiss')
  }
})

test('packaged Node worker mirrors deltas, previews before the trailer, and resyncs after a gap or restart',async t=>{
  const workers=[], messages=[]
  class Worker extends require('node:worker_threads').Worker {
    constructor(path){super(path); workers.push(this)}
    postMessage(message){messages.push(message);super.postMessage(message)}
  }
  const s=await session([],undefined,{}, {'editor.enabled':true,'editor.debounceMs':10000,
    'editor.largeFileThresholdChars':1,'editor.largeFileContextRadius':0},{'node:worker_threads':{Worker}})
  t.after(()=>{for(const sub of s.subscriptions)sub?.dispose?.()})
  s.vscode.workspace.asRelativePath=uri=>uri.path.slice(1)
  const editor=contextEditor(s,'a.ts','a\n'+'x'.repeat(100000))
  const doc=editor.document, get=doc.getText
  let reads=0
  doc.getText=range=>{if(!range)reads++;return get(range)}
  s.vscode.window.activeTextEditor=editor
  s.activateEditor(editor)
  assert.ok(workers[0].threadId>0)
  editor.replace(1,0,'b')
  editor.replace(2,0,'c')
  s.deferred=true
  const started=new Promise(resolve=>{s.beforeFrames=resolve})
  const done=s.command('suggest')
  await Promise.race([started,done])
  assert.equal(s.sent[0]?.contents,'abc\n')
  assert.deepEqual(s.payloads[0].fileDiffHistories[0].diffHistory,['1-|a\n1+|abc\n'])
  pushFrame(s.stream,ranged(1,1,'abcd'))
  const items=()=>s.inline.provideInlineCompletionItems(doc,editor.selection.active)
  for(let i=0;i<100&&!items().length;i++)await wait(5)
  assert.equal(items()[0]?.insertText,'d')
  pushFrame(s.stream,{},2)
  s.stream.push(null)
  await done
  assert.equal(reads,1)
  assert.deepEqual(messages.filter(m=>m.op==='change').map(m=>m.data.changes[0].text),['b','c'])
  assert.equal(messages.filter(m=>m.op==='release').length,1)
  s.frames=[[2,{}]]
  s.deferred=false
  doc.version++
  editor.replace(3,0,'!')
  await s.command('suggest')
  assert.equal(s.sent.at(-1).contents,'abc!\n')
  assert.equal(reads,2)
  await workers[0].terminate()
  await s.command('suggest')
  assert.equal(workers.length,2)
  assert.equal(s.sent.length,3)
  assert.equal(s.sent.at(-1).contents,'abc!\n')
  assert.equal(reads,3)
})

test('typing during worker preparation drops the stale request and releases its plan',async t=>{
  let resume, announce, released=0
  const paused=new Promise(resolve=>{announce=resolve})
  class Worker extends LocalWorker {
    postMessage(message) {
      if(message.op==='release')released++
      if(message.op!=='prepare'||resume)return super.postMessage(message)
      resume=()=>super.postMessage(message)
      announce()
    }
  }
  const s=await session([],undefined,{}, {'editor.enabled':true,'editor.debounceMs':10000},{'node:worker_threads':{Worker}})
  t.after(()=>{for(const sub of s.subscriptions)sub?.dispose?.()})
  s.frames=[[2,{}]]
  s.vscode.workspace.asRelativePath=uri=>uri.path.slice(1)
  const editor=contextEditor(s,'a.ts','old')
  s.vscode.window.activeTextEditor=editor
  s.activateEditor(editor)
  const done=s.command('suggest')
  await paused
  editor.replace(0,3,'new')
  resume()
  await done
  assert.equal(s.sent.length,0)
  assert.equal(released,1)
  await s.command('suggest')
  assert.equal(s.sent[0].contents,'new')
})
