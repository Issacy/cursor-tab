const assert = require('node:assert/strict')
const test = require('node:test')
const {readFileSync} = require('node:fs')
const {EventEmitter} = require('node:events')
const {Readable} = require('node:stream')
const {setTimeout: wait} = require('node:timers/promises')
const body = readFileSync(require.resolve('../dist/extension.js'),'utf8')

function session(grants, root, messages = {}, initial = {}) {
  const config = {remindProposedApi:false,...initial}
  const terminal = {state:{shell:'pwsh'},shellIntegration:{}}
  const state = {commands:{},sent:[],config,terminal}
  const event = () => ({dispose(){}})
  const events = new EventEmitter()
  const vscode = {
    InlineCompletionItem:class {}, Range:class {},
    l10n:{t:(key,...args)=>(messages[key]??key).replace(/\{(\d+)\}/g,(_,n)=>args[n])},
    env:{appRoot:root}, ConfigurationTarget:{}, StatusBarAlignment:{}, ThemeColor:class{},
    RelativePattern:class {constructor(root){this.root=root}}, Uri:{parse:v=>({fsPath:v})},
    window:{
      createOutputChannel(name){
        assert.equal(name,'Cursor Tab')
        state.output=[]
        return {appendLine:line=>state.output.push(line),show(){state.shown=true},dispose(){}}
      },
      activeTerminal:terminal,activeTextEditor:{document:{uri:{scheme:'file'}}},
      showWarningMessage:async()=> 'Enable',showInformationMessage(){},showErrorMessage(){},
      createTextEditorDecorationType:event,createStatusBarItem:()=> (state.status={show(){}}),
      onDidChangeActiveTerminal:event,onDidCloseTerminal:event,
      onDidChangeActiveTextEditor:event,onDidChangeTextEditorSelection:event,
      registerTerminalCompletionProvider(provider){
        state.provider=provider
        return {dispose(){state.provider=undefined}}
      }
    },
    languages:{registerInlineCompletionItemProvider(selector,provider,metadata){
      state.inline=provider
      state.metadata=metadata
      return {dispose(){state.metadata=undefined}}
    }},
    workspace:{
      isTrusted:true, getWorkspaceFolder:()=>({uri:'file:///demo'}),
      onDidChangeWorkspaceFolders:event,onDidChangeTextDocument:event,
      onDidChangeConfiguration:fn=>{events.on('config',fn);return {dispose:()=>events.off('config',fn)}},
      getConfiguration:()=>({
        get:(key,fallback)=>config[key]??fallback,
        update:async (key,value)=>{config[key]=value; events.emit('config',{affectsConfiguration:k=>k==='cursorTab.'+key})}
      })
    },
    commands:{registerCommand:(id,fn)=>{state.commands[id]=fn},executeCommand:()=>{}}
  }
  const http = {constants:require('node:http2').constants,connect:()=>{
    const client = new EventEmitter()
    client.destroy=()=>{}
    client.request = () => {
      const stream=new Readable({read(){}})
      stream.end=data=>{
        state.sent.push(JSON.parse(data.subarray(5)).currentFile)
        queueMicrotask(()=>{
          stream.emit('response',{':status':state.httpStatus??200})
          state.beforeFrames?.()
          for(const [flag,obj] of state.frames ?? [[0,{text:'g --all'}],[2,{}]]) {
            const data=Buffer.from(JSON.stringify(obj))
            const head=Buffer.alloc(5)
            head[0]=flag
            head.writeUInt32BE(data.length,1)
            stream.push(Buffer.concat([head,data]))
          }
          stream.push(null)
        })
      }
      return stream
    }
    return client
  }}
  const mod={exports:{}}
  const load=name=>name==='vscode'?vscode:name==='node:http2'?http:require(name)
  new Function('module','exports','require',body)(mod,mod.exports,load)
  state.vscode=vscode
  let credential='fake'
  mod.exports.activate({globalStorageUri:{fsPath:root},subscriptions:[],extension:{packageJSON:{enabledApiProposals:grants}},
    secrets:{get:async()=>credential,delete:async()=>{credential=undefined}}})
  state.command = key=>state.commands['cursorTab.'+key]()
  state.request = line=>state.provider.provideTerminalCompletions(terminal,
    {commandLine:line,cursorIndex:line.length},{isCancellationRequested:false,onCancellationRequested:event})
  return state
}

