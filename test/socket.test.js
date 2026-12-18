import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { io as client } from 'socket.io-client'
import { createApp } from '../server.js'
import { soundFiles } from '../public/sounds.js'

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
  for(const route of ['/','/room?id=quiz','/socket.io/socket.io.js','/app.js','/style.css','/rules.js','/health','/version']) {
    const res=await fetch(base+route)
    assert.equal(res.status,200,route)
    assert((await res.text()).length>0)
  }
  for (const name of Object.values(soundFiles)) {
    const res=await fetch(base+'/se/'+name)
    assert.equal(res.status,200,name)
    const audio=Buffer.from(await res.arrayBuffer())
    if (name.endsWith('.mp3')) {
      assert.equal(res.headers.get('content-type'),'audio/mpeg',name)
      assert(audio.length>0,name)
    } else {
      assert.equal(audio.toString('ascii',8,12),'WAVE',name)
      assert(audio.subarray(44).some(byte=>byte!==0),name)
    }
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
  assert((await send(h,{...join,type:'create',title:'大会',name:'H',rules:{single:false}})).token)
  const opening=once(a,'state')
  const A=await send(a,{...join,name:'A',mode:'chat'})
  const [opened]=await opening
  assert.equal(opened.phase,'open')
  assert.equal(opened.q,1)
  assert.equal(opened.rules.timerEnabled,false)
  assert(opened.members.find(m=>m.id===A.me).can)
  const B=await send(b,{...join,name:'B'})
  const W=await send(watch,{...join,name:'観戦',role:'watch'})
  assert.ok(W.me)
  async function chat(sender,text,answer) {
    const received=peers.map(peer=>once(peer,'chatLine'))
    assert((await send(sender,{type:'chat',text,match:1,version:1})).ok)
    for (const [line] of await Promise.all(received)) {
      assert.equal(line.text,text)
      assert.equal(line.answer,answer)
    }
  }
  await chat(h,'開始します',0)
  await chat(b,'よろしく',0)
  const cmd={match:opened.match,version:opened.version,roundKey:opened.roundKey}
  assert(cmd.roundKey)
  assert((await send(a,{...cmd,type:'buzz',roundKey:'old'})).error)
  assert((await send(watch,{...cmd,type:'buzz'})).error)
  const heard=peers.map(s=>new Promise(resolve=>{
    function listen(state,sound){
      if(sound==='buzz'){s.off('state',listen);resolve(state.first)}
    }
    s.on('state',listen)
  }))
  assert((await send(a,{...cmd,type:'buzz'})).ok)
  assert.deepEqual(await Promise.all(heard),peers.map(()=>A.me))
  await chat(a,'東京',1)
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
  assert.equal(rejoined.q,2)
  assert.equal(rejoined.phase,'open')
  assert.notEqual(rejoined.roundKey,cmd.roundKey)
  const leaked=[]
  for(const peer of [a,c,watch]) peer.on('visibilityReport',rows=>leaked.push(rows))
  const report=once(h,'visibilityReport')
  a.emit('visibility',true)
  assert.deepEqual((await report)[0],[{id:A.me,hidden:true}])
  const handoff=once(c,'visibilityReport')
  assert((await send(h,{type:'transfer',id:B.me,match:1})).ok)
  assert.equal((await handoff)[0][0].hidden,true)
  const back=once(c,'visibilityReport')
  a.emit('visibility',false)
  assert.deepEqual((await back)[0],[])
  assert.equal(leaked.length,2) // 新司会が受け取った交代時と復帰時のみ
  assert.equal(rejoined.members.find(v=>v.id===B.me).stats.score,1)
  const active=[a,c,h,watch]
  const victory=active.map(peer=>new Promise(resolve=>{
    function listen(state,sound,winners) {
      if (!winners?.length) return
      peer.off('state',listen)
      resolve([winners,state.members.find(v=>v.id===A.me).stats.rank,sound])
    }
    peer.on('state',listen)
  }))
  assert((await send(c,{type:'win',id:A.me,match:1})).ok)
  assert.deepEqual(await Promise.all(victory),active.map(()=>[[A.me],1,null]))
  const kicked=once(watch,'kicked')
  assert((await send(c,{type:'kick',id:W.me,match:1})).ok)
  assert.deepEqual(await kicked,['quiz'])
  assert(!io.sockets.adapter.rooms.get('quiz:quiz').has(watch.id))
  assert((await send(watch,{type:'chat',text:'退出後'})).error)
  assert((await send(watch,{type:'resume',room:'quiz',token:W.token})).error)
})

