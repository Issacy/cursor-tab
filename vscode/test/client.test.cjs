const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { login, decode, planEdits } = require('../build/client.cjs')

function frame(data, flag = 0) {
  const payload = Buffer.from(JSON.stringify(data))
  const h = Buffer.alloc(5)
  h[0] = flag
  h.writeUInt32BE(payload.length, 1)
  return Buffer.concat([h, payload])
}
test('only a PKCE challenge goes to the browser, with a fresh verifier for polling', async () => {
  let url, polls = 0
  const token = await login(async target => {url = new URL(target);return true},
    new AbortController().signal, async poll => {
      const {searchParams} = new URL(poll)
      assert.equal(url.origin, 'https://cursor.com')
      assert.equal(url.searchParams.has('verifier'), false)
      assert.equal(url.searchParams.get('uuid'),searchParams.get('uuid'))
      assert.equal(url.searchParams.get('challenge'),createHash('sha256').update(searchParams.get('verifier')).digest('base64url'))
      if (!polls++) return new Response(null, {status:404})
      return Response.json({accessToken:'example'})
    }, 1)
  assert.equal(token,'example')
  assert.equal(polls,2)
})
test('cancellation stops browser polling', async () => {
  const c = new AbortController()
  await assert.rejects(login(async () => {c.abort();return true},c.signal,async () => assert.fail('unexpected poll'),1))
})
test('handles fragmented frames and a sequential edit plan', async () => {
  const wire=Buffer.concat([frame({beginEdit:true}),frame({rangeToReplace:{startLineNumber:1,endLineNumberInclusive:1}}),
    frame({text:'foo()'}),frame({doneEdit:true}),frame({beginEdit:true}),
    frame({rangeToReplace:{startLineNumber:3,endLineNumberInclusive:3}}),frame({text:'bar()'}),frame({doneEdit:true}),frame({},2)])
  const result=await decode([...wire].map(b=>Buffer.from([b])))
  const edits=planEdits('foo\nxyz\nfoo()',result,3)
  assert.deepEqual(edits,[{start:3,end:3,text:'()'},{start:10,end:13,text:'bar'}])
})
test('errors and cut-off edits never yield a partial suggestion',async()=>{
  await assert.rejects(decode([frame({error:{code:'permission_denied'}},2)]))
  await assert.rejects(decode([frame({text:'abc'}).subarray(0,6)]))
  await assert.rejects(decode([frame({beginEdit:true}),frame({text:'abc'}),frame({},2)]))
})
test('text-only completion inserts at caret, not over surrounding text',()=>{
  assert.deepEqual(planEdits('a()', [{text:'value'}], 2), [{start:2,end:2,text:'value'}])
})
test('rejects oversized login even if the token is valid', async () => {
  const response = async () => Response.json({accessToken:'example', extra:'x'.repeat(65536)})
  await assert.rejects(login(async () => true, new AbortController().signal, response, 1))
})
test('rejects malformed UTF-8, invalid fields and implicit deletion', async () => {
  const damaged = frame({text:'x'})
  damaged[damaged.indexOf('"x"') + 1] = 255
  const end = frame({},2)
  const range = frame({rangeToReplace:{startLineNumber:1,endLineNumberInclusive:1}})
  await assert.rejects(decode([damaged,end]))
  await assert.rejects(decode([frame({text:'x',doneEdit:'false'}),end]))
  await assert.rejects(decode([range,frame({doneEdit:true}),end]))
  const explicit = await decode([range,frame({text:''}),frame({doneEdit:true}),end])
  assert.deepEqual(planEdits('foo',explicit,0),[{start:0,end:3,text:''}])
})

