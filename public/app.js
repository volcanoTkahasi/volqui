import { rules } from './rules.js'

const $ = id => document.getElementById(id)
const esc = s => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const badge = mode => mode === 'chat' ? '<span class="tag typing">チャット</span>' : '<span class="tag">発声</span>'
const getId = () => new URLSearchParams(location.search).get('id') || ''
const url = id => '/room?id='+encodeURIComponent(id)
const storageKey = id => 'volqui.room.'+id
function store(area,key,value) {
  try {
    if (value === undefined) return JSON.parse(window[area].getItem(key))
    if (value === null) window[area].removeItem(key)
    else window[area].setItem(key,JSON.stringify(value))
  } catch { return null }
}
const pref = {name:'',mode:'voice',color:'#008673',volume:70,key:'Space',delay:0,
  ...store('localStorage','volqui.preferences')}
function save() { store('localStorage','volqui.preferences',pref) }
let state = null, me = null, making = true, busy = false, queued = null, soundContext
let tempKey, listening = false, baseTime = 0, lastChat = '', noticeTimer, timerActive = false
const socket = window.io ? window.io({autoConnect:false}) : null
const person = id => state?.members.find(p => p.id === id)
const self = () => person(me)
const host = () => !!state && state.host === me
const stamp = () => ({version:state?.version, match:state?.match, answer:state?.first})

function notify(s) {
  if ($('dialog').open) { $('dialogError').textContent = s; return }
  clearTimeout(noticeTimer)
  $('notice').hidden = !s
  $('notice').textContent = s
  if (s) noticeTimer = setTimeout(() => { $('notice').hidden = true },7000)
}
function modal(title,html) {
  $('content').onclick = null
  $('dialogTitle').textContent = title
  $('dialogError').textContent = ''
  $('content').innerHTML = html
  $('dialog').showModal()
}
$('close').onclick = () => $('dialog').close()
$('dialog').onclose = () => { listening = false; $('content').replaceChildren() }

function audio() {
  try {
    soundContext ??= new AudioContext()
    if (soundContext.state !== 'running') soundContext.resume().catch(()=>{})
  } catch {}
}
document.addEventListener('pointerdown',audio)
document.addEventListener('keydown',audio)
function tone(type,volume = pref.volume) {
  const ctx = soundContext
  if (!ctx || !volume || !type) return
  let t = ctx.currentTime
  const notes = {buzz:[880,1175], yes:[784,1047,784,1047], no:[175,131], end:[660,523,392], skip:[330]}
  for (const hz of notes[type] || []) {
    const oscillator = ctx.createOscillator(), gain = ctx.createGain()
    oscillator.type = type === 'no' ? 'triangle' : 'sine'
    oscillator.frequency.value = hz
    oscillator.connect(gain).connect(ctx.destination)
    gain.gain.setValueAtTime(0.0018*volume,t)
    gain.gain.exponentialRampToValueAtTime(0.0001,t+0.28)
    oscillator.start(t); oscillator.stop(t+0.3); t += 0.11
  }
}
function send(data,onSuccess,always) {
  if (!socket?.connected) {
    notify('サーバーに接続していません。接続後にもう一度お試しください。')
    always?.()
    return
  }
  socket.timeout(9000).emit('command',data,(err,res) => {
    always?.()
    if (err || !res || res.error) {
      notify(res?.error || '応答がありません。通信状況を確認してください。')
      return
    }
    onSuccess?.(res)
  })
}
function command(type,details = {},callback) { send({type,...stamp(),...details},callback) }

