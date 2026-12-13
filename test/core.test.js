import test from 'node:test'
import assert from 'node:assert/strict'
import { Arena, EMPTY_MS } from '../rooms.js'
import { Game } from '../game.js'
import { rules } from '../public/rules.js'

function setup() {
  const a=new Arena()
  const data={room:'Quiz-214',password:'sample'}
  const {room:r,m:h}=a.enter('H',{...data,type:'create',name:'司会',title:'部活'},100)
  const join=(sid,name,role='play')=>a.enter(sid,{...data,name,type:'join',role},100).m
  const x=join('A','青'),y=join('B','緑'),z=join('C','赤'),watch=join('W','観戦者','watch')
  const act=(sid,type,extra={},now=200)=>a.act(sid,{type,match:r.match,version:r.game.version,answer:r.game.first,...extra},now)
  return {a,r,h,join,x,y,z,watch,act}
}
test('ID、パスワード、40文字上限、観戦者の権限、通常の自動発行',()=>{
  const {a,r,join,act}=setup()
  assert.equal(r.id,'quiz-214')
  assert.throws(()=>a.enter('E',{room:'Quiz-214',type:'create'}),/使用中/)
  assert.throws(()=>a.enter('E',{room:'quiz-214',type:'join',name:'X'}),/パスワード/)
  assert.throws(()=>join('E','あ'.repeat(41)),/40文字/)
  join('E','あ'.repeat(40))
  assert.throws(()=>join('D','青'),/入室中/)
  assert.throws(()=>act('W','reset'),/司会/)
  act('H','reset')
  assert.throws(()=>act('W','buzz'),/押せません/)
  const s=JSON.stringify(a.snapshot(r,200))
  assert(!s.includes('sample') && !s.includes('token') && !s.includes('password'))
  const other=a.enter('J',{type:'create',name:'司会',title:'パスなし'})
  assert.match(other.room.id,/^[0-9a-f]{8}$/)
  a.enter('K',{type:'join',room:other.room.id,name:'K'})
  assert.equal(other.room.game.players.length,1)
  assert.equal(r.game.players.length,4)
})
test('リセット受付、同時刻の受信順、誤答の繰り上げ、二重判定、次問',()=>{
  const {r,act,x,y,z}=setup(), g=r.game
  assert.throws(()=>act('B','buzz'))
  act('H','reset')
  assert.equal(act('C','buzz').sound,'buzz')
  act('A','buzz'); act('B','buzz')
  assert.deepEqual(g.order.map(v=>v.id),[z.id,x.id,y.id])
  assert.equal(g.first,z.id)
  assert.throws(()=>act('C','buzz'))
  act('H','no')
  assert.equal(g.first,x.id)
  assert.equal(g.byId(z.id).wrong,1)
  assert.throws(()=>act('H','no',{answer:z.id}))
  assert.throws(()=>act('C','buzz'))
  act('H','no'); assert.equal(g.first,y.id)
  act('H','yes'); assert.equal(g.byId(y.id).score,1)
  assert.equal(g.phase,'closed')
  assert.throws(()=>act('C','buzz'))
  act('H','reset'); assert.equal(g.q,2)
  assert.throws(()=>act('C','buzz',{version:1}))
  act('C','buzz'); act('H','skip')
  assert.equal(g.phase,'closed')
})
test('改名と色、チャット解答、得点調整、同名復帰、次点への移動',()=>{
  const {a,r,join,act,x,y}=setup()
  act('A','profile',{name:'ボル',color:'#ff5511',mode:'chat'})
  act('H','reset'); act('A','buzz'); act('B','buzz')
  act('A','chat',{text:'テスト'})
  assert.equal(r.messages[0].answer,1)
  assert.equal(r.messages[0].color,'#ff5511')
  act('H','adjust',{id:x.id,delta:1})
  act('H','adjust',{id:x.id,delta:-1})
  act('H','adjust',{id:x.id,delta:1})
  assert.throws(()=>act('B','adjust',{id:x.id,delta:1}))
  a.leave('A',300)
  assert.equal(r.game.first,y.id)
  assert.equal(join('A2','ボル').id,x.id)
  assert.equal(r.game.byId(x.id).score,1)
  assert(!r.game.can(x.id))
})
test('司会の再接続、明示的交代と退出、切断10秒後の引継ぎ',()=>{
  const {a,r,h,x,y,act}=setup()
  a.leave('H',1000)
  a.tick(10999);assert.equal(r.host,null)
  a.enter('H2',{type:'resume',token:h.token,room:r.id},10999)
  assert.equal(r.host,h.id)
  act('H2','transfer',{id:y.id})
  assert.equal(r.host,y.id)
  assert.throws(()=>act('H2','reset'))
  a.leave('B',12000)
  a.tick(22000)
  assert.equal(r.host,x.id)
  a.leave('A',23000,true)
  assert.equal(r.host,4)
})
test('最後の観戦者も退出してから30分、途中入室で計り直す',()=>{
  const {a,r,join}=setup()
  for (const sid of ['A','B','C','H']) a.leave(sid,1000)
  a.tick(EMPTY_MS+1000); assert(a.rooms.has(r.id))
  const start=EMPTY_MS+2000
  a.leave('W',start)
  a.tick(start+EMPTY_MS-1);assert(a.rooms.has(r.id))
  join('D','新規')
  a.tick(start+EMPTY_MS);assert(a.rooms.has(r.id))
  a.leave('D',start+EMPTY_MS)
  a.tick(start+2*EMPTY_MS);assert(!a.rooms.has(r.id))
})
function game(r,opts={}) {
  const g=new Game({r,...opts})
  for(let i=1;i<=(r===17?10:4);i++)g.add(i)
  return g
}
function answer(g,id,yes,target) {
  if(g.phase!=='open')g.reset(100)
  g.buzz(id,g.version,110)
  g.judge(yes,target,120)
}
for(let r=0;r<rules.length;r++)test('ルール '+rules[r][0],()=>{
  const g=game(r,r===15?{l:100}:{})
  for(let i=0;i<220 && g.phase!=='finished';i++){
    const id=r===17?i%5+1:1
    const target=g.players.find(p=>p.id!==id&&!p.out)?.id
    answer(g,id,true,target)
  }
  if(r===3){
    assert.equal(g.byId(1).score,220)
    assert(!g.expire(180099)); assert(g.expire(180100))
  }else assert.equal(g.byId(1).rank,1)
  assert.equal(g.phase,'finished')
})
test('休み問題数、連答、Swedish指定ペナルティ、Time Race一時停止',()=>{
  let g=game(1,{m:2})
  answer(g,1,false);answer(g,2,true)
  for(let i=0;i<2;i++){g.reset(200);assert(!g.can(1));g.close(220)}
  g.reset(300);assert(g.can(1))
  g=game(0,{bonus:1})
  for(let i=0;i<3;i++)answer(g,1,true)
  assert.equal(g.byId(1).score,4)
  g=game(7,{n:2,table:[3,5]});answer(g,1,true);answer(g,1,false)
  assert.equal(g.byId(1).x,5)
  g=game(3,{seconds:2});g.reset(100);g.timer('pause',600)
  assert.equal(g.left,1500);assert(!g.can(1))
  g.timer('start',1000);assert(g.expire(2500))
})
test('AQL、コバンザメ、ライフ制の例外',()=>{
  let g=game(17)
  answer(g,1,false);g.close(200);answer(g,1,false)
  assert(g.byId(1).lock);answer(g,6,false);assert(!g.byId(1).lock)
  g=game(16);g.reset(0);g.buzz(1,g.version,10);g.buzz(2,g.version,11);g.judge(true,null,20)
  assert.equal(g.byId(2).score,1)
  g=game(13);g.reset(0);g.buzz(1,g.version,10)
  assert.throws(()=>g.judge(true,1,20)); assert.equal(g.byId(1).correct,0)
})

