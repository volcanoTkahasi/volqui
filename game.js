import { rules } from './public/rules.js'

export function check(ok, message) {
  if (!ok) throw Error(message)
}
function number(v, min, max, label) {
  const n = Number(v)
  check(Number.isInteger(n) && n >= min && n <= max, label + 'は' + min + '～' + max + 'の整数です。')
  return n
}
export function config(raw = {}) {
  const r = number(raw.r ?? 0, 0, rules.length - 1, 'ルール')
  const [, n, m, l] = rules[r]
  const c = {
    r,
    n: n ? number(raw.n ?? n, 1, r === 7 ? 100 : 9999, 'N') : 0,
    m: m ? number(raw.m ?? m, 1, 9999, 'M') : 0,
    l: l ? number(raw.l ?? l, r === 15 ? 0 : 1, r === 15 ? 100 : 9999, 'L') : 0,
    w: r === 12 ? 1 : number(raw.w ?? 1, 1, 60, '勝ち抜け人数'),
    limit: number(raw.limit ?? 0, 0, 9999, '限定問題数'),
    timerEnabled: r === 3 || raw.timerEnabled === true,
    fewerWrong: raw.fewerWrong !== false,
    seconds: number(raw.seconds ?? 180, 1, 86400, 'タイマー'),
    bonus: [0,1,2,4,5,6,15].includes(r) ? number(raw.bonus ?? 0, 0, 2, '連答') : 0,
    single: raw.single !== false
  }
  if (r === 7 && raw.table != null) {
    check(Array.isArray(raw.table) && raw.table.length === c.n, 'Swedishの表を確認してください。')
    c.table = raw.table.map(x => number(x, 0, 9999, '誤答ペナルティ'))
  }
  return c
}
const alive = p => p && !p.rank && !p.out
const random = (a,b) => a + Math.floor(Math.random() * (b-a+1))