function number(id,label,value,min=1,max=9999) {
  return '<label>'+label+'<input type="number" required min="'+min+'" max="'+max+'" id="'+id+'" value="'+value+'"></label>'
}
function options(items,i) {
  return items.map((s,k) => '<option value="'+k+'" '+(k===i?'selected':'')+'>'+esc(s)+'</option>').join('')
}
function setRules(root,initial = {}) {
  const sel = id => root.querySelector('#'+id)
  const nval = id => Number(sel(id)?.value || 0)
  root.innerHTML = '<label>ルール<select id="rule">'+options(rules.map(x=>x[0]),initial.r ?? 0)+'</select></label>'+
    '<p class="sub" id="desc"></p><div id="params"></div><details><summary>詳細設定</summary>'+
    '<div id="extra"></div><div class="row">'+number('seconds','制限時間（秒）',initial.seconds ?? 180,1,86400)+
    number('limit','問題数（0で無制限）',initial.limit ?? 0,0)+'</div>'+
    '<label>誤答時<select id="single">'+options(['次の人へ（エンドレス）','問題を終了（シングル）'],initial.single?1:0)+'</select></label></details>'
  function change() {
    const r = nval('rule'), [,n,m,l,desc] = rules[r], c = r===initial.r ? initial : {}
    const life = [12,13].includes(r)
    sel('desc').textContent = desc
    sel('params').innerHTML = '<div class="row">'+
      (n ? number('n',life?'N 初期ライフ':r===11?'N セット点':r===9?'N 基準値':'N 勝ち抜け値',c.n??n,1,r===7?100:9999) : '')+
      (m ? number('m',life?'M 攻撃力':r===1?'M 休み問題数':r===6?'M 失格点の絶対値':'M 失格値',c.m??m) : '')+
      (l ? number('l',life?'L 自傷ダメージ':r===14?'L 抽選上限':'L 最低確率 (%)',c.l??l,r===15?0:1,r===15?100:9999) : '')+'</div>'
    sel('extra').innerHTML = (![3,12].includes(r)?number('w',r>=17?'勝ち抜けチーム数':'勝ち抜け人数',c.w??1,1,60):'')+
      ([0,1,2,4,5,6,15].includes(r)?'<label>連答ボーナス<select id="bonus">'+options(['なし','新連答','旧連答'],c.bonus||0)+'</select></label>':'')+
      (r===7?'<label>誤答ペナルティ<select id="custom">'+options(['自動計算','下の表で指定'],c.table?1:0)+'</select></label><div id="table"></div>':'')
    if (r===7) {
      function table() {
        sel('table').innerHTML = nval('custom') ? Array.from({length:Math.max(0,Math.min(100,nval('n')))},(_,i)=>
          number('sw'+i,i+'正解時の×',c.table?.[i] ?? Math.floor((1+Math.sqrt(1+8*i))/2),0)).join('') : ''
      }
      sel('custom').onchange = sel('n').onchange = table
      table()
    }
  }
  sel('rule').onchange = change
  change()
  return () => ({
    r:nval('rule'),n:nval('n'),m:nval('m'),l:nval('l'),w:nval('w')||1,seconds:nval('seconds'),
    limit:nval('limit'),bonus:nval('bonus'),single:!!nval('single'),
    table:nval('custom') ? Array.from({length:nval('n')},(_,i)=>nval('sw'+i)) : null
  })
}
let readRules
function entry(make,id='') {
  making = make
  $('top').hidden = true
  $('entryForm').hidden = false
  $('entryTitle').textContent = make ? 'ルームを作る' : 'ルームに入る'
  $('titleField').hidden = !make
  $('title').required = make
  $('roomId').required = !make
  $('roomId').placeholder = make ? '例　quiz-214' : '受け取ったIDを入力'
  $('roomId').value = id
  $('nickname').value = pref.name
  $('password').value = ''
  $('hint').hidden = !make
  $('role').hidden = make
  $('submit').textContent = make ? '作成して司会になる' : '入室する'
  $('ruleFields').replaceChildren()
  if (make) readRules = setRules($('ruleFields'))
}
$('make').onclick = () => entry(true)
$('enter').onclick = () => entry(false)
$('back').onclick = () => {
  if (busy) return
  history.replaceState(null,'','/')
  $('top').hidden = false
  $('entryForm').hidden = true
  notify('')
}
function joined(res) {
  me = res.me
  store('sessionStorage',storageKey(res.room),res.token)
  history.replaceState(null,'',url(res.room))
  $('password').value = ''
  $('ruleFields').replaceChildren()
  notify('')
}
$('entryForm').onsubmit = e => {
  e.preventDefault()
  if (busy) return
  busy = true
  $('submit').disabled = true
  send({type:making?'create':'join',room:$('roomId').value,title:$('title').value,
    name:$('nickname').value.trim(),password:$('password').value,role:document.querySelector('[name=role]:checked').value,
    color:pref.color,mode:pref.mode,rules:making ? readRules() : undefined},joined,
    ()=>{busy=false;$('submit').disabled=false})
}
function clearQueued() { clearTimeout(queued); queued = null }
function lobby(id) {
  clearQueued()
  state = null; me = null; lastChat = ''
  $('game').hidden = true; $('home').hidden = false
  $('dialog').close()
  if (id) entry(false,id)
  else $('back').onclick()
  document.title = 'ボルクイ ｜ オンライン早押しクイズ'
}
function resume() {
  $('connection').textContent = '● 接続済み'
  const id = getId(),token = id && store('sessionStorage',storageKey(id))
  if (!token) return
  busy = true
  $('submit').disabled = true
  let ok = false
  socket.timeout(8000).emit('command',{type:'resume',room:id,token},(err,res)=>{
    busy=false; $('submit').disabled=false
    if (!err && res?.me) { ok=true; joined(res) }
    if (!ok && socket.connected) {
      lobby(id)
      notify(res?.error || '同じ名前を入力して再入室してください。')
    }
  })
}
if (getId()) entry(false,getId())
if (socket) {
  socket.on('connect',resume)
  socket.on('disconnect',()=>{
    $('connection').textContent = '再接続中…'
    clearQueued()
    if (state) { $('push').disabled=true; notify('通信が切れました。再接続を試みます。') }
  })
  socket.on('connect_error',()=>{ $('connection').textContent='接続待ち…' })
  socket.on('state',(next,sound)=>{
    if (!me) return
    const prev=state
    const focus = (prev?.first !== me || prev?.version !== next.version) && next.first === me
    state=next
    if (!self()) return
    if (!prev || prev.version !== state.version || prev.match !== state.match || !self().can) clearQueued()
    if (!prev || self().name!==pref.name || self().color!==pref.color || self().mode!==pref.mode) {
      Object.assign(pref,{name:self().name,mode:self().mode,color:self().color})
      save()
    }
    baseTime=performance.now()
    timerActive=state.running
    $('home').hidden = true; $('game').hidden = false
    render()
    tone(sound)
    if (focus && self().mode==='chat' && !$('dialog').open) $('message').focus()
  })
  socket.connect()
} else {
  $('connection').textContent='未接続'
  notify('サーバー経由で開いてください。npm start の後に http://localhost:3000 にアクセスします。')
}
$('leave').onclick = () => {
  if (!state || !confirm('ルームから退出しますか？')) return
  const id=state.room
  command('leave',{},()=>{if(me!==1) store('sessionStorage',storageKey(id),null);lobby('')})
}
$('invite').onclick = async () => {
  const link = location.origin + url(state.room)
  try { await navigator.clipboard.writeText(link); notify('招待URLをコピーしました。') }
  catch { prompt('招待URLをコピーしてください。',link) }
}
function keyLabel(code) { return code.replace(/^Key|^Digit/,'') }
$('personal').onclick = () => {
  tempKey = pref.key
  modal('個人設定',`<form id="prefs">
    <label>ニックネーム（40文字以内）<input id="pname" value="${esc(self()?.name ?? ($('nickname').value || pref.name))}" ${state?'required':''}></label>
    <label>プレイヤーカラー<input id="color" type="color" value="${esc(pref.color)}"></label>
    <label>解答方法<select id="mode">${options(['発声解答','チャット解答'],pref.mode==='chat'?1:0)}</select></label>
    <small>発声は別途通話アプリなどを使ってください。</small>
    <button class="full" type="button" id="key">早押しキー　${esc(keyLabel(tempKey))}　変更</button>
    <label>効果音　<output id="volumeLabel">${pref.volume}%</output>
      <input type="range" id="volume" min="0" max="100" value="${pref.volume}"></label>
    ${number('delay','Delay（送信を遅らせる時間・ミリ秒）',pref.delay,0,10000)}
    <small>1000ミリ秒で1秒。0で即時送信します。</small>
    <button class="full green">保存</button></form>`)
  $('key').onclick = () => { listening=true; $('key').textContent='設定するキーを押してください' }
  $('volume').oninput = () => { $('volumeLabel').textContent=$('volume').value+'%' }
  $('volume').onchange = () => tone('buzz',Number($('volume').value))
  $('prefs').onsubmit = e => {
    e.preventDefault()
    const data = {name:$('pname').value.trim(),color:$('color').value,mode:$('mode').value==='1'?'chat':'voice'}
    if ([...data.name].length>40) return notify('名前は40文字以内にしてください。')
    const local = {key:tempKey,volume:+$('volume').value,delay:+$('delay').value}
    function apply() {
      Object.assign(pref,data,local); save()
      $('nickname').value=data.name
      $('dialog').close()
      if (state) render()
    }
    if (state) command('profile',data,apply)
    else apply()
  }
}
function press() {
  if (!socket?.connected || !self()?.can || queued || $('dialog').open) return
  const current = stamp()
  function submit() {
    queued=null
    if (socket.connected && self()?.can && current.version===state.version && current.match===state.match) {
      send({type:'buzz',...current})
    }
  }
  if (pref.delay) { queued=setTimeout(submit,pref.delay); renderPush() }
  else submit()
}
$('push').onpointerdown = e => { if (e.button===0) press() }
$('push').onclick = e => { if (e.detail===0) press() }
document.addEventListener('keydown',e=>{
  if ($('dialog').open) {
    if (listening && e.code!=='Escape') {
      e.preventDefault()
      if (!e.code || e.repeat || e.altKey || e.ctrlKey || e.metaKey || /^(Shift|Control|Alt|Meta|Tab|F\d+$)/.test(e.code)) return
      tempKey=e.code; listening=false; $('key').textContent='早押しキー　'+keyLabel(tempKey)+'　変更'
    }
    return
  }
  if (!state || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return
  if (e.code===pref.key && self()?.player) { e.preventDefault(); if (!e.repeat) press() }
})
$('chatForm').onsubmit = e => {
  e.preventDefault()
  const text=$('message').value
  if (!text.trim()) return
  command('chat',{text},()=>{
    if ($('message').value===text) { $('message').value=''; $('message').blur() }
  })
}


function renderPush() {
  const p=self()
  $('push').hidden=!p.player
  $('push').disabled=!p.can || !!queued || !socket?.connected
  $('pushHint').textContent=queued?'送信待ち…':state.first===me?
    (p.mode==='chat'?'チャットで解答':'発声で解答'):p.can?keyLabel(pref.key)+' ／ '+pref.delay+' ms':playerStatus(p)
}
function playerStatus(v) {
  const p=v.stats, x=state.order.find(o=>o.id===v.id)
  if (!v.online) return '切断中'
  if (!p) return '観戦'
  if (p.rank) return p.rank+'位 勝ち抜け'
  if (p.out) return '失格'
  if (p.lock) return 'ロック'
  if (p.bench) return 'セット失格'
  if (state.phase==='finished') return '終了'
  if (x?.wrong) return '誤答済み'
  if (x?.miss) return 'MISS'
  if (p.until && p.until>=state.q) return '休み 残り'+(p.until-state.q+1)+'問'
  if (state.phase!=='open') return 'リセット待ち'
  if (v.id===state.first) return '解答中'
  if (x) return x.left?'次問待ち':'順番待ち'
  return v.can?'受付中':'待機中'
}
function playerDetail(p) {
  switch (state.rules.r) {
    case 7: case 14: return '累計 '+p.x+'×'+(state.rules.r===14?'　今回 ＋'+p.plus+' / ×'+p.minus:'')
    case 9: return p.correct+' × '+(state.rules.n-p.wrong)
    case 10: return p.combo+'連答'
    case 11: return p.sets+'セット ／ セット内 '+p.x+'×'
    case 12: case 13: return '♥'.repeat(Math.min(12,Math.max(0,p.score)))
    case 15: return '解答権 '+p.odds+'%'
    case 17: return 'ロック判定 '+p.x+'×'
    case 18: return p.leg>10?'ゴール':p.leg+'区 '+p.part+'/'+(p.leg<=3?1:2)
    default: return state.rules.bonus && p.combo?'連答権':''
  }
}
function renderRoster() {
  const all=state.members,players=all.filter(v=>v.player),r=state.rules.r
  const score=v=>r===17?v.total:r===11?v.stats.sets*10000+v.stats.score:v.stats.score
  const final=state.phase==='finished'
  const ranked=players.filter(v=>!v.stats.out && !v.stats.rank)
  if (final && r!==17) players.sort((a,b)=>(a.stats.rank||999)-(b.stats.rank||999) ||
    Number(!!a.stats.out)-Number(!!b.stats.out) || score(b)-score(a))
  const passed = players.filter(v=>v.stats.rank).length
  $('rosterTitle').textContent=(final?'試合結果':'参加者')+'　'+players.filter(v=>v.online).length+'人接続中'
  $('roster').innerHTML=players.map(v=>{
    const p=v.stats
    const team=r===17 && players.find(x=>x.stats.team===p.team)===v?
      '<div class="team">チーム '+(p.team+1)+'　'+v.total+' pt</div>':''
    const rank=final&&!p.rank&&!p.out&&r!==17 ? (1+passed+ranked.filter(x=>score(x)>score(v)).length)+'位　':''
    return team+`<div class="person ${state.first===v.id?'current':''}" style="--pc:${v.color}">
      <div class="name"><b>${rank}${esc(v.name)}${v.id===me?'（自分）':''}</b>${badge(v.mode)}
        <small>${v.id===state.host?'司会兼任 ／ ':''}${playerStatus(v)}　${playerDetail(p)}</small>
      </div>
      <small><b class="red">○ ${p.correct}</b>　<b class="blue">× ${p.wrong}</b></small>
      <div class="row">${host()?'<button data-delta="-1" data-id="'+v.id+'" aria-label="1点引く">−</button>':''}
        <span class="points">${p.score}</span>
        ${host()?'<button data-delta="1" data-id="'+v.id+'" aria-label="1点足す">＋</button>':''}
      </div></div>`
  }).join('') || '<p class="sub">招待URLを参加者に送ってください。</p>'
  const watching=all.filter(v=>!v.player && v.online && v.id!==state.host)
  $('watchers').textContent='司会　'+(person(state.host)?.name || '交代待ち')+'　｜　観戦 '+watching.length+'人　'+watching.map(v=>v.name).join('、')
}
function drawClock() {
  if (!state) return
  const ms=state.left-(timerActive?performance.now()-baseTime:0)
  const s=Math.ceil(Math.max(0,ms)/1000)
  $('clock').textContent=String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')
}
setInterval(drawClock,200)
function render() {
  const s=state, c=s.rules, open=s.phase==='open', first=person(s.first)
  document.title=s.title+' ｜ ボルクイ'
  $('roomName').textContent=s.title
  $('roomCode').textContent='ルームID　'+s.room+'　／　'+(host()?'司会':self().player?'プレイヤー':'観戦')
  $('question').textContent=s.q?'第 '+s.q+' 問'+(c.limit?' / '+c.limit:''):'待機室'
  $('progress').hidden=!c.limit
  if (c.limit) { $('progress').max=c.limit; $('progress').value=s.q }
  $('info').textContent=([c.n+'○'+c.m+'×',c.n+'○'+c.m+'休'][c.r] || rules[c.r][0])+' ⓘ'
  drawClock()
  $('status').textContent=first?'解答権　／　'+(first.mode==='chat'?'チャット':'発声'):
    s.phase==='finished'?'結果発表':open?'早押し':'司会の操作待ち'
  $('answer').parentElement.classList.toggle('hot',!!first)
  $('answer').textContent=first?.name || (s.phase==='finished'?'試合終了':open?
    (s.members.some(v=>v.can)?'早押し受付中':'解答可能な人がいません'):'リセット待ち')
  const last=s.chat.findLast(x=>x.answer===s.q && x.sender===s.first && x.match===s.match)
  $('response').textContent=first && last?last.text:!open && s.history.length?s.history[0].text:''
  $('queue').innerHTML=s.order.map((o,i)=>{
    const v=person(o.id)
    const status=o.miss?'MISS':o.wrong?'×':o.correct?'○':o.left?'切断':''
    return '<span class="'+(o.id===s.first?'lead':'')+'"><b>'+(i+1)+'位</b> '+esc(v.name)+'　'+
      (i?'+'+Math.max(0,o.ms-s.order[0].ms)+' ms':'')+' '+status+'</span>'
  }).join('') || '<small>押した順番がここに表示されます。</small>'
  renderPush()
  $('manage').hidden=$('hostPanel').hidden=!host()
  if (host()) {
    document.querySelectorAll('[data-cmd]').forEach(b=>{
      b.disabled=b.dataset.cmd==='reset'?s.phase==='finished':b.dataset.cmd==='skip'?!open:!first
    })
    $('toggleTime').textContent=s.running?'一時停止':'タイマー開始'
    $('toggleTime').disabled=$('rewind').disabled=s.phase==='finished'
    $('targetWrap').hidden=c.r!==13 || !first
    if (!$('targetWrap').hidden) {
      const prev=$('target').value
      $('target').innerHTML='<option value="">攻撃する相手を選択</option>'+s.members.filter(v=>v.player && v!==first && !v.stats.out && !v.stats.rank)
        .map(v=>'<option value="'+v.id+'">'+esc(v.name)+'</option>').join('')
      if ([...$('target').options].some(o=>o.value===prev)) $('target').value=prev
    }
  }
  renderRoster()
  const answering=first?.id===me && first.mode==='chat'
  $('message').placeholder=answering?'解答を入力':'メッセージ'
  const key=s.room+'-'+(s.chat.at(-1)?.id||0)
  if (lastChat!==key) {
    const feed=$('feed'), scroll=!lastChat || feed.scrollHeight-feed.scrollTop-feed.clientHeight<70
    feed.innerHTML=s.chat.map(m=>'<p><i class="dot" style="--pc:'+m.color+'"></i><b>'+esc(m.name)+'</b>'+
      (m.answer?'<mark>第'+m.answer+'問 解答</mark> ':'')+esc(m.text)+'</p>').join('') || '<small>全員にメッセージを送れます。</small>'
    if (scroll) feed.scrollTop=feed.scrollHeight
    lastChat=key
  }
}
$('roster').onclick = e => {
  const b=e.target.closest('[data-delta]')
  if (b) command('adjust',{id:+b.dataset.id,delta:+b.dataset.delta})
}
document.querySelectorAll('[data-cmd]').forEach(b=>b.onclick=()=>{
  const type=b.dataset.cmd
  if (type==='yes' && state.rules.r===13 && !$('target').value) return notify('攻撃する相手を選んでください。')
  if (type==='reset' && state.phase==='open' && state.order.length &&
      !confirm('同じ問題で押し順を取り直しますか？ 誤答済みの人は引き続き押せません。')) return
  command(type,{id:+$('target').value})
})
$('toggleTime').onclick=()=>command('timer',{action:state.running?'pause':'start'})
$('rewind').onclick=()=>command('timer',{action:'reset'})
$('newGame').onclick=()=>{
  modal('試合設定','<form id="again"><div id="settings"></div><p>開始すると全員の得点・履歴を初期化し、切断中の選手を除外します。</p><button class="green full">新しい試合を準備</button></form>')
  const read=setRules($('settings'),state.rules)
  $('again').onsubmit=e=>{
    e.preventDefault()
    if (confirm('現在の試合を終了し、全員の得点を初期化しますか？')) command('newGame',{rules:read()},()=>$('dialog').close())
  }
}
$('info').onclick=()=>{
  const c=state.rules
  modal('ルールと履歴','<h3>'+rules[c.r][0]+'</h3><p>'+rules[c.r][4]+'</p><p>'+
    ['n','m','l'].filter(k=>c[k]||k==='l'&&c.r===15).map(k=>k.toUpperCase()+' = '+c[k]).join('　')+
    '</p><p>'+(c.single?'シングル':'エンドレス')+'　連答 '+['なし','新連答','旧連答'][c.bonus]+'</p><h3>履歴</h3>'+
    state.history.map(h=>'<p>第'+h.q+'問　'+esc(h.text)+'</p>').join(''))
}
$('manage').onclick=()=>{
  modal('司会交代・手動勝ち抜け',state.members.filter(v=>v.player||v.id===1).map(v=>
    '<div class="bar"><b>'+esc(v.name)+'</b>'+
    (v.online && v.id!==me?'<button data-type="transfer" data-id="'+v.id+'">司会を渡す</button>':'')+
    (v.player && !v.stats.rank && !v.stats.out?'<button data-type="win" data-id="'+v.id+'">勝ち抜け</button>':'')+'</div>').join(''))
  $('content').onclick=e=>{
    const b=e.target.closest('[data-type]')
    if (b && confirm(person(+b.dataset.id).name+' に「'+b.textContent+'」を適用しますか？')) {
      command(b.dataset.type,{id:+b.dataset.id},()=>$('dialog').close())
    }
  }
}

