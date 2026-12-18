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
test('shell input is single line, synthetic and filtered', () => {
  assert.deepEqual(snapshot('git log',7,'pwsh'),{
    path:'terminal.ps1',language:'powershell',text:'git log',line:0,column:7,offset:7
  })
  for(const value of ['','  git log','foo\nbar','curl -H "Authorization: Bearer example"','echo $env:API_KEY',
    'git push https://a:b@github.com/org','export X=1','docker login','echo ghp_abcdefghijk','curl -u user:pass','mysql -pabc123','redis-cli -a example','curl -utest:abc','curl --url https://test?key=abc','a'.repeat(513)]) {
    assert.equal(snapshot(value,value.length,'bash'),undefined,value)
  }
  assert.equal(snapshot('git log',8,'bash'),undefined)
})
test('terminal suggestions preserve surrounding input and never insert control characters', () => {
  const line = snapshot('git lo',6,'bash')
  const item = suggestion(line,[{start:6,end:6,text:'g --oneline'}])
  assert.deepEqual(item.replacementRange,[4,6])
  assert.equal(item.label,'log --oneline')
  const middle = snapshot('git lo --all',6,'bash')
  assert.equal(suggestion(middle,[{start:6,end:6,text:'g'}]).label,'log')
  for (const text of ['g\nexit','g\r','g\x1b[3~','g && echo foo','g\u202e','g; exit','g\t']) {
    assert.equal(suggestion(line,[{start:6,end:6,text}]),undefined)
  }
  assert.equal(suggestion(line,[{start:0,end:6,text:'rm'}]),undefined)
  assert.equal(suggestion(line,[{start:6,end:6,text:'g'},{start:0,end:3,text:'ls'}]),undefined)
})