export class Game {
  constructor(settings) {
    this.c = config(settings)
    this.players = []
    this.q = 0
    this.version = 0
    this.phase = 'waiting'
    this.order = []
    this.winners = []
    this.results = {}
    this.history = []
    this.deadline = 0
    this.left = this.c.seconds * 1000
  }
  byId(id) { return this.players.find(p => p.id === id) }
  add(id) {
    const {r,n} = this.c
    const start = r === 8 ? 10 : r === 17 ? 1 : [12,13].includes(r) ? n : 0
    const p = {id, team:Math.floor(this.players.length/5), score:start, correct:0,
      wrong:0, x:0, until:0, combo:0, sets:0, leg:1, part:0, offset:0}
    if (r===17 && this.q) {
      // 途中参加は既存チームを組み替えず、未確定の空き枠から埋める。
      p.team=0
      while (this.team(p).length>=5 || this.team(p).some(v=>v.rank)) p.team++
    }
    this.players.push(p)
    this.roll(p)
  }
  roll(p) {
    const {r,l} = this.c
    if (r === 14) { p.plus = random(1,l); p.minus = random(1,l) }
    if (r === 15) p.odds = random(l,100)
  }
  team(p) { return this.players.filter(x => x.team === p.team) }
  total(p) { return this.team(p).reduce((v,x) => v*x.score,1) }
  log(text) {
    this.history.unshift({q:this.q, text})
    if (this.history.length > 50) this.history.pop()
  }
  remaining(now) { return this.deadline ? Math.max(0, this.deadline-now) : this.left }
  pause(now) { this.left = this.remaining(now); this.deadline = 0 }
  expire(now) {
    if (!this.deadline || now < this.deadline) return false
    this.pause(now)
    if (this.c.r === 3) this.recordResult('time','時間終了')
    this.log('時間終了')
    return true
  }
  timer(action, now) {
    check(this.c.timerEnabled, 'タイマーはオフです。')
    if (action === 'start') {
      if (!this.deadline) this.deadline = now + (this.left || this.c.seconds*1000)
    } else if (action === 'pause') this.pause(now)
    else if (action === 'reset') { this.deadline = 0; this.left = this.c.seconds*1000 }
    else throw Error('タイマー操作が不正です。')
  }
  get startIssue() {
    const {r,w}=this.c, size=this.players.length
    if (!size) return 'プレイヤーの参加を待ってください。'
    if (r===17 && (size<10 || size%5)) return 'AQLは5人ずつ、2チーム以上必要です。'
    if ([12,13].includes(r) && size<=w) return 'ライフ制は勝ち抜け人数より多い参加者が必要です。'
    return ''
  }
  setQuestion(q) {
    const max=this.results.limit ? 9999 : this.c.limit || 9999
    check(this.phase==='open','受付中に問題番号を変更できます。')
    check(Number.isInteger(q) && q>=1 && q<=max,'問題番号は1～'+max+'の整数です。')
    check(q!==this.q,'現在と異なる問題番号を指定してください。')
    // 問題番号の訂正で休みの残り問題数を変えない。
    for (const p of this.players) p.until=p.until>=this.q ? p.until+q-this.q : 0
    this.log('問題番号を第'+q+'問に変更')
    this.q=q
  }
  reset(now,board=false) {
    check(!this.board || this.phase!=='open','ボードの判定を確定してください。')
    check(this.phase !== 'selecting', '相手の選択を待ってください。')
    const {r} = this.c
    if (!this.q) check(!this.startIssue,this.startIssue)
    if (this.phase === 'open') {
      // 同じ問題の再受付では、誤答済み・抽選失敗の人は復帰させない。
      this.order = this.order.filter(x => x.wrong || x.miss)
    } else {
      this.q++
      this.order = []
      for (const p of this.players) this.roll(p)
    }
    if (this.phase !== 'open') this.openedAt = now
    this.phase = 'open'
    this.previousOrder=null
    this.version++
    this.board=this.c.r===19 || board ? {locked:false,answers:new Map()} : null
    if (r === 3 && this.version === 1) this.timer('start',now)
  }
  boardView() {
    if (!this.board) return null
    const {locked,answers}=this.board
    return {locked,rows:Array.from(answers,([id,a])=>a.revealed?{id,text:a.text,mark:a.mark}:{id})}
  }
  boardAction(d) {
    check(this.board && this.phase==='open','ボード受付中ではありません。')
    const b=this.board, a=b.answers.get(d.id)
    if (d.type==='reveal') {
      check(d.id==null || a,'未提出です。')
      b.locked=true
      if (a) a.revealed=true
      else for (const row of b.answers.values()) row.revealed=true
    } else if (d.type==='mark') {
      check(a?.revealed && ['yes','no',null].includes(d.mark),'公開済みの解答を選んでください。')
      a.mark=d.mark
    } else {
      check(d.type==='commit' && b.locked,'先に公開してください。')
      check([...b.answers.values()].every(v=>v.revealed && v.mark),'全ての提出済み解答を公開し、○×を付けてください。')
      // 同時に確定し、公開順や採点順で順位が変わらないようにする。
      const rank=this.winners.length+1
      for (const [id,row] of b.answers) {
        const p=this.byId(id)
        p.combo=0
        if (row.mark==='yes') {
          p.correct++; p.score++
          if (p.score>=this.c.n) { this.win(p); p.rank=rank }
        } else {
          p.wrong++; p.x++
          if (p.x>=this.c.m) p.out=true
        }
      }
      this.close()
    }
  }
  eligible(p) {
    return !!(alive(p) && !p.lock && !p.bench && p.until < this.q)
  }
  can(id) {
    return !this.board && this.phase === 'open'
      && this.eligible(this.byId(id)) && !this.order.some(x => x.id === id)
  }
  buzz(id, version, now) {
    check(version === this.version && this.can(id), '今は押せません。')
    const p = this.byId(id)
    const miss = this.c.r === 15 && random(1,100) > p.odds
    this.previousOrder=null
    this.order.push({id, ms:Math.max(0, now-this.openedAt), miss})
  }
  queue() {
    return this.order.filter(x => !x.wrong && !x.miss && !x.left && this.eligible(this.byId(x.id)))
  }
  get first() { return this.phase === 'open' ? this.queue()[0]?.id ?? null : null }
  disconnect(id) {
    const row = this.order.find(x => x.id === id)
    if (row && this.phase === 'open' && !row.wrong && !row.miss) row.left = true
  }
  win(p) {
    if (!alive(p)) return
    this.winners.push(p.id)
    for (const v of this.c.r === 17 ? this.team(p) : [p]) v.rank = this.winners.length
  }
  recordSurvivors(before) {
    // 勝ち抜け後に1人だけ入っても、対戦相手が来るまで勝ち抜けにはしない。
    if (before<=this.c.w) return
    const remaining=this.players.filter(alive)
    if (remaining.length<=this.c.w) for (const p of remaining) this.win(p)
  }
  recordWins() {
    const {r,w} = this.c
    if (!this.results.win && this.winners.length >= w) {
      this.recordResult('win','勝ち抜け '+w+([17,18].includes(r)?'チーム':'人')+'達成')
    }
  }
  close() {
    this.phase = 'closed'
    this.recordWins()
    if (!this.results.limit && this.c.limit && this.q >= this.c.limit) {
      this.recordResult('limit','限定'+this.c.limit+'問')
      this.log('限定問題数に到達')
    }
  }
  recordResult(key,title) {
    // 集計時点の順位と得点を保存し、以降の得点修正や途中参加と切り離す。
    const ranks = this.ranking()
    const rows = this.players.map(p=>({
      id:p.id, rank:p.rank || ranks.get(p.id), out:!!p.out,
      score:this.c.r===17 ? this.total(p) : p.score, correct:p.correct, wrong:p.wrong, x:p.x
    })).sort((a,b)=>(a.rank || Infinity)-(b.rank || Infinity))
    this.results[key]={q:this.q,title,rows}
  }
  ranking() {
    const ranks = new Map()
    const {r,fewerWrong} = this.c
    const entries = this.players.filter(p=>alive(p) && (r!==17 || this.team(p)[0]===p)).map(p=>{
      const group = r===17 ? this.team(p) : [p]
      const value = r===17 ? this.total(p) : r===0 ? p.correct : p.score
      return {group,value,sets:r===11?p.sets:0,wrong:group.reduce((n,v)=>n+v.wrong,0)}
    })
    const compare = (a,b) => b.sets-a.sets || b.value-a.value || (fewerWrong ? a.wrong-b.wrong : 0)
    entries.sort(compare)
    let rank
    entries.forEach((e,i)=>{
      if (!i || compare(entries[i-1],e)) rank=this.winners.length+i+1
      for (const p of e.group) ranks.set(p.id,rank)
    })
    return ranks
  }
  award(p, other) {
    const {r,n,m,bonus} = this.c
    p.correct++
    for (const v of this.players) if (v !== p) v.combo = 0
    p.combo++
    let gain = 1
    if (bonus && p.combo > 1) { gain++; if (bonus === 1) p.combo = 0 }
    switch (r) {
      case 8: p.score += 10; break
      case 9: p.score = p.correct*(n-p.wrong)+p.offset; break
      case 10: p.score += p.combo; break
      case 12:
        for (const v of this.players) if (alive(v) && v !== p) v.score -= m
        break
      case 13: break // 正解者が相手を選んでからライフを減らす。
      case 14: p.score += p.plus; break
      case 16: p.score += other ? 1 : 2; if (other) other.score++; break
      case 18:
        p.score++
        if (++p.part >= (p.leg <= 3 ? 1 : 2)) { p.leg++; p.part = 0 }
        break
      default: p.score += gain
    }
  }
  penalty(p, other) {
    const {r,n,m,l,table} = this.c
    p.wrong++
    p.combo = 0
    const sw = table?.[p.correct] ?? Math.floor((1+Math.sqrt(1+8*p.correct))/2)
    p.x += r === 7 ? sw : r === 14 ? p.minus : 1
    switch (r) {
      case 1: p.until = this.q+m; break
      case 2: case 3: p.score--; break
      case 4: case 10: p.until = this.q+p.wrong; break
      case 5: p.score = 0; break
      case 6: p.score -= p.wrong; break
      case 8: p.score = Math.floor(p.score/p.wrong); break
      case 9: p.score = p.correct*(n-p.wrong)+p.offset; break
      case 11: if (p.x >= m) p.bench = true; break
      case 12: case 13: p.score -= l; break
      case 16:
        p.score = Math.max(0,p.score-(other ? 1 : 2))
        if (other) other.score = Math.max(0,other.score-2)
        break
      case 17:
        p.score = 1
        if (p.x >= 2) p.lock = true
        for (const v of this.players) {
          if (v.team !== p.team && v.lock) { v.lock = false; v.x = 0 }
        }
        break
      case 18:
        if (p.leg <= 5) p.out = p.wrong >= 4
        else p.until = this.q + this.players.filter(alive).length
        break
    }
  }
  canTarget(id) {
    return this.phase==='selecting' && id!==this.chooser && !!alive(this.byId(id))
  }
  chooseTarget(id) {
    check(this.phase==='selecting','選択は終了しました。')
    if (id!=null) {
      check(this.canTarget(id),'相手を選び直してください。')
      const before=this.players.filter(alive).length
      const target=this.byId(id)
      target.score=Math.max(0,target.score-this.c.m)
      if (!target.score) target.out=true
      this.recordSurvivors(before)
    }
    delete this.chooser
    this.close()
  }
  judge(ok) {
    const {r,n,m} = this.c
    const p = this.byId(this.first)
    check(p, '解答者がいません。')
    const other = this.byId(this.queue()[1]?.id)
    const row = this.order.find(v => v.id === p.id)
    if (ok) {
      this.award(p,other)
      row.correct = true
      if (r===13) {
        this.chooser=p.id
        this.phase='selecting'
        return
      }
    } else { this.penalty(p,other); row.wrong = true }
    const contenders=this.players.filter(alive)
    for (const v of contenders) {
      if (([0,5,7,14,15].includes(r) && v.x >= m) || (r === 6 && v.score <= -m)
          || ([8,12,13].includes(r) && v.score < 1)) v.out = true
      if ([12,13].includes(r)) v.score = Math.max(0,v.score)
      if (r === 17 ? this.total(v) >= n : r === 18 ? v.leg > 10 :
          ![3,11,12,13].includes(r) && v.score >= (r === 9 ? n*n : n)) this.win(v)
    }
    if (r===12 || r===13) this.recordSurvivors(contenders.length)
    const endSet = r === 11 && (p.score >= n || !this.players.some(v => alive(v) && !v.bench))
    if (endSet) {
      if (p.score >= n && ++p.sets === 3) this.win(p)
      for (const v of this.players) { v.score = v.x = v.combo = 0; v.bench = false }
    }
    if (ok || this.c.single || endSet) this.close()
    else this.recordWins()
  }
  adjustWrong(id,delta) {
    const p=this.byId(id)
    const {r,m}=this.c
    // Swedishの誤答欄は累計×を1ずつ修正する。実際の誤答回数は維持する。
    const field=r===7?'x':'wrong'
    check(p && (delta===1 || delta===-1) && p[field]+delta>=0,'誤答数を変更できません。')
    p[field]+=delta
    if ([0,5,15,19].includes(r)) p.x=p.wrong
    if (p.rank) return
    if ([0,5,7,15,19].includes(r)) p.out=p.x>=m
    if (r===18 && p.leg<=5) p.out=p.wrong>=4
    if (p.out) {
      this.disconnect(id)
      if (this.q) this.recordWins()
    }
  }
  adjust(id, delta) {
    const p = this.byId(id)
    check(p && (delta === 1 || delta === -1), '得点を変更できません。')
    p.score += delta
    p.offset += delta
  }
}