test('no proposals keeps standard editor registration and no terminal',async()=>{
  const s=session([])
  await s.command('toggle')
  assert.equal(s.metadata,undefined)
  assert.equal(s.provider,undefined)
})
test('Copilot exclusion follows the editor session and releases on sign out',async()=>{
  const s=session(['inlineCompletionsAdditions'])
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
  const s=session(['terminalCompletionProvider'])
  assert.equal(s.provider,undefined)
  await s.command('toggleTerminal')
  assert.deepEqual(await s.request('echo $env:API_KEY'),[])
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

test('restart dialog appears after verified grants and quits only with explicit consent', async t => {
  const fs = require('node:fs/promises')
  const {join} = require('node:path')
  const root = await fs.mkdtemp(join(__dirname,'../build/dialog-'))
  t.after(() => fs.rm(root,{recursive:true,force:true}))
  const file = join(root,'product.json')
  await fs.writeFile(file,JSON.stringify({nameShort:'Code',applicationName:'code'}))
  const s=session([],root)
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
  const ready=session(['inlineCompletionsAdditions','terminalCompletionProvider'],root)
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
  const s=session([],root,zh)
  const ui=s.vscode.window
  const events=[]
  let answer='不再提示'
  ui.showWarningMessage=async (...args)=>{events.push(args);return answer}
  ui.showInformationMessage=async (...args)=>{events.push(args);return args.at(-1)}
  await s.command('enableProposedApi')
  assert.equal(s.config.remindProposedApi,false)
  assert.equal(await fs.readFile(file,'utf8'),initial)
  assert.deepEqual(events[0].slice(2),['启用','稍后','不再提示'])
  assert.ok(events[0][1].detail.includes(file))
  answer='启用'
  await s.command('enableProposedApi')
  assert.deepEqual(events.at(-1).slice(2).map(b=>b.title),['退出 VS Code','稍后'])
  assert.match(events.at(-1)[1].detail,/备份/)
  assert.match(s.status.text,/已关闭/)
  await s.command('toggle')
  assert.match(s.status.text,/已开启/)
  const shell=session(['terminalCompletionProvider'],root,zh)
  shell.vscode.window.showWarningMessage=ui.showWarningMessage
  await shell.command('toggleTerminal')
  assert.match(events.at(-1)[1].detail,/命令行/)
  assert.ok(shell.provider)
})

for (const chinese of [false,true]) test('Options in '+(chinese?'zh-cn':'en')+' preserve consent and reflect changes',async()=>{
  const zh=chinese?require('../l10n/bundle.l10n.zh-cn.json'):{}
  const s=session(['inlineCompletionsAdditions','terminalCompletionProvider'],undefined,zh)
  const ui=s.vscode.window
  const off=chinese?'已关闭':'Off',on=chinese?'已开启':'On'
  const labels=chinese?['编辑器补全','终端补全','排除 Copilot 补全','实验性 API 授权提醒','调试日志']:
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
  const s=session([])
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
    version:1,languageId:'shellscript',lineCount:2,uri:{scheme:'file',path:'/private/path.sh'},
    getText:()=> '# secret_source\n', offsetAt:()=>16
  }
  const pos={line:1,character:0,isEqual:other=>other===pos}
  s.vscode.window.activeTextEditor={document:doc,selections:[{}],selection:{active:pos,isEmpty:true},setDecorations(){}}
  s.vscode.workspace.asRelativePath=()=> 'private/path.sh'
  return doc
}

test('editor enablement survives reload, covers multiple roots and honors scope and sign out', async()=>{
  const manifest=require('../package.json')
  assert.equal(manifest.contributes.configuration.properties['cursorTab.verbose'],undefined)
  const setting=manifest.contributes.configuration.properties['cursorTab.editor.enabled']
  assert.equal(setting.default,false)
  assert.equal(setting.scope,'application')
  const first=session([])
  await first.command('toggle')
  const s=session([],undefined,{},first.config)
  const doc=shellEditor(s)
  s.frames=[[2,{}]]
  assert.match(s.status.text,/On/)
  await s.command('suggest')
  s.vscode.workspace.getWorkspaceFolder=()=>({uri:'file:///other'})
  await s.command('suggest')
  assert.equal(s.sent.length,2)
  s.vscode.env.remoteName='ssh-remote'
  await s.command('suggest')
  s.vscode.env.remoteName=undefined
  s.vscode.workspace.isTrusted=false
  await s.command('suggest')
  s.vscode.workspace.isTrusted=true
  doc.uri.path='/private/.env'
  await s.command('suggest')
  doc.uri.path='/private/path.sh'
  s.vscode.workspace.getWorkspaceFolder=()=>undefined
  await s.command('suggest')
  assert.equal(s.sent.length,2)
  await s.command('signOut')
  assert.equal(s.config['editor.enabled'],false)
  assert.match(s.status.text,/Off/)
})

test('verbose output separates empty responses, filtered edits, errors and inline handoff without data',async()=>{
  const s=session([])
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
  assert.match(s.output.at(-1),/logging enabled/)
})

test('terminal logging omits sensitive input and identifies filtered output',async()=>{
  const s=session(['terminalCompletionProvider'],undefined,{}, {verbose:true})
  await s.command('toggleLog')
  await s.command('toggleTerminal')
  await s.request('echo $env:API_KEY')
  assert.match(s.output.at(-1),/terminal result=terminal-input/)
  s.frames=[[0,{text:'; secret_output'}],[2,{}]]
  await s.request('git lo')
  assert.match(s.output.at(-1),/terminal result=terminal-filtered/)
  assert.doesNotMatch(s.output.join(' '),/API_KEY|secret|git lo|fake/)
})

test('invalid config values cannot opt in to editor, terminal or logging', async()=>{
  const s=session(['terminalCompletionProvider'],undefined,{},{
    'editor.enabled':'false','terminal.enabled':{},verbose:'true'
  })
  shellEditor(s)
  await s.command('suggest')
  assert.equal(s.sent.length,0)
  assert.equal(s.provider,undefined)
  assert.equal(s.output,undefined)
})

test('sign out during consent prevents a late editor enable',async()=>{
  const s=session([])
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
  const s=session([],undefined,{}, {'editor.enabled':true})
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
  const s=session([],undefined,{}, {'editor.enabled':true})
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
  const s=session(['inlineCompletionsAdditions'],undefined,{}, {'editor.enabled':true,verbose:true})
  const doc=shellEditor(s)
  await s.command('suggest')
  assert.equal(s.output,undefined)
  await s.command('toggleLog')
  await s.command('suggest')
  const [item]=s.inline.provideInlineCompletionItems(doc,s.vscode.window.activeTextEditor.selection.active)
  assert.match(s.output.at(-1),/#1 manual event=inline-provided/)
  s.inline.handleDidShowCompletionItem(item)
  assert.match(s.output.at(-1),/#1 manual event=inline-shown/)
  const reload=session([],undefined,{},s.config)
  shellEditor(reload)
  await reload.command('suggest')
  assert.equal(reload.output,undefined)
  assert.equal(reload.inline.handleDidShowCompletionItem,undefined)
  await s.command('toggleLog')
  await s.command('toggleLog')
  s.inline.handleDidShowCompletionItem(item)
  assert.match(s.output.at(-1),/logging enabled/)
})
