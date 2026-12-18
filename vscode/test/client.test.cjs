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
