import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { io as client } from 'socket.io-client'
import { createApp } from '../server.js'

test('HTTP と Socket.IO で司会・参加者2人・観戦者を接続する', {timeout:15000}, async t => {
  const { server, io } = createApp()
  const peers=[]
  t.after(async ()=>{
    for(const s of peers) s.disconnect()
    await new Promise(resolve=>io.close(resolve))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  for(const route of ['/','/room?id=quiz','/socket.io/socket.io.js','/app.js','/style.css','/rules.js','/health']) {
    const res=await fetch(base+route)
    assert.equal(res.status,200,route)
    assert((await res.text()).length>0)
  }
  async function open() {
    const s=client(base,{autoConnect:false,forceNew:true,reconnection:false})
    peers.push(s)
    const connected=once(s,'connect')
    s.connect()
    await connected
    return s
  }
  const send=(s,d)=>s.timeout(3000).emitWithAck('command',d)
  const h=await open(), a=await open(), b=await open(), watch=await open()
  const join={type:'join',room:'quiz',password:'test'}
  assert((await send(h,{...join,type:'create',title:'大会',name:'H'})).token)
  const A=await send(a,{...join,name:'A',mode:'chat'})
  const B=await send(b,{...join,name:'B'})
  assert((await send(watch,{...join,name:'観戦',role:'watch'})).me)
  const cmd={match:1,version:1}
  assert((await send(h,{...cmd,type:'reset',version:0})).ok)
  assert((await send(watch,{...cmd,type:'buzz'})).error)
  const heard=peers.map(s=>new Promise(resolve=>{
    function listen(state,sound){
      if(sound==='buzz'){s.off('state',listen);resolve(state.first)}
    }
    s.on('state',listen)
  }))
  assert((await send(a,{...cmd,type:'buzz'})).ok)
  assert.deepEqual(await Promise.all(heard),peers.map(()=>A.me))
  await send(b,{...cmd,type:'buzz'})
  const next=new Promise(resolve=>{
    watch.on('state',(state,sound)=>{if(sound==='no')resolve(state)})
  })
  await send(h,{...cmd,type:'no',answer:A.me})
  const state=await next
  assert.equal(state.first,B.me)
  assert.deepEqual(state.order.map(v=>v.id),[A.me,B.me])
  assert((await send(h,{...cmd,type:'yes',answer:B.me})).ok)
  await send(b,{type:'leave'})
  const c=await open()
  const received=once(c,'state')
  assert.equal((await send(c,{...join,name:'B'})).me,B.me)
  const [rejoined]=await received
  assert.equal(rejoined.members.find(v=>v.id===B.me).stats.score,1)
})

