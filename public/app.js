import { rules } from './rules.js'
import { soundFiles } from './sounds.js?v=host1'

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
const pref = {flavor:'',name:'',mode:'voice',color:'#008673',volume:70,key:'Space',delay:0,
  ...store('localStorage','volqui.preferences')}
function save() { store('localStorage','volqui.preferences',pref) }
const excluded=new Set()
let inFlight = null
let state = null, me = null, making = true, busy = false, queued = null, soundContext
let draftKeys, listening = false, baseTime = 0, lastChat = '', noticeTimer, timerActive = false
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

const clips=new Map()
const audioData=new Map(Object.entries(soundFiles).map(([key,name])=>[key,
  fetch('/se/'+name).then(res=>res.ok?res.arrayBuffer():null).catch(()=>null)
]))
const effects={buzz:'早押し',yes:'正解',no:'誤答',answer:'チャット',win:'勝ち抜け',end:'時間終了'}
function showAudioStatus() {
  $('enableSound').hidden=!pref.volume || soundContext?.state==='running'
}
function audio() {
  if (!soundContext || soundContext.state==='closed') {
    try {
      soundContext=new (window.AudioContext || window.webkitAudioContext)()
    } catch {
      $('enableSound').hidden=false
      return
    }
    const ctx=soundContext
    ctx.onstatechange=showAudioStatus
    for (const [key,data] of audioData) {
      clips.set(key,data.then(bytes=>bytes && ctx.decodeAudioData(bytes.slice(0))).catch(()=>null))
    }
  }
  if (soundContext.state!=='running') soundContext.resume().catch(showAudioStatus)
  showAudioStatus()
}
// タッチ操作では指を離した時点で音声の再生が許可される。
for (const event of ['pointerup','keydown','click']) {
  document.addEventListener(event,audio,true)
}
async function tone(type,volume = pref.volume,delay=0) {
  if (!volume || !type) return
  const ctx = soundContext
  if (!ctx || ctx.state!=='running') {
    showAudioStatus()
    return
  }
  const buffer=await clips.get(type)
  if (buffer) {
    const source=ctx.createBufferSource(), gain=ctx.createGain()
    source.buffer=buffer
    gain.gain.value=volume/100
    source.connect(gain).connect(ctx.destination)
    source.start(ctx.currentTime+delay)
    return
  }
  let t = ctx.currentTime
  const notes = {buzz:[880,1175], yes:[784,1047,784,1047], no:[175,131], end:[660,523,392], answer:[1047,1568]}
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
    always?.(!err && !!res && !res.error)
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
    '<p class="sub" id="desc"></p><div id="params"></div>'+
    number('limit','限定問題数（0で無制限）',initial.limit ?? 0,0)+
    '<div id="limitOptions"><small id="limitHint"></small><label>同点時の順位<select id="tie">'+
    options(['×が少ない方が上','同順位'],initial.fewerWrong===false?1:0)+'</select></label></div>'+
    '<div class="row"><label>タイマー<select id="timerEnabled">'+options(['オフ','オン'],initial.timerEnabled && initial.r!==3 ? 1 : 0)+'</select></label>'+
    number('seconds','制限時間（秒）',initial.seconds ?? 180,1,86400)+'</div><small id="raceHint">Time Race はタイマー必須です。</small>'+
    '<details><summary>詳細設定</summary><div id="extra"></div>'+
    '<label>誤答時<select id="single">'+options(['次の人へ（エンドレス）','問題を終了（シングル）'],initial.single===false?0:1)+'</select></label></details>'
  let timerChoice = sel('timerEnabled').value
  function refresh() {
    const r=nval('rule'), race=r===3
    sel('timerEnabled').disabled=race
    sel('timerEnabled').value=race?'1':timerChoice
    sel('raceHint').hidden=!race
    sel('seconds').parentElement.hidden=sel('seconds').disabled=!nval('timerEnabled')
    sel('limitOptions').hidden=!nval('limit')
    const basis=r===0?'正解数':r===17?'チームの積':r===11?'獲得セット数、次に得点':'得点'
    sel('limitHint').textContent='最終問の終了時に、勝ち抜け・失格を除いて'+basis+'で順位を決めます。'
  }
  sel('timerEnabled').onchange=e=>{timerChoice=e.target.value;refresh()}
  sel('limit').oninput=refresh
  function change() {
    refresh()
    const r = nval('rule'), [,n,m,l,desc] = rules[r], c = r===initial.r ? initial : {}
    const life = [12,13].includes(r)
    sel('single').parentElement.hidden=r===19
    sel('desc').textContent = desc
    sel('params').innerHTML = '<div class="row">'+
      (n ? number('n',life?'N 初期ライフ':r===11?'N セット点':r===9?'N 基準値':'N 勝ち抜け値',c.n??n,1,r===7?100:9999) : '')+
      (m ? number('m',life?'M 攻撃力':r===1?'M 休み問題数':r===6?'M 失格点の絶対値':'M 失格値',c.m??m) : '')+
      (l ? number('l',life?'L 自傷ダメージ':r===14?'L 抽選上限':'L 最低確率 (%)',c.l??l,r===15?0:1,r===15?100:9999) : '')+'</div>'
    sel('extra').innerHTML = (![3,12].includes(r)?number('w',[17,18].includes(r)?'勝ち抜けチーム数':'勝ち抜け人数',c.w??1,1,60):'')+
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
    r:nval('rule'),n:nval('n'),m:nval('m'),l:nval('l'),w:nval('w')||1,seconds:nval('timerEnabled')?nval('seconds'):(initial.seconds??180),
    timerEnabled:!!nval('timerEnabled'),fewerWrong:!nval('tie'),
    limit:nval('limit'),bonus:nval('bonus'),single:!!nval('single'),
    table:nval('custom') ? Array.from({length:nval('n')},(_,i)=>nval('sw'+i)) : null
  })
}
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
  if (pref.volume) audio()
  if (!state || state.room!==res.room || me!==res.me) excluded.clear()
  me = res.me
  store('sessionStorage',storageKey(res.room),res.token)
  history.replaceState(null,'',url(res.room))
  $('password').value = ''
  notify('')
}
$('entryForm').onsubmit = e => {
  e.preventDefault()
  if (busy) return
  busy = true
  $('submit').disabled = true
  send({type:making?'create':'join',room:$('roomId').value,title:$('title').value,
    name:$('nickname').value.trim(),password:$('password').value,role:document.querySelector('[name=role]:checked').value,
    flavor:pref.flavor,color:pref.color,mode:pref.mode},joined,
    ()=>{busy=false;$('submit').disabled=false})
}
function clearQueued() { inFlight=null; clearTimeout(queued); queued = null }
function lobby(id) {
  clearQueued()
  state = null; me = null; lastChat = ''
  $('game').hidden = true; $('home').hidden = false
  $('dialog').close()
  if (id) entry(false,id)
  else $('back').onclick()
  document.title = 'ボルクイ ｜ オンライン早押しクイズ'
}
function resume(attempt=0) {
  $('connection').textContent = '● 接続済み'
  const id = getId(),token = id && store('sessionStorage',storageKey(id))
  if (!token) return
  busy = true
  $('submit').disabled = true
  const connection = socket.id
  socket.timeout(8000).emit('command',{type:'resume',room:id,token},(err,res)=>{
    if (res?.retry && attempt<5) {
      setTimeout(()=>{
        if (socket.connected && socket.id===connection) resume(attempt+1)
      },400)
      return
    }
    busy=false; $('submit').disabled=false
    if (!err && res?.me) return joined(res)
    if (socket.connected) {
      lobby(id)
      notify(res?.error || '同じ名前を入力して再入室してください。')
    }
  })
}
if (getId()) entry(false,getId())
let visibilityReport=[]
function ownPlayerChanged(prev,next) {
  return !prev || prev.match!==next.match || !prev.members.find(v=>v.id===me)?.player
}
function shareVisibility() {
  if (socket?.connected && self()?.player && self().stats) socket.emit('visibility',document.hidden)
}
document.addEventListener('visibilitychange',shareVisibility)
const nav=document.querySelector('nav')
nav.insertBefore(document.querySelector('.roomTitle'),nav.lastElementChild)
function cardStatus(v) {
  if (!v.online) return '<span class="signal offline">切断中</span>'
  const report=host() && v.player && v.id!==me && visibilityReport.find(row=>row.id===v.id)
  if (!report) return ''
  return '<span class="signal away">画面非表示</span>'
}
function showReport() {
  const rows=visibilityReport.filter(row=>person(row.id)?.player && person(row.id)?.online && row.id!==me)
  const box=$('awayReport')
  box.hidden=!host() || !rows.length
  box.textContent=box.hidden?'':'画面の非表示　'+rows.map(row=>{
    const v=person(row.id)
    return v.name+'（非表示中）'
  }).join('、')
}
if (socket) {
  let firstState=true
  socket.on('connect',()=>{firstState=true})
  socket.on('kicked',room=>{
    if (state?.room!==room) return
    store('sessionStorage',storageKey(room),null)
    busy=false
    $('submit').disabled=false
    lobby('')
    notify('司会の操作でルームから退出しました。')
  })
  socket.on('victory',afterJudge=>{if(state) tone('win',pref.volume,afterJudge?0.65:0)})
  socket.on('drawResult',showDraw)
  socket.on('visibilityReport',rows=>{
    if (host()) { visibilityReport=rows; showReport(); renderRoster() }
  })
  socket.on('connect',()=>resume())
  socket.on('disconnect',()=>{
    visibilityReport=[]
    if (host()) {showReport();renderRoster()}
    $('connection').textContent = '再接続中…'
    busy=false; $('submit').disabled=false
    clearQueued()
    if (state) { $('push').disabled=true; notify('通信が切れました。再接続を試みます。') }
  })
  socket.on('connect_error',()=>{ $('connection').textContent='接続待ち…' })
  socket.on('chatLine',line=>{
    if (!state) return
    const lines=state.chat
    if (lines.filter(x=>!x.system).length>=60) lines.splice(lines.findIndex(x=>!x.system),1)
    lines.push(line)
    tone('answer')
    renderChat(state)
    renderResponse(state)
  })
  socket.on('boardState',(board,sound)=>{
    if (!state?.board) return
    state.board=board
    if (sound) tone(sound)
    drawBoard()
  })
  socket.on('state',(next,sound)=>{
    if (!me) return
    const prev=state
    const buzz=next.patch==='buzz'
    if (buzz) {
      if (!prev) return
      const pressed=new Set(next.order.map(o=>o.id))
      next={...prev,first:next.first,order:next.order,members:prev.members.map(v=>v.can && pressed.has(v.id)?{...v,can:false}:v)}
    }
    const focus = (prev?.first !== me || prev?.version !== next.version) && next.first === me
    state=next
    if (!host() || !prev || prev.match!==next.match) visibilityReport=[]
    if (ownPlayerChanged(prev,next) || firstState) shareVisibility()
    firstState=false
    if (!self()) return
    if (!prev || prev.version !== state.version || prev.match !== state.match || !self().can) clearQueued()
    if (!prev || self().flavor!==pref.flavor || self().name!==pref.name || self().color!==pref.color || self().mode!==pref.mode) {
      Object.assign(pref,{flavor:self().flavor,name:self().name,mode:self().mode,color:self().color})
      save()
    }
    if (!buzz) baseTime=performance.now()
    timerActive=state.running
    $('home').hidden = true; $('game').hidden = false
    render()
    tone(sound)
    if (prev?.version!==next.version && document.activeElement===$('message') && !$('message').value) $('message').blur()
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
$('switchRole').onclick=()=>command('role',{player:!self().player})
$('invite').onclick = async () => {
  const link = location.origin + url(state.room)
  try { await navigator.clipboard.writeText(link); notify('招待URLをコピーしました。') }
  catch { prompt('招待URLをコピーしてください。',link) }
}
const keyActions={buzz:'早押し',yes:'○ 正解',no:'× 誤答',skip:'スルー',toggleTime:'タイマー開始／停止',rewind:'時間を戻す'}
const defaultKeys={buzz:'Space'}
function keyLabel(code) { return code ? code.replace(/^Key|^Digit/,'') : '未設定' }
function savedKeys() { return {...pref.shortcuts,buzz:pref.key} }
function keyButton(action) {
  return document.querySelector('[data-cmd="'+action+'"]') || $(action)
}
function refreshKeys() {
  document.getElementById("keyError").textContent=''
  for(const b of document.querySelectorAll('[data-bind]')) {
    const action=b.dataset.bind
    b.textContent=listening===action?'キーを押す':keyLabel(draftKeys[action])
    b.classList.toggle('binding',listening===action)
    b.nextElementSibling.disabled=!draftKeys[action]
  }
}
function keyError(message) {
  const b=document.querySelector('.binding')
  if (b) b.parentElement.after(document.getElementById("keyError"))
  document.getElementById("keyError").textContent=message
}
function captureKey(e) {
  e.preventDefault()
  if (e.repeat || e.isComposing) return
  if (e.code==='Escape') { listening=false; refreshKeys(); notify(''); return }
  if (!e.code || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || /^(Shift|Control|Alt|Meta|Tab|CapsLock|F[0-9]+$|Unidentified)/.test(e.code)) {
    keyError('修飾キーやファンクションキーを使わず、単独のキーを押してください。')
    return
  }
  const other=Object.keys(keyActions).find(k=>k!==listening && draftKeys[k]===e.code)
  if (other) { keyError('「'+keyActions[other]+'」に設定済みです。別のキーを押してください。'); return }
  draftKeys[listening]=e.code
  listening=false
  refreshKeys()
  notify('')
}
$('personal').onclick = () => {
  draftKeys=savedKeys()
  listening=false
  modal('個人設定',`<form id="prefs">
    <label>ニックネーム（40文字以内）<input id="pname" value="${esc(self()?.name ?? ($('nickname').value || pref.name))}" ${state?'required':''}></label>
    <label>フレーバーテキスト（任意・60文字以内）<input id="flavor" placeholder="例　地理ならおまかせ！" value="${esc(self()?.flavor ?? pref.flavor)}"></label>
    <small>参加者一覧の名前の下に全員に向けて表示されます。</small>
    <label>プレイヤーカラー<input id="color" type="color" value="${esc(pref.color)}"></label>
    <label>解答方法<select id="mode">${options(['発声解答','チャット解答'],pref.mode==='chat'?1:0)}</select></label>
    <small>発声は別途通話アプリなどを使ってください。</small>
    <fieldset id="bindings"><legend>キーコンフィグ</legend>
      <small>キー欄を選んでから割り当てたいキーを押します。Escで変更を中止できます。</small>
      <div id="keyRows"></div><p id="keyError" class="red" role="alert"></p>
      <button type="button" id="defaultKeys">キーを初期設定に戻す</button>
    </fieldset>
    <label>効果音　<output id="volumeLabel">${pref.volume}%</output>
      <input type="range" id="volume" min="0" max="100" value="${pref.volume}"></label>
    <div class="row" id="previewSounds">${Object.entries(effects).map(([k,label])=>'<button type="button" data-se="'+k+'">'+label+'</button>').join('')}</div>
    ${number('delay','Delay（送信を遅らせる時間・ミリ秒）',pref.delay,0,10000)}
    <small>1000ミリ秒で1秒。0で即時送信します。</small>
    <button class="full green">保存</button></form>`)
  $('keyRows').innerHTML=Object.entries(keyActions).map(([action,label])=>
    (action==='yes'?'<strong>司会用</strong>':'')+
    '<div class="keyRow"><span>'+label+'</span><button type="button" data-bind="'+action+'" aria-label="'+label+'のキーを変更"></button>'+
    '<button type="button" data-clear="'+action+'" aria-label="'+label+'のキーを解除">解除</button></div>').join('')
  refreshKeys()
  $('keyRows').onclick=e=>{
    const {bind,clear}=e.target.dataset
    if (!bind && !clear) return
    listening=bind || false
    if (clear) delete draftKeys[clear]
    refreshKeys()
    notify('')
  }
  $('defaultKeys').onclick=()=>{
    draftKeys={...defaultKeys}; listening=false; refreshKeys(); notify('')
  }
  $('previewSounds').onclick=e=>{ if(e.target.dataset.se) tone(e.target.dataset.se,+$('volume').value) }
  $('volume').oninput = () => { $('volumeLabel').textContent=$('volume').value+'%' }
  $('volume').onchange = () => tone('buzz',Number($('volume').value))
  $('prefs').onsubmit = e => {
    e.preventDefault()
    const data = {flavor:$('flavor').value.trim(),name:$('pname').value.trim(),color:$('color').value,mode:$('mode').value==='1'?'chat':'voice'}
    if ([...data.flavor].length>60) return notify('フレーバーテキストは60文字以内にしてください。')
    if ([...data.name].length>40) return notify('名前は40文字以内にしてください。')
    if (listening) return notify('キーを押すか、Escで変更を中止してください。')
    const {buzz='',...shortcuts}=draftKeys
    const local = {key:buzz,shortcuts,volume:+$('volume').value,delay:+$('delay').value}
    function apply() {
      Object.assign(pref,data,local); save()
      showAudioStatus()
      $('nickname').value=data.name
      $('dialog').close()
      if (state) render()
    }
    if (state) command('profile',data,apply)
    else apply()
  }
}
function press() {
  if (!socket?.connected || !self()?.can || inFlight || queued || $('dialog').open) return
  const current = {...stamp(),roundKey:state.roundKey}
  function submit() {
    queued=null
    if (socket.connected && self()?.can && current.version===state.version && current.match===state.match) {
      inFlight=current
      send({type:'buzz',...current},null,ok=>{
        if(!ok && inFlight===current){inFlight=null;if(self())renderPush()}
      })
      renderPush()
    }
  }
  if (pref.delay) { queued=setTimeout(submit,pref.delay); renderPush() }
  else submit()
}
$('push').onpointerdown = e => { if (e.button===0) press() }
$('push').onclick = e => { if (e.detail===0) press() }
document.addEventListener('keydown',e=>{
  if ($('dialog').open) {
    if (listening) captureKey(e)
    return
  }
  if (!state || !socket?.connected || !e.code || e.isComposing || e.ctrlKey || e.altKey || e.metaKey ||
      e.target.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return
  const keys=savedKeys()
  const action=Object.keys(keyActions).find(k=>keys[k]===e.code)
  if (!action || (action==='buzz' ? !self()?.player : !host())) return
  e.preventDefault()
  if (e.repeat) return
  if (action==='buzz') return press()
  const button=keyButton(action)
  if (!button.hidden && !button.disabled) button.click()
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
  $('push').hidden=!p.player || !!state.board || state.rules.r===19
  $('push').disabled=!p.can || !!inFlight || !!queued || !socket?.connected
  $('pushHint').textContent=queued?'送信待ち…':state.first===me?
    (p.mode==='chat'?'チャットで解答':'発声で解答'):p.can?keyLabel(pref.key)+' ／ '+pref.delay+' ms':playerStatus(p)
}
function playerStatus(v) {
  const p=v.stats, x=state.order.find(o=>o.id===v.id)
  if (!v.online) return '切断中'
  if (!v.player) return '観戦中'
  if (!p) return '次の試合から参加'
  if (p.rank) return p.rank+'位 勝ち抜け'
  if (p.out) return '失格'
  if (p.lock) return 'ロック'
  if (p.bench) return 'セット失格'
  if (state.phase==='finished') return '終了'
  if (x?.wrong) return '誤答済み'
  if (x?.miss) return 'MISS'
  if (p.until && p.until>=state.q) return '休み 残り'+(p.until-state.q+1)+'問'
  if (state.phase!=='open') return '開始待ち'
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
let boardStamp=''
function drawBoard() {
  const s=state,b=s.board,active=s.phase==='open'
  $('board').hidden=!b && s.rules.r!==19
  if ($('board').hidden) { boardStamp='';return }
  const stamp=[s.room,s.match,s.version,me].join('/')
  if (stamp!==boardStamp) { $('boardText').value='';boardStamp=stamp }
  const rows=new Map((b?.rows||[]).map(row=>[row.id,row]))
  const players=s.members.filter(v=>rows.has(v.id) || (v.player && v.online && v.stats && !v.stats.rank && !v.stats.out))
  const canSubmit=active && b && !b.locked && self().player && players.includes(self())
  $('boardState').textContent=s.phase==='finished'?'試合終了':!b?s.waiting:!active?'判定確定':b.locked?'受付終了・採点中':'ボード受付中'
  $('submitted').textContent='提出 '+rows.size+' / '+players.length
  $('boardForm').hidden=!canSubmit
  if (!canSubmit) $('boardText').value=''
  $('submitBoard').textContent=rows.has(me)?'提出済み・書き直して再提出':'提出する'
  $('boardTools').hidden=!host() || !active
  $('cards').innerHTML=players.map(v=>{
    const row=rows.get(v.id),shown=row?.text!=null
    const answer=shown?esc(row.text):row?'提出済み':b?.locked?'未提出':'入力待ち'
    const mark=row?.mark==='yes'?'○':row?.mark==='no'?'×':''
    const controls=!host() || !active || !row?'':shown?
      '<div class="row"><button type="button" class="red" data-mark="yes" aria-pressed="'+(mark==='○')+'">○</button><button type="button" class="blue" data-mark="no" aria-pressed="'+(mark==='×')+'">×</button></div>':
      '<button type="button" data-reveal>個別公開</button>'
    return '<div class="answerCard" data-player="'+v.id+'"><small>'+esc(v.name)+'</small><strong class="'+(shown?'':'muted')+'">'+answer+'</strong><div class="bar"><b class="'+(mark==='○'?'red':'blue')+'">'+mark+'</b>'+controls+'</div></div>'
  }).join('')
  if (!b || !host() || !active) return
  const remaining=b.rows.filter(row=>!row.mark).length
  $('revealAll').hidden=b.locked && !b.rows.some(row=>row.text==null)
  $('revealAll').textContent=b.locked?'残りを一斉公開':rows.size?'一斉公開':'提出なしで締め切る'
  $('commit').disabled=!b.locked || !!remaining
  $('boardHelp').textContent=!b.locked?'最初の公開で全員の受付が終了します。':remaining?'未判定 '+remaining+'件。公開して○×を選んでください。':'未提出は得点変更なし。確定すると全員の得点に反映されます。'
}
$('startRound').onclick=()=>command('reset')
$('startBoard').onclick=()=>command('startBoard')
$('boardForm').onsubmit=e=>{
  e.preventDefault()
  command('submitBoard',{roundKey:state.roundKey,text:$('boardText').value},()=>notify('ボードに提出しました。'))
}
function reveal(id) {
  if (!state.board.locked && !confirm('全員の受付を締め切り、'+(id?'この解答を':'提出済みの解答をすべて')+'公開しますか？')) return
  command('reveal',{id})
}
$('revealAll').onclick=()=>reveal(null)
$('cards').onclick=e=>{
  const button=e.target.closest('button')
  if (!button) return
  const id=Number(button.closest('[data-player]').dataset.player)
  if (button.hasAttribute('data-reveal')) reveal(id)
  else command('mark',{id,mark:button.getAttribute('aria-pressed')==='true'?null:button.dataset.mark})
}
$('commit').onclick=()=>command('commit')
function renderRoster() {
  const all=state.members,players=all.filter(v=>v.stats && (v.id!==state.host || state.phase==='finished')),r=state.rules.r
  const score=v=>r===17?v.total:r===11?v.stats.sets*10000+v.stats.score:v.stats.score
  const final=state.phase==='finished'
  const ranked=players.filter(v=>!v.stats.out && !v.stats.rank)
  if (r===17) players.sort((a,b)=>a.stats.team-b.stats.team)
  if (final && r!==17) players.sort((a,b)=>(a.stats.rank||999)-(b.stats.rank||999) ||
    Number(!!a.stats.out)-Number(!!b.stats.out) || (state.limitReached?a.limitRank-b.limitRank:score(b)-score(a)))
  const passed = players.filter(v=>v.stats.rank).length
  $('rosterTitle').textContent=(final?'試合結果':'参加者')+'　'+players.filter(v=>v.player && v.online).length+'人接続中'
  const editable=host() && !(state.board && state.phase==='open')
  const previous=!state.order.length && state.previousOrder?.length
  const order=previous?state.previousOrder:state.order
  const pressed=new Set()
  const times=new Map(order.map((row,i)=>{
    if (!previous && state.phase==='open' && !row.wrong && !row.left && !row.miss) pressed.add(row.id)
    const seconds=(Math.max(0,row.ms-order[0].ms)/1000).toFixed(4)
    const label=(previous?'前問 ':'')+(i+1)+'位　'+(i?'+':'')+seconds+'秒'
    return [row.id,'<span class="buzzTime'+(previous?' previous':'')+'">'+label+'</span>']
  }))
  const cards=players.map(v=>{
    const p=v.stats
    const team=r===17 && players.find(x=>x.stats.team===p.team)===v?
      '<div class="team">'+(v.limitRank?v.limitRank+'位　':'')+'チーム '+(p.team+1)+'　'+v.total+' pt</div>':''
    const rank=v.limitRank && r!==17 ? v.limitRank+'位　' : final&&!p.rank&&!p.out&&r!==17 ? (1+passed+ranked.filter(x=>score(x)>score(v)).length)+'位　':''
    const status=state.first===v.id?'current':pressed.has(v.id)?'pressed':''
    return team+`<div class="person ${status}" style="--pc:${v.color}">
      <div class="name">${cardStatus(v)}<b>${rank}${esc(v.name)}${v.id===me?'（自分）':''}</b>${badge(v.mode)}
        ${times.get(v.id)||''}
        ${v.flavor?'<small class="flavor">'+esc(v.flavor)+'</small>':''}
        <small>${v.id===state.host?'司会 ／ ':''}${v.online?playerStatus(v):'オフライン'}　○ ${p.correct}　${playerDetail(p)}</small>
      </div>
      <small><span class="wrongEdit">
        ${editable?'<button data-wrong data-delta="-1" data-id="'+v.id+'" aria-label="誤答を1回減らす" '+(!p.wrong?'disabled':'')+'>−</button>':''}
        <b class="blue"><span class="cross">× </span>${p.wrong}</b>
        ${editable?'<button data-wrong data-delta="1" data-id="'+v.id+'" aria-label="誤答を1回増やす">＋</button>':''}
      </span></small>
      <div class="row">${editable?'<button data-delta="-1" data-id="'+v.id+'" aria-label="1点引く">−</button>':''}
        <span class="points">${p.score}</span>
        ${editable?'<button data-delta="1" data-id="'+v.id+'" aria-label="1点足す">＋</button>':''}
      </div></div>`
  })
  const roster=$('roster')
  if (r===17 || !cards.length || roster.children.length!==cards.length || !roster.firstElementChild?.classList.contains('person')) {
    roster.innerHTML=cards.join('') || '<p class="sub">招待URLを参加者に送ってください。</p>'
  } else {
    cards.forEach((html,i)=>{
      if (roster.children[i].cardHTML!==html) roster.children[i].outerHTML=html
    })
  }
  if (r!==17) cards.forEach((html,i)=>{roster.children[i].cardHTML=html})
  const waiting=all.filter(v=>v.player && !v.stats && v.online)
  const watching=all.filter(v=>!v.player && v.online && v.id!==state.host)
  $('watchers').textContent='司会　'+(person(state.host)?.name || '交代待ち')+'　｜　観戦 '+watching.length+'人　'+watching.map(v=>v.name).join('、')+(waiting.length?'　｜　次の試合から参加　'+waiting.map(v=>v.name).join('、'):'')
}
function drawClock() {
  if (!state?.rules.timerEnabled) return
  const ms=state.left-(timerActive?performance.now()-baseTime:0)
  const s=Math.ceil(Math.max(0,ms)/1000)
  const label=String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')
  if ($('clock').textContent!==label) $('clock').textContent=label
}
setInterval(()=>{if(timerActive && state && !document.hidden) drawClock()},250)
function render() {
  const s=state, c=s.rules, open=s.phase==='open', first=person(s.first)
  document.title=s.title+' ｜ ボルクイ'
  $('roomName').textContent=s.title
  const own=self()
  const role=own.player?(own.stats?'プレイヤー':'次の試合から参加'):'観戦'
  $('roomCode').textContent='ルームID　'+s.room+'　／　'+(host()?'司会':role)
  $('switchRole').hidden=host()
  $('switchRole').textContent=own.player?'観戦に移る':'プレイヤーになる'
  showReport()
  if ($('drawList')) refreshDrawList()
  if (!host() && $('management')) $('dialog').close()
  $('question').textContent=s.q?'第 '+s.q+' 問'+(c.limit?' / '+c.limit:''):'待機室'
  if (!s.q && c.limit) $('question').textContent='待機室 ／ 限定'+c.limit+'問'
  $('clock').hidden=$('toggleTime').hidden=$('rewind').hidden=!c.timerEnabled
  $('progress').hidden=!c.limit
  if (c.limit) { $('progress').max=c.limit; $('progress').value=s.q }
  $('info').textContent=([c.n+'○'+c.m+'×',c.n+'○'+c.m+'休'][c.r] || rules[c.r][0])+' ⓘ'
  drawClock()
  const waitingForPlayers=s.phase==='waiting'
  $('status').textContent=waitingForPlayers?'待機中':first?'解答権　／　'+(first.mode==='chat'?'チャット':'発声'):
    s.phase==='finished'?(s.limitReached?'限定'+c.limit+'問終了 ／ 結果発表':'結果発表'):open?'早押し':'司会の操作待ち'
  $('answer').parentElement.classList.toggle('hot',!!first)
  $('answer').textContent=waitingForPlayers?s.waiting:first?.name || (s.phase==='finished'?'試合終了':open?
    (c.r===3 && !s.running?'タイマー停止中':s.members.some(v=>v.can)?'早押し受付中':'解答可能な人がいません'):'開始待ち')
  renderResponse(s)
  $('queue').innerHTML=s.order.map((o,i)=>{
    const v=person(o.id)
    const status=o.miss?'MISS':o.wrong?'×':o.correct?'○':o.left?'切断':''
    return '<span class="'+(o.id===s.first?'lead':'')+'"><b>'+(i+1)+'位</b> '+esc(v.name)+'　'+
      (i?'+'+Math.max(0,o.ms-s.order[0].ms).toFixed(1)+' ms':'')+' '+status+'</span>'
  }).join('') || '<small>押した順番がここに表示されます。</small>'
  renderPush()
  $('manage').hidden=$('hostPanel').hidden=!host()
  if (host()) {
    const boardMode=!!s.board || c.r===19
    $('startRound').hidden=s.phase!=='closed' || !s.board
    $('startRound').textContent=c.r===19?'次のボード':'次は早押し'
    $('undo').disabled=!s.undoLabel
    $('undo').title=s.undoLabel?s.undoLabel+'を取り消す':'取り消せる操作はありません'
    $('editQuestion').disabled=!open
    for (const button of document.querySelectorAll('[data-cmd]')) {
      button.hidden=boardMode
      button.disabled=button.dataset.cmd==='skip'?!open:!first
    }
    $('startBoard').hidden=c.r!==0 || waitingForPlayers || s.phase==='finished' || (open && (!!s.board || !!s.order.length))
    $('startBoard').textContent=open?'この問題をボードにする':'ボードで第'+(s.q+1)+'問を開始'
    $('toggleTime').textContent=s.running?'一時停止':'タイマー開始'
    $('toggleTime').disabled=$('rewind').disabled=waitingForPlayers || s.phase==='finished'
    for (const button of document.querySelectorAll('#hostPanel [data-shortcut]')) delete button.dataset.shortcut
    for (const [action,code] of Object.entries(savedKeys())) {
      if (action==='buzz' || !keyActions[action]) continue
      const button=keyButton(action)
      if (button && code) button.dataset.shortcut=keyLabel(code)
    }
    $('targetWrap').hidden=c.r!==13 || !first
    if (!$('targetWrap').hidden) {
      const prev=$('target').value
      $('target').innerHTML='<option value="">攻撃する相手を選択</option>'+s.members.filter(v=>v.stats && v!==first && !v.stats.out && !v.stats.rank)
        .map(v=>'<option value="'+v.id+'">'+esc(v.name)+'</option>').join('')
      if ([...$('target').options].some(o=>o.value===prev)) $('target').value=prev
    }
  }
  $('queue').hidden=$('answer').parentElement.hidden=!!s.board || c.r===19
  drawBoard()
  renderRoster()
  const answering=first?.id===me && first.mode==='chat'
  $('message').placeholder=answering?'解答を入力':'メッセージ'
  renderChat(s)
}
function renderResponse(s) {
  const first=person(s.first),open=s.phase==='open'
  const last=s.chat.findLast(x=>x.version===s.version && x.answer===s.q && x.sender===s.first && x.match===s.match)
  $('response').textContent=first && last?last.text:!open && s.history.length?s.history[0].text:''
}
function renderChat(s) {
  const key=s.room+'-'+(s.chat.at(-1)?.id||0)
  if (lastChat!==key) {
    const feed=$('feed'), scroll=!lastChat || feed.scrollTop<45
    if (!lastChat) feed.replaceChildren()
    const keep=new Set(s.chat.map(m=>m.id))
    for (const row of Array.from(feed.children)) if (!keep.has(+row.dataset.line)) row.remove()
    const tail=Number(feed.firstElementChild?.dataset.line || 0)
    for (const m of s.chat) {
      if (m.id<=tail) continue
      const html=m.system?'<p class="systemLog"><b>ログ</b>'+esc(m.text)+'</p>':'<p><i class="dot" style="--pc:'+m.color+'"></i><b>'+esc(m.name)+'</b>'+
      (m.answer?'<mark>第'+m.answer+'問 解答</mark> ':'')+esc(m.text)+'</p>'
      feed.insertAdjacentHTML('afterbegin',html)
      const row=feed.firstElementChild
      row.dataset.line=m.id
      const time=document.createElement('time')
      time.textContent=new Date(m.time).toLocaleTimeString('ja-JP',{hour12:false})
      row.querySelector('b').after(time,document.createElement('br'))
    }
    if (scroll) feed.scrollTop=0
    lastChat=key
  }
}
$('roster').onclick = e => {
  const b=e.target.closest('[data-delta]')
  if (b) command(b.hasAttribute('data-wrong')?'wrong':'adjust',{id:+b.dataset.id,delta:+b.dataset.delta})
}
document.querySelectorAll('[data-cmd]').forEach(b=>b.onclick=()=>{
  const type=b.dataset.cmd
  if (type==='yes' && state.rules.r===13 && !$('target').value) return notify('攻撃する相手を選んでください。')
  command(type,{id:+$('target').value})
})
$('toggleTime').onclick=()=>command('timer',{action:state.running?'pause':'start'})
$('rewind').onclick=()=>command('timer',{action:'reset'})
$('newGame').onclick=()=>{
  modal('試合設定','<form id="again"><div id="settings"></div><p>適用すると全員の得点・履歴・Undoを初期化し、接続中のプレイヤーで新しい試合を始めます。</p><button class="green full">設定を適用して開始</button></form>')
  const read=setRules($('settings'),state.rules)
  $('again').onsubmit=e=>{
    e.preventDefault()
    const form=e.target
    const rules=read()
    const submit=form.querySelector('button[type=submit],button.green')
    if (submit.disabled) return
    submit.disabled=true
    send({type:'newGame',...stamp(),rules},()=>$('dialog').close(),()=>{submit.disabled=false})
  }
}
$('info').onclick=()=>{
  const c=state.rules
  modal('ルールと履歴','<h3>'+rules[c.r][0]+'</h3><p>'+rules[c.r][4]+'</p><p>'+
    ['n','m','l'].filter(k=>c[k]||k==='l'&&c.r===15).map(k=>k.toUpperCase()+' = '+c[k]).join('　')+
    '</p><p>'+(c.single?'シングル':'エンドレス')+'　連答 '+['なし','新連答','旧連答'][c.bonus]+'</p><p>タイマー '+(c.timerEnabled?'オン':'オフ')+'　'+(c.limit?'限定'+c.limit+'問 ／ 同点時は'+(c.fewerWrong?'×が少ない方が上':'同順位'):'問題数無制限')+'</p><p><small>早押し・正解・誤答の効果音　<a href="https://otologic.jp/" target="_blank" rel="noopener">OtoLogic</a>　チャット　<a href="https://bigsoundbank.com/" target="_blank" rel="noopener">BigSoundBank</a></small></p><h3>履歴</h3>'+
    state.history.map(h=>'<p>第'+h.q+'問　'+esc(h.text)+'</p>').join(''))
}
$('undo').onclick=()=>{
  if (state.undoLabel) command('undo')
}
$('editQuestion').onclick=()=>{
  const max=state.rules.limit || 9999
  const {version,match}=state
  modal('問題番号を変更',`<form id="changeNumber">
    ${number('currentQ','現在の問題番号',state.q,1,max)}
    <small>得点・押し順・残りの休みはそのままです。${state.rules.limit?'上限は第'+max+'問です。':''}</small>
    <button class="green full">変更する</button></form>`)
  $('currentQ').select()
  $('changeNumber').onsubmit=e=>{
    e.preventDefault()
    command('setQuestion',{q:$('currentQ').valueAsNumber,version,match},()=>$('dialog').close())
  }
}
$('manage').onclick=()=>{
  const rows=state.members.filter(v=>v.id!==me).map(v=>
    '<div class="manageRow"><div><b>'+esc(v.name)+'</b><small>'+(v.player?'プレイヤー':'観戦者')+(v.online?'':'・切断中')+'</small></div><div class="row">'+
    (v.online && (v.player || v.id===1)?'<button data-type="transfer" data-id="'+v.id+'">司会を渡す</button>':'')+
    (v.player && v.stats && state.phase!=='finished' && !(state.board && state.phase==='open') && !v.stats.rank && !v.stats.out?'<button data-type="win" data-id="'+v.id+'">勝ち抜け</button>':'')+
    (v.online?'<button class="red" data-type="kick" data-id="'+v.id+'">キック</button>':'')+'</div></div>')
  modal('参加者管理','<div id="management">'+(rows.join('') || 'ほかの参加者はいません。')+'</div>')
  $('content').onclick=e=>{
    const b=e.target.closest('[data-type]')
    if (!b) return
    const v=person(+b.dataset.id)
    if (!v) return notify('すでに退出しています。')
    const prompt=b.dataset.type==='kick' ? v.name+'さんを退出させますか？ 試合の記録から外れ、Undo履歴も消去されます。' :
      v.name+'さんに「'+b.textContent+'」を適用しますか？'
    if (confirm(prompt)) command(b.dataset.type,{id:v.id},()=>$('dialog').close())
  }
}

function voicePlayers() {
  return state.members.filter(v=>v.player && v.online && v.mode==='voice' && v.stats && !v.stats.out && !v.stats.rank)
}
function refreshDrawList() {
  if (!host()) return $('dialog').close()
  const list=$('drawList'), players=voicePlayers()
  const signature=JSON.stringify(players.map(v=>[v.id,v.name]))
  if (list.dataset.signature===signature) return
  list.dataset.signature=signature
  list.innerHTML=players.map(v=>`<label><input type="checkbox" value="${v.id}" ${excluded.has(v.id)?'':'checked'}>${esc(v.name)}</label>`).join('') ||
    '<small>オンラインの発声解答者がいません。</small>'
  updateDraw()
}
function updateDraw() {
  const ids=voicePlayers().filter(v=>!excluded.has(v.id)).map(v=>v.id)
  const wheel=$('wheel')
  const signature=JSON.stringify(ids)
  if (wheel.dataset.ids!==signature && !$('drawOptions').disabled) {
    for (const animation of wheel.getAnimations()) animation.cancel()
    $('drawWinner').textContent='未抽選'
  }
  wheel.dataset.ids=signature
  const colors=['#087963','#efb344','#4578bc','#ec7862','#603e8c']
  const size=360/Math.max(1,ids.length)
  for (const box of $('drawList').querySelectorAll('input')) {
    const i=ids.indexOf(+box.value)
    box.style.accentColor=i<0?'':colors[i%colors.length]
  }
  wheel.innerHTML=ids.length<=10 ? ids.map((id,i)=>
    `<span style="transform:rotate(${size*(i+0.5)}deg) translateY(-31px) rotate(${-size*(i+0.5)}deg)">${esc(Array.from(person(id).name)[0])}</span>`).join('') : ''
  wheel.style.background=ids.length?'conic-gradient('+ids.map((id,i)=>colors[i%colors.length]+' '+i*size+'deg '+(i+1)*size+'deg').join(',')+')':'#b9c8c5'
  $('spin').textContent=ids.length+'人から抽選'
  $('spin').disabled=!ids.length
}
function showDraw({name,id}) {
  if (!state) return
  const wheel=$('wheel'), result=$('drawWinner')
  if (!wheel) {
    if (!$('dialog').open) notify('ルーレット　'+name+'さん')
    return
  }
  const ids=JSON.parse(wheel.dataset.ids)
  if (!ids.includes(id)) {
    result.textContent=name+'さん'
    $('drawOptions').disabled=false
    return
  }
  const angle=360*5-(ids.indexOf(id)+0.5)*360/Math.max(1,ids.length)
  result.textContent='抽選中…'
  const spin=wheel.animate([{transform:'rotate(0deg)'},{transform:'rotate('+angle+'deg)'}],
    {duration:matchMedia('(prefers-reduced-motion: reduce)').matches?0:1500,easing:'cubic-bezier(.12,.6,.2,1)',fill:'forwards'})
  spin.onfinish=()=>{
    result.textContent=name+'さん'
    if (wheel.isConnected) {
      $('drawOptions').disabled=false
      updateDraw()
    }
  }
}
$('roulette').onclick=()=>{
  modal('発声解答ルーレット',`
    <div class="drawPanel"><div class="wheelBox"><div id="wheel"></div></div>
      <div><small>抽選結果</small><strong id="drawWinner" role="status">未抽選</strong></div>
    </div>
    <fieldset id="drawOptions">
      <div class="bar"><b>抽選に含める人</b><button id="includeAll">全員選択</button></div>
      <small>チェックを外すと除外できます。結果は全員に表示されます。</small>
      <div id="drawList"></div>
      <button class="green full" id="spin"></button>
    </fieldset>`)
  refreshDrawList()
  $('drawList').onchange=e=>{
    const id=+e.target.value
    if (e.target.checked) excluded.delete(id)
    else excluded.add(id)
    updateDraw()
  }
  $('includeAll').onclick=()=>{
    excluded.clear()
    delete $('drawList').dataset.signature
    refreshDrawList()
  }
  $('spin').onclick=()=>{
    const options=$('drawOptions')
    options.disabled=true
    send({type:'draw',...stamp(),ids:JSON.parse($('wheel').dataset.ids)},null,success=>{
      if (!success) options.disabled=false
    })
  }
}
