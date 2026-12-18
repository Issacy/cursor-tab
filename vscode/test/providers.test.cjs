const assert = require('node:assert/strict')
const test = require('node:test')
const {readFileSync} = require('node:fs')
const {EventEmitter} = require('node:events')
const {Readable} = require('node:stream')
const {setTimeout: wait} = require('node:timers/promises')
const body = readFileSync(require.resolve('../dist/extension.js'),'utf8')

function session(grants) {
  const config = {remindProposedApi:false}
  const terminal = {state:{shell:'pwsh'},shellIntegration:{}}
  const state = {commands:{},sent:[],config,terminal}
  const event = () => ({dispose(){}})
  const events = new EventEmitter()
  const vscode = {
    env:{}, ConfigurationTarget:{}, StatusBarAlignment:{}, ThemeColor:class{},
    RelativePattern:class {constructor(root){this.root=root}}, Uri:{parse:v=>v},
    window:{
      activeTerminal:terminal,activeTextEditor:{document:{uri:{scheme:'file'}}},
      showWarningMessage:async()=> 'Enable',showInformationMessage(){},showErrorMessage(){},
      createTextEditorDecorationType:event,createStatusBarItem:()=>({show(){}}),
      onDidChangeActiveTerminal:event,onDidCloseTerminal:event,
      onDidChangeActiveTextEditor:event,onDidChangeTextEditorSelection:event,
      registerTerminalCompletionProvider(provider){
        state.provider=provider
        return {dispose(){state.provider=undefined}}
      }
    },
    languages:{registerInlineCompletionItemProvider(selector,provider,metadata){
      state.metadata=metadata
      return {dispose(){state.metadata=undefined}}
    }},
    workspace:{
      isTrusted:true, getWorkspaceFolder:()=>({uri:'file:///demo'}),
      onDidChangeWorkspaceFolders:event,onDidChangeTextDocument:event,
      onDidChangeConfiguration:fn=>events.on('config',fn),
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
          stream.emit('response',{':status':200})
          for(const [flag,obj] of [[0,{text:'g --all'}],[2,{}]]) {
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
  mod.exports.activate({subscriptions:[],extension:{packageJSON:{enabledApiProposals:grants}},
    secrets:{get:async()=> 'fake',delete:async()=>{}}})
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
