import { randomBytes, createHmac } from 'node:crypto'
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
function profile(data) {
  const name = text(data.name,40,'ニックネーム')
  const color = /^#[a-fA-F0-9]{6}$/.test(String(data.color)) ? String(data.color) : '#008673'
  return {name,color,mode:data.mode === 'chat' ? 'chat' : 'voice'}
}
function elect(r,now) {
  if (r.host != null || now < r.electAt) return false
  const m = r.members.find(v => v.sid && v.player)
  if (!m) return false
  r.host = m.id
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
        game:new Game(d.rules), messages:[], counter:0, match:1
      }
    }
    check(room,'ルームがありません。IDを確認してください。休止・再起動で終了した可能性もあります。')
    let m
    if (d.type === 'resume') {
      m = room.members.find(v => v.token === d.token)
      check(m && !m.sid,'再接続できません。名前とパスワードで再入室してください。')
    } else {
      check(room.password === sign(id,pass),'パスワードが違います。')
      const info = profile(d)
      const player = !making && d.role !== 'watch'
      m = room.members.find(v => v.name === info.name)
      if (m) {
        check(!m.sid,'この名前は入室中です。')
        check(m.id !== 1,'作成者の名前は予約されています。作成時のタブで再接続してください。')
        check(m.player === player,'前回と同じ参加区分を選択してください。別の区分には別名が必要です。')
        Object.assign(m,info)
      } else {
        check(room.members.length < 100,'ルームが満員です。')
        if (player) {
          check(room.game.players.length < 60,'プレイヤーは60人までです。')
          check(!room.game.q || ![12,13,17,18].includes(room.game.c.r),'このルールは試合中の新規参加ができません。観戦を選んでください。')
          check(room.game.phase !== 'finished','試合終了後は観戦を選んでください。')
        }
        m = {id:room.nextId++, ...info, player, sid:null}
        room.members.push(m)
        if (player) room.game.add(m.id)
      }
      m.token = ticket()
    }
    m.sid = sid
    if (making || (room.host == null && (room.lastHost === m.id || m.id === 1))) room.host = m.id
    room.emptyAt = null
    elect(room,now)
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
    r.game.disconnect(m.id)
    if (r.host === m.id) {
      r.lastHost = m.id
      r.host = null
      r.electAt = now + (explicit ? 0 : 10000)
    }
    if (!r.members.some(v => v.sid)) r.emptyAt = now
    elect(r,now)
    return r
  }
  tick(now = Date.now()) {
    const changed = []
    for (const r of this.rooms.values()) {
      if (r.emptyAt != null && now-r.emptyAt >= EMPTY_MS) {
        this.rooms.delete(r.id)
        continue
      }
      const ended = r.game.expire(now)
      if (elect(r,now) || ended) changed.push({room:r,sound:ended ? 'end' : null})
    }
    return changed
  }
  act(sid,d,now = Date.now()) {
    const entry = this.connections.get(sid)
    check(entry,'入室してください。')
    const {room:r,m} = entry
    const g = r.game
    const target = r.members.find(v => v.id === d.id)
    let sound
    if (d.type === 'profile') {
      const info = profile(d)
      check(!r.members.some(v => v !== m && v.name === info.name),'その名前はすでに使われています。')
      Object.assign(m,info)
    } else if (d.type === 'chat') {
      const msg = text(d.text,300,'チャット')
      const answer = m.mode === 'chat' && m.id === g.first && d.version === g.version && d.match === r.match
      r.messages.push({id:++r.counter,name:m.name,color:m.color,text:msg,answer:answer ? g.q : 0,
        match:r.match,sender:m.id})
      if (r.messages.length > 60) r.messages.shift()
    } else if (d.type === 'buzz') {
      check(m.player && d.match === r.match,'この試合では押せません。')
      g.buzz(m.id,d.version,now)
      sound = 'buzz'
    } else {
      check(m.id === r.host,'司会者だけが操作できます。')
      check(d.match === r.match,'試合が変わりました。')
      if (d.type === 'transfer') {
        check(target?.sid && target !== m && (target.player || target.id === 1),'オンラインのプレイヤーか作成者を選んでください。')
        r.host = target.id
        g.log(target.name+' に司会を交代')
      } else if (d.type === 'newGame') {
        const next = new Game(d.rules)
        r.members = r.members.filter(v => v.sid || v.id === 1)
        for (const v of r.members) if (v.player) next.add(v.id)
        r.game = next
        r.match++
      } else if (d.type === 'timer') {
        g.timer(d.action,now)
      } else if (d.type === 'adjust') {
        g.adjust(d.id,d.delta)
        g.log(target.name+' の得点を手動変更 '+(d.delta > 0 ? '+1' : '−1'))
      } else if (d.type === 'win') {
        const p = g.byId(d.id)
        check(p && !p.rank && !p.out && g.phase !== 'finished','勝ち抜けにできません。')
        g.win(p)
        g.finish(now)
        g.log(target.name+' 手動勝ち抜け')
      } else {
        check(g.version === d.version,'問題が変わりました。')
        if (d.type === 'reset') {
          check(r.members.some(v => v.player && v.sid),'参加者を待ってください。')
          g.reset(now)
        } else {
          check(g.phase === 'open','先にリセットを押してください。')
          if (d.type === 'skip') {
            g.log('スルー')
            g.close(now)
            sound = 'skip'
          } else {
            check(['yes','no'].includes(d.type) && g.first != null && d.answer === g.first,'解答者が変わりました。')
            const name = r.members.find(v => v.id === g.first).name
            g.judge(d.type === 'yes',d.id,now)
            g.log(name+(d.type === 'yes' ? ' ○' : ' ×'))
            sound = d.type
          }
        }
      }
    }
    return {room:r,sound}
  }
  snapshot(r, now = Date.now()) {
    const g = r.game
    const members = r.members.map(({id,name,mode,player,color,sid}) => {
      const p = g.byId(id)
      return {id,name,mode,player,color,online:!!sid,can:!!sid && g.can(id),
        stats:p, total:p && g.c.r === 17 ? g.total(p) : null}
    })
    return {room:r.id,title:r.name,match:r.match,host:r.host,members,chat:r.messages,
      q:g.q,version:g.version,phase:g.phase,rules:g.c,first:g.first,order:g.order,
      history:g.history,left:g.remaining(now),running:!!g.deadline}
  }
}

