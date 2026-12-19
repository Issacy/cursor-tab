const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const {join} = require('node:path')
const {inspectProduct, grant, snapshot, suggestion} = require('../build/client.cjs')

test('consented install edit preserves other grants, backs up and refuses concurrent changes', async t => {
  const root = await fs.mkdtemp(join(__dirname, '../build/product-'))
  t.after(() => fs.rm(root, {recursive:true, force:true}))
  const file = join(root,'product.json')
  const existing = {'example.plugin':['keep'], 'Issacy.cursor-tab':['inlineCompletionsAdditions']}
  const original = JSON.stringify({nameShort:'Code',applicationName:'code',extensionEnabledApiProposals:existing})
  await fs.writeFile(file,original)
  const plan = await inspectProduct(root)
  assert.equal(plan.configured,false)
  await fs.writeFile(file,'{}')
  await assert.rejects(grant(plan,root))
  assert.equal(await fs.readFile(file,'utf8'),'{}')
  await assert.rejects(inspectProduct(root))
  await fs.writeFile(file,original)
  const saved = await grant(await inspectProduct(root),root)
  assert.equal(await fs.readFile(saved,'utf8'), original)
  assert.equal((await inspectProduct(root)).configured,true)
  const map = JSON.parse(await fs.readFile(file,'utf8')).extensionEnabledApiProposals
  assert.deepEqual(map, {...existing, 'Issacy.cursor-tab':['inlineCompletionsAdditions','terminalCompletionProvider']})
})
test('shell input is single line with a synthetic filename and verbatim arguments', () => {
  assert.deepEqual(snapshot('git log',7,'pwsh'),{
    path:'terminal.ps1',language:'powershell',text:'git log',line:0,column:7,offset:7
  })
  for(const value of ['','   ','foo\nbar','foo\rbar','foo\x1bbar']) {
    assert.equal(snapshot(value,value.length,'bash'),undefined,value)
  }
  for(const value of ['  git log','sudo apt up','export X=1','docker login','git push -u origin main','rg token | head',
    'curl -H "Authorization: Bearer example"','export API_KEY=example','curl -u user:pass','echo $env:API_KEY',
    'docker run -p 8080:80 nginx','a'.repeat(513)]) {
    assert.equal(snapshot(value,value.length,'bash')?.text,value)
  }
  assert.equal(snapshot('git log',8,'bash'),undefined)
})
test('terminal suggestions preserve surrounding input and never insert control characters', () => {
  const line = snapshot('git lo',6,'bash')
  const item = suggestion(line,[{start:6,end:6,text:'g --oneline'}])
  assert.deepEqual(item.replacementRange,[4,6])
  assert.equal(item.label,'log --oneline')
  assert.equal(suggestion(line,[{start:6,end:6,text:'g | head'}]).label,'log | head')
  for (const text of ['g && echo foo','g; exit','g > $HOME/out','g || echo $(pwd)']) {
    assert.equal(suggestion(line,[{start:6,end:6,text}]).label,'lo'+text)
  }
  const middle = snapshot('git lo --all',6,'bash')
  assert.equal(suggestion(middle,[{start:6,end:6,text:'g'}]).label,'log')
  for (const text of ['g\x1b[3~','g\u202e','g\t','g\x03\nexit','g\x08','g\x7f','g\u2066']) {
    assert.equal(suggestion(line,[{start:6,end:6,text}]),undefined)
  }
  assert.equal(suggestion(line,[{start:0,end:6,text:'rm'}]),undefined)
  assert.equal(suggestion(line,[{start:6,end:6,text:'g'},{start:0,end:3,text:'ls'}]).label,'log')
})
test('terminal truncates insertions at the first line break without trimming or skipping lines',()=>{
  const line=snapshot('git lo --all',6,'bash')
  const insert=text=>({start:6,end:6,text})
  for(const eol of ['\n','\r\n','\r','\u2028','\u2029']){
    const result=suggestion(line,[insert('g --oneline '+eol+'second\x1b'),insert('g -p')])
    assert.deepEqual(result,{label:'log --oneline ',replacementRange:[4,6],detail:'Cursor Tab'})
    assert.equal(suggestion(line,[insert(eol+'second')]),undefined)
    assert.equal(suggestion(line,[insert('  '+eol+'second'),insert('g')]).label,'log')
  }
  assert.equal(suggestion(line,[insert('g\\n')]).label,'log\\n')
})
test('terminal selects only the first valid single-line insertion at the original caret',()=>{
  const line=snapshot('git lo --all',6,'bash')
  const ignored=[
    {start:0,end:3,text:'other'},
    {start:3,end:3,text:' -v'},
    {start:6,end:6,text:'\nnext'},
    {start:6,end:6,text:'\x1b'},
    {start:6,end:6,text:'  '}
  ]
  assert.equal(suggestion(line,ignored),undefined)
  const result=suggestion(line,[...ignored,{start:6,end:6,text:'g'},{start:6,end:6,text:'g -p'}])
  assert.deepEqual(result,{label:'log',replacementRange:[4,6],detail:'Cursor Tab'})
})
