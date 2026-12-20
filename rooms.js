import { randomBytes, createHmac, randomInt } from 'node:crypto'
import { Game, check } from './game.js'

export const EMPTY_MS = 30 * 60 * 1000
const key = randomBytes(32)
const sign = (id, pass) => createHmac('sha256',key).update(id+'\0'+pass).digest('hex')
const ticket = () => randomBytes(24).toString('base64url')
function text(v, max, label) {
  check(typeof v === 'string', label+'を入力してください。')
  const s = v.normalize('NFC').trim()
  check(s && [...s].length <= max && !/[\u0000-\u001f\u007f]/u.test(s), label+'は1～'+max+'文字です。')
  return s
}
function roomId(v) {
  const id = text(v,32,'ルームID').normalize('NFKC').toLowerCase()
  check(/^[\p{L}\p{N}_-]{1,32}$/u.test(id),'IDには日本語・英数字・ハイフン・_ が使えます。')
  return id
}
function readFlavor(value) {
  if (value == null || (typeof value==='string' && !value.trim())) return ''
  return text(value,60,'フレーバーテキスト')
}
function profile(room,data,current) {
  const name = text(data.name,40,'ニックネーム')
  const color = /^#[a-fA-F0-9]{6}$/.test(String(data.color)) ? String(data.color) : '#008673'
  const flavor = readFlavor(data.flavor)
  // 表示名の重複を避け、設定には入力したニックネームをそのまま残す。
  let display=current?.nickname===name ? current.name : name
  for (let i=2;room.members.some(v=>v!==current && v.name===display);i++) display=name+'（'+i+'）'
  return {name:display,nickname:name,color,flavor,mode:data.mode === 'chat' ? 'chat' : 'voice'}
}
function announce(r,message) {
  r.events.push({id:++r.counter,system:true,time:Date.now(),text:message})
  if (r.events.length>60) r.events.shift()
}
function switchRole(r,m,player) {
  if (m.player===player) return
  const g=r.game
  const p=g.byId(m.id)
  if (player) check(r.members.filter(v=>v.player).length<60,'プレイヤーは60人までです。')
  if (player && !p) {
    check(g.players.length<60,'プレイヤーは60人までです。')
    if (m.saved) {
      g.players.push({...m.saved,team:Math.floor(g.players.length/5)})
      delete m.saved
    } else g.add(m.id)
  } else if (!player && p) {
    g.disconnect(m.id)
    if (!g.q && g.phase==='waiting' && !p.rank && !p.out) {
      m.saved=p
      g.players=g.players.filter(v=>v!==p)
      g.players.forEach((v,i)=>{v.team=Math.floor(i/5)})
    }
  }
  m.player=player
  m.hidden=false
}
function openFirstQuestion(room,now) {
  const g=room.game
  if (g.phase!=='waiting' || g.startIssue) return
  g.reset(now)
  room.roundKey=ticket()
}
function advanceQuestion(r,now) {
  const g=r.game
  if (g.phase!=='closed') return
  const previousOrder=g.order
  g.reset(now)
  g.previousOrder=previousOrder
  r.roundKey=ticket()
}
function targets(r) {
  return r.members.filter(v=>v.sid && v.player && r.game.canTarget(v.id)).map(v=>v.id)
}
function settleSelection(r,now) {
  const g=r.game
  if (g.phase!=='selecting') return
  if (r.members.some(v=>v.id===g.chooser && v.sid && v.player) && targets(r).length) return
  const message='相手を選べないため、ライフを変更せずに次の問題へ進みます'
  g.log(message)
  announce(r,'第'+g.q+'問　'+message)
  g.chooseTarget(null)
  advanceQuestion(r,now)
}
const undoLabels=new Map(Object.entries({
  yes:'正解',no:'誤答',skip:'スルー',adjust:'得点修正',wrong:'誤答数修正',
  win:'手動勝ち抜け',setQuestion:'問題番号の変更',commit:'ボードの判定確定',timer:'タイマー操作'
}))
function restoreGame(room,now) {
  const entry=room.undo.pop()
  check(entry,'取り消せる操作がありません。')
  const current=room.game
  const game=Object.assign(Object.create(Game.prototype),entry.game)
  // 接続や参加区分は現在のまま。後から入ったプレイヤーの席を残す。
  for (const p of current.players) if (!game.byId(p.id)) game.players.push(p)
  // 進行中の問題で得点などを訂正した後に届いた押下・提出は維持する。
  if (entry.round===room.roundKey && ['adjust','wrong','setQuestion','timer','win'].includes(entry.type)) {
    for (const row of current.order) if (!game.order.some(v=>v.id===row.id)) game.order.push(row)
    game.board=current.board
    if (game.order.length) game.previousOrder=null
  }
  for (const v of room.members) if (!v.sid || !v.player) game.disconnect(v.id)
  if (game.deadline) game.deadline+=now-entry.at
  game.version=current.version+1
  room.game=game
  room.roundKey=ticket()
  for (const pending of room.undo) {
    if (pending.round===entry.round) pending.round=room.roundKey
  }
  announce(room,'Undo　'+entry.label+'を取り消しました（第'+game.q+'問）')
}
function kickMember(arena,r,target) {
  check(target?.sid && target.id!==r.host,'自分以外の接続中の人を選んでください。')
  const sid=target.sid, id=target.id, g=r.game
  arena.connections.delete(sid)
  r.members=r.members.filter(v=>v!==target)
  g.players=g.players.filter(p=>p.id!==id)
  if (g.phase==='waiting') g.players.forEach((p,i)=>{p.team=Math.floor(i/5)})
  g.order=g.order.filter(row=>row.id!==id)
  if (g.previousOrder) g.previousOrder=g.previousOrder.filter(row=>row.id!==id)
  g.board?.answers.delete(id)
  r.undo=[]
  r.visibilityDirty=true
  announce(r,target.name+'さんが司会の操作で退出しました')
  return sid
}
function drawVoice(r,ids) {
  check(Array.isArray(ids) && ids.length<=60,'抽選対象を選んでください。')
  const candidates=r.members.filter(v=>{
    const p=r.game.byId(v.id)
    return ids.includes(v.id) && v.sid && v.player && v.mode==='voice' && p && !p.out && !p.rank
  })
  check(candidates.length,'抽選対象の発声解答者がいません。')
  const winner=candidates[randomInt(candidates.length)]
  announce(r,'ルーレット　'+winner.name+'さんが選ばれました')
  return {id:winner.id,name:winner.name}
}
function transferHost(r,from,to,now) {
  const g=r.game
  check(to?.sid && to!==from && (to.player || to.id===1),'オンラインのプレイヤーか作成者を選んでください。')
  delete r.handoff
  switchRole(r,to,false)
  // 以前の選手記録で枠が満員のときは、元司会を観戦に移す。
  if (r.members.filter(v=>v.player).length<60 && (g.byId(from.id) || g.players.length<60)) {
    switchRole(r,from,true)
  }
  r.host=to.id
  openFirstQuestion(r,now)
  announce(r,from.name+'さんから'+to.name+'さんに司会が交代しました')
  g.log(to.name+' に司会を交代')
}
function settleHandoff(r,now) {
  const pending=r.handoff
  if (!pending) return false
  const from=r.members.find(v=>v.id===pending.host)
  const to=r.members.find(v=>v.id===pending.id)
  if (from?.sid && r.host===pending.host && to?.sid && to.player) {
    if (now<pending.until) return false
    transferHost(r,from,to,now)
  } else {
    delete r.handoff
    announce(r,'司会の交代申請を取り消しました')
  }
  return true
}
function elect(r,now) {
  if (r.host != null || now < r.electAt) return false
  const available=r.members.filter(v=>v.sid && v.player)
  const m=r.game.players.map(p=>available.find(v=>v.id===p.id)).find(Boolean) || available[0]
  if (!m) return false
  switchRole(r,m,false)
  r.host = m.id
  announce(r,m.name+'さんが司会を自動で引き継ぎました')
  r.game.log(m.name+' が司会を引き継ぎました')
  return true
}
export class Arena {
  rooms = new Map()
  connections = new Map()
  enter(sid,d,now = Date.now()) {
    check(!this.connections.has(sid),'すでに入室しています。')
    const making = d.type === 'create'
    const id = making && !String(d.room ?? '').trim() ? randomBytes(4).toString('hex') : roomId(d.room)
    const pass = d.password ?? ''
    check(typeof pass === 'string' && [...pass].length <= 100,'パスワードは100文字までです。')
    let room = this.rooms.get(id)
    if (room && room.emptyAt != null && now-room.emptyAt >= EMPTY_MS) {
      this.rooms.delete(id)
      room = null
    }
    if (making) {
      check(!room,'このルームIDは使用中です。別のIDを指定してください。')
      check(this.rooms.size < 500,'ルーム数が上限に達しました。')
      room = {
        id, name:text(d.title,60,'ルーム名'), password:sign(id,pass),
        members:[], host:null, nextId:1, emptyAt:null, electAt:0,
        game:new Game(d.rules), messages:[], events:[], counter:0, match:1, undo:[]
      }
    }
    check(room,'ルームがありません。IDを確認してください。休止・再起動で終了した可能性もあります。')
    let m
    if (d.type === 'resume') {
      m = room.members.find(v => v.token === d.token)
      if (m?.sid) throw Object.assign(Error('前の接続がまだ有効です。'),{code:'RESUME_BUSY'})
      check(m,'再接続できません。名前とパスワードで再入室してください。')
    } else {
      check(room.password === sign(id,pass),'パスワードが違います。')
      const info = profile(room,d)
      const player = !making && d.role !== 'watch'
      // 同名の席が複数ある場合は、再接続トークンでのみ元の席へ戻す。
      const same=room.members.filter(v=>v.nickname===info.nickname)
      const previous=same.length===1 && same[0]
      if (previous && !previous.sid && previous.id!==1 && previous.id!==room.lastHost && previous.player===player) {
        m=previous
        Object.assign(m,info,{name:m.name})
      } else {
        check(room.members.length < 100,'ルームが満員です。')
        if (player) {
          check(room.game.players.length < 60 && room.members.filter(v=>v.player).length < 60,'プレイヤーは60人までです。')
        }
        m = {id:room.nextId++, ...info, player, sid:null}
        room.members.push(m)
        if (player) room.game.add(m.id)
      }
      m.token = ticket()
    }
    const returning=!!m.joined
    m.joined=true
    m.sid = sid
    if (making || (room.host == null && (room.lastHost === m.id || m.id === 1))) { switchRole(room,m,false); room.host = m.id }
    if (making) announce(room,m.name+'さんが司会としてルームを作成しました')
    else if (room.host===m.id) announce(room,m.name+'さんが司会に復帰しました')
    else announce(room,m.name+'さんが'+(m.player?'プレイヤー':'観戦者')+'として'+(returning?'復帰':'入室')+'しました')
    room.emptyAt = null
    elect(room,now)
    if (m.player && !room.game.byId(m.id) && room.game.players.length<60) {
      room.game.add(m.id)
    }
    if (m.player) openFirstQuestion(room,now)
    settleSelection(room,now)
    this.connections.set(sid,{room,m})
    this.rooms.set(id,room)
    return {room,m}
  }
  leave(sid, now = Date.now(), explicit = false) {
    const entry = this.connections.get(sid)
    if (!entry) return
    const {room:r,m} = entry
    this.connections.delete(sid)
    m.sid = null
    m.hidden=false
    r.visibilityDirty=true
    r.game.disconnect(m.id)
    if (r.game.phase==='waiting') {
      r.game.players=r.game.players.filter(p=>p.id!==m.id)
      r.game.players.forEach((p,i)=>{p.team=Math.floor(i/5)})
      openFirstQuestion(r,now)
    }
    announce(r,(r.host===m.id?'【司会】':'')+m.name+'さん'+(explicit?'が退出しました':'の接続が切れました'))
    if (r.host === m.id) {
      r.lastHost = m.id
      r.host = null
      r.electAt = now + (explicit ? 0 : 10000)
    }
    if (!r.members.some(v => v.sid)) r.emptyAt = now
    settleHandoff(r,now)
    elect(r,now)
    settleSelection(r,now)
    return r
  }
  updateRoom(r,now) {
    const ended=r.game.expire(now)
    const changed=settleHandoff(r,now) || elect(r,now)
    if (changed || ended) {
      settleSelection(r,now)
      return {room:r,sound:ended?'end':null}
    }
  }
  tick(now = Date.now()) {
    const changed = []
    for (const r of this.rooms.values()) {
      if (r.emptyAt != null && now-r.emptyAt >= EMPTY_MS) {
        this.rooms.delete(r.id)
        continue
      }
      const update=this.updateRoom(r,now)
      if (update) changed.push(update)
    }
    return changed
  }
  act(sid,d,now = Date.now()) {
    const entry = this.connections.get(sid)
    check(entry,'入室してください。')
    const {room:r,m} = entry
    const g = r.game
    const target = r.members.find(v => v.id === d.id)
    const winnersBefore=g.winners.length
    let sound, kicked, draw, before
    if (d.type==='requestHost') {
      check(m.player && m.id!==r.host,'プレイヤーだけが申請できます。')
      check(r.host!=null && d.host===r.host && d.match===r.match,'現在の司会を確認してください。')
      check(!r.handoff,'すでに交代申請があります。')
      r.handoff={host:r.host,id:m.id,key:ticket(),until:now+30000}
      announce(r,m.name+'さんが司会交代を申請しました。30秒以内に拒否がなければ交代します')
    } else if (d.type==='respondHost') {
      const pending=r.handoff
      check(pending && pending.key===d.key && now<pending.until,'この交代申請は終了しました。')
      if (d.action==='cancel') {
        check(m.id===pending.id,'申請者だけが取り消せます。')
        delete r.handoff
        announce(r,m.name+'さんが司会交代の申請を取り消しました')
      } else {
        check(m.id===r.host && ['accept','reject'].includes(d.action),'司会者だけが操作できます。')
        if (d.action==='accept') transferHost(r,m,r.members.find(v=>v.id===pending.id),now)
        else {
          delete r.handoff
          announce(r,'司会が交代申請を拒否しました')
        }
      }
    } else if (d.type==='role') {
      check(m.id!==r.host,'プレイヤーになるには先に司会を交代してください。')
      check(d.match===r.match && typeof d.player==='boolean','参加区分を確認してください。')
      if (m.player!==d.player) {
        switchRole(r,m,d.player)
        openFirstQuestion(r,now)
        announce(r,m.name+'さんが'+(m.player?'プレイヤーに移りました':'観戦に移りました'))
      }
    } else if (d.type === 'profile') {
      const info = profile(r,d,m)
      if (info.name!==m.name) announce(r,m.name+'さんが名前を「'+info.name+'」に変更しました')
      Object.assign(m,info)
    } else if (d.type === 'chat') {
      const msg = text(d.text,300,'チャット')
      const answer = m.mode === 'chat' && m.id === g.first && d.version === g.version && d.match === r.match
      r.messages.push({id:++r.counter,time:Date.now(),name:m.name,color:m.color,text:msg,answer:answer ? g.q : 0,
        version:g.version,match:r.match,sender:m.id})
      if (r.messages.length > 60) r.messages.shift()
    } else if (d.type==='chooseTarget') {
      check(d.match===r.match && d.version===g.version && d.roundKey===r.roundKey,'問題が変わりました。')
      check(m.player && m.id===g.chooser,'正解者だけが相手を選べます。')
      check(targets(r).includes(d.id),'相手を選び直してください。')
      const life=g.byId(d.id).score
      g.chooseTarget(d.id)
      const message=m.name+'さんが'+target.name+'さんを選択　ライフ '+life+' → '+g.byId(d.id).score
      g.log(message)
      announce(r,'第'+g.q+'問　'+message)
      advanceQuestion(r,now)
    } else if (d.type==='submitBoard') {
      check(d.match===r.match && d.version===g.version && d.roundKey===r.roundKey,'問題が変わりました。')
      check(g.board && !g.board.locked && g.phase==='open','受付は終了しました。')
      check(m.player && g.eligible(g.byId(m.id)),'解答できません。')
      g.board.answers.set(m.id,{text:text(d.text,120,'ボード解答'),revealed:false,mark:null})
    } else if (d.type === 'buzz') {
      check(m.player && d.match === r.match,'今は押せません。')
      check(r.roundKey && d.roundKey===r.roundKey,'受付が変わりました。')
      g.buzz(m.id,d.version,now)
      sound = 'buzz'
    } else {
      check(m.id === r.host,'司会者だけが操作できます。')
      check(d.match === r.match,'ルールが変わりました。')
      if (['yes','no'].includes(d.type) && d.answer==null && g.first==null) {
        check(d.version===g.version,'問題が変わりました。')
        return {room:r,sound:d.type}
      }
      if (g.phase==='selecting') {
        check(['undo','kick','transfer','newGame','draw'].includes(d.type),'正解者が相手を選択中です。')
      }
      if (g.board && g.phase==='open') check(!['win','wrong','adjust','skip'].includes(d.type),'ボードの判定を先に確定してください。')
      if (undoLabels.has(d.type) && g.q) {
        before={type:d.type,label:undoLabels.get(d.type),game:structuredClone(g),round:r.roundKey,at:now}
      }
      if (d.type==='undo') {
        check(d.version===g.version,'問題が変わりました。')
        restoreGame(r,now)
      } else if (d.type==='kick') {
        kicked=kickMember(this,r,target)
        openFirstQuestion(r,now)
      } else if (d.type==='draw') {
        draw=drawVoice(r,d.ids)
      } else if (d.type==='setQuestion') {
        check(d.version===g.version,'問題が変わりました。')
        const old=g.q
        g.setQuestion(d.q)
        announce(r,'問題番号を第'+old+'問から第'+g.q+'問に変更しました')
      } else if (d.type === 'transfer') {
        transferHost(r,m,target,now)
      } else if (d.type === 'newGame') {
        const next = new Game(d.rules)
        r.members = r.members.filter(v => v.sid || v.id === 1)
        for (const v of r.members) {
          delete v.saved
          if (v.sid && v.player) next.add(v.id)
        }
        r.game = next
        r.match++
        r.undo=[]
        r.roundKey=null
        openFirstQuestion(r,now)
        announce(r,m.name+'さんがルールを変更しました')
      } else if (d.type === 'timer') {
        check(g.phase!=='waiting','プレイヤーの参加を待ってください。')
        g.timer(d.action,now)
      } else if (d.type==='wrong') {
        g.adjustWrong(d.id,d.delta)
        g.log(target.name+(g.c.r===7?' の累計×を手動変更 ':' の誤答数を手動変更 ')+(d.delta>0?'+1':'−1'))
      } else if (d.type === 'adjust') {
        g.adjust(d.id,d.delta)
        g.log(target.name+' の得点を手動変更 '+(d.delta > 0 ? '+1' : '−1'))
      } else if (d.type === 'win') {
        const p = g.byId(d.id)
        check(p && !p.rank && !p.out,'勝ち抜けにできません。')
        g.win(p)
        g.recordWins()
        g.log(target.name+' 手動勝ち抜け')
        announce(r,target.name+'さんが手動判定で勝ち抜けました')
      } else {
        check(g.version === d.version,'問題が変わりました。')
        if (['reveal','mark','commit'].includes(d.type)) {
          g.boardAction(d)
          if (d.type==='commit') {
            const summary=[...g.board.answers].map(([id,row])=>r.members.find(v=>v.id===id).name+(row.mark==='yes'?'○':'×')).join('、') || '提出なし'
            g.log('ボード　'+summary)
            announce(r,'第'+g.q+'問　ボード　'+summary)
          }
        } else if (d.type === 'reset' || d.type==='startBoard') {
          if (d.type==='startBoard') check(g.c.r===0 && (!g.order.length || g.phase==='closed'),'押下前に切り替えてください。')
          check(r.members.some(v => v.player && v.sid && g.byId(v.id)),'参加者を待ってください。')
          g.reset(now,d.type==='startBoard')
          r.roundKey = ticket()
        } else {
          check(g.phase === 'open','受付開始を待ってください。')
          if (d.type === 'skip') {
            g.log('スルー')
            announce(r,'第'+g.q+'問　スルー')
            g.close()
          } else {
            check(['yes','no'].includes(d.type) && g.first != null && d.answer === g.first,'解答者が変わりました。')
            const name = r.members.find(v => v.id === g.first).name
            g.judge(d.type === 'yes')
            g.log(name+(d.type === 'yes' ? ' ○' : ' ×'))
            announce(r,'第'+g.q+'問　'+name+'さん　'+(d.type==='yes'?'○ 正解':'× 誤答'))
            sound = d.type
          }
          advanceQuestion(r,now)
        }
      }
    }
    if (d.type==='role' || d.type==='kick') settleHandoff(r,now)
    settleSelection(r,now)
    if (d.type==='wrong' || d.type==='adjust') announce(r,'【司会】'+m.name+'　'+g.history[0].text)
    if (before) {
      r.undo.push(before)
      if (r.undo.length>20) r.undo.shift()
    }
    const winners=g.winners.slice(winnersBefore)
    return {room:r,sound,kicked,draw,won:winners.length>0,winners}
  }
  visibility(sid,hidden) {
    const entry=this.connections.get(sid)
    if (!entry || typeof hidden!=='boolean') return
    const {room,m}=entry
    if (!m.player || !room.game.byId(m.id) || !!m.hidden===hidden) return
    m.hidden=hidden
    return room
  }
  snapshot(r, now = Date.now()) {
    const g = r.game
    const members = r.members.map(({id,name,nickname,mode,player,color,flavor,sid}) => {
      const p = g.byId(id)
      return {id,name,nickname,mode,player,color,flavor,online:!!sid,can:!!sid && player && g.can(id),
        stats:p, total:p && g.c.r === 17 ? g.total(p) : null}
    })
    const handoff=r.handoff && {id:r.handoff.id,key:r.handoff.key,left:Math.max(0,r.handoff.until-now)}
    return {handoff,undoLabel:r.undo.at(-1)?.label,waiting:g.phase==='waiting'?g.startIssue:'',
      previousOrder:g.previousOrder,board:g.boardView(),room:r.id,title:r.name,match:r.match,host:r.host,members,chat:[...r.messages,...r.events].sort((a,b)=>a.id-b.id),
      chooser:g.chooser,targets:g.chooser?targets(r):[],results:g.results,
      roundKey:g.phase==='open' || g.chooser?r.roundKey:null,q:g.q,version:g.version,phase:g.phase,rules:g.c,first:g.first,order:g.order,
      history:g.history,left:g.remaining(now),running:!!g.deadline}
  }
}