test('two decoded shell ranges retain only a safe first insertion when the next range conflicts',async()=>{
  const source='# for 10000\n'
  for (const next of [2,3]) {
    const input=[{modelInfo:{}},{},{},{}]
    for(const [i,line] of [2,next].entries()){
      input.push({beginEdit:true},{rangeToReplace:{startLineNumber:line,endLineNumberInclusive:line}},
        {text:i?'wrong':'for i in sequence; do\n  echo "$i"\ndone'})
      if(i===0)input.push({doneEdit:true})
      else input.at(-1).doneEdit=true
    }
    assert.equal(input.length,11)
    const decoded=await decode([...input.map(o=>frame(o)),frame({},2)])
    assert.equal(decoded.length,2)
    assert.throws(()=>planEdits(source,decoded,source.length))
    assert.throws(()=>planEdits(source,decoded,source.length-1,{editor:true}))
    assert.deepEqual(planEdits(source,decoded,source.length,{editor:true}),
      [{start:source.length,end:source.length,text:decoded[0].text}])
  }
})

test('an explicit empty line span inserts before the original line and rebases the next edit',()=>{
  const edits=planEdits('x\r\ny',[{first:2,last:1,text:'a\nb'},{first:2,last:2,text:'z'}],3)
  assert.deepEqual(edits,[{start:3,end:3,text:'a\r\nb\r\n'},{start:9,end:10,text:'z'}])
})

test('invalid first spans, replacements and malformed trailing edits fail closed',()=>{
  const source='ab\ncd'
  const good={first:2,last:2,text:'cd!'}
  for(const bad of [{first:0,last:0},{first:4,last:3},{first:2,last:0},{first:1,last:2**32+1}]){
    assert.throws(()=>planEdits(source,[{...bad,text:'x'},good],5,{editor:true}))
  }
  for(const bad of [{first:2,last:0},{first:0,last:0},{}]){
    assert.throws(()=>planEdits(source,[good,{...bad,text:'x'}],5,{editor:true}))
  }
  assert.throws(()=>planEdits(source,[{...good,text:'x'},good],5,{editor:true}))
})

test('ambiguous edits to an empty file and payload-free edit blocks do not return a partial completion',async()=>{
  const candidates=[{first:1,last:0,text:'X'},{first:1,last:1,text:'Y'},{first:2,last:1,text:'Z'}]
  assert.throws(()=>planEdits('',candidates,0,{editor:true}))
  assert.throws(()=>planEdits('',candidates.slice(0,2),0,{editor:true}))
  await assert.rejects(decode([frame({text:'first',doneEdit:true}),frame({beginEdit:true}),frame({doneEdit:true}),frame({},2)]))
})

test('late invalid shell predictions retain consecutive caret inserts only in the editor',async()=>{
  const source=('x'.repeat(24)+'\n').repeat(5)+'# for\n'+Array(15).fill('# end').join('\n').padEnd(301,' ')
  assert.equal(source.length,432)
  const range=(first,last)=>({rangeToReplace:{startLineNumber:first,endLineNumberInclusive:last}})
  const prefix=[frame({...range(6,6),text:'# for'+'x'.repeat(28),doneEdit:true}),
    frame({...range(7,6),text:'y'.repeat(150),doneEdit:true})]
  const end=frame({},2)
  for (const tail of [
    [frame({...range(14,26),text:'',doneEdit:true})],
    [frame({...range(19,25),text:'z'.repeat(202),doneEdit:true}),frame({...range(16,18),text:'other',doneEdit:true})],
    [frame({beginEdit:true}),frame(range(14,19)),frame({doneEdit:true})]
  ]) {
    const wire=[...prefix,...tail,end]
    const items=await decode(wire,undefined,true)
    assert.throws(()=>planEdits(source,items,130))
    assert.throws(()=>planEdits(source,items,131,{editor:true}))
    assert.deepEqual(planEdits(source,items,130,{editor:true}),[
      {start:130,end:130,text:'x'.repeat(28)},{start:159,end:159,text:'y'.repeat(150)+'\n'}])
    await assert.rejects(decode(wire.slice(0,-1),undefined,true))
  }
  await assert.rejects(decode([...prefix,frame(range(14,19)),end],undefined,true))
  await assert.rejects(decode([...prefix,frame({...range(14,19),doneEdit:true}),end]))
  for (const second of [{first:7,last:7,text:''},{first:10,last:9,text:'other'}]) {
    assert.throws(()=>planEdits(source,[{first:6,last:6,text:'# for x'},second,{first:14,last:26,text:''}],130,{editor:true}))
  }
})
