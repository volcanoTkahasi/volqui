import express from 'express'
import { createServer } from 'node:http'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Server } from 'socket.io'
import { Arena } from './rooms.js'

const web = fileURLToPath(new URL('./public/',import.meta.url))
const channel = room => 'quiz:'+room.id

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  const server = createServer(app)
  const io = new Server(server,{maxHttpBufferSize:32768, pingTimeout:15000})
  const arena = new Arena()

  app.get('/health',(_req,res) => res.send('ok'))
  // 公開中の版だけを確認できるよう、RenderのコミットIDを短縮して表示する。
  app.get('/version',(_req,res) => {
    const revision=process.env.RENDER_GIT_COMMIT?.match(/^[a-f0-9]{7,64}$/i)?.[0].slice(0,7) || '開発版'
    res.set('Cache-Control','no-store').send('<!doctype html><html lang="ja"><meta charset="utf-8"><title>ボルクイのバージョン</title><h1>ボルクイ</h1><p>公開バージョン　'+revision+'</p></html>')
  })
  app.get('/room',(_req,res) => res.sendFile('index.html',{root:web}))
  app.use(express.static(web,{maxAge:0}))

  // 同じイベントループ内の押下を先に記録し、全員分の状態生成は一度にまとめる。
  const pending = new Map()
  function queueBuzz(room) {
    if (pending.has(room)) return
    pending.set(room,setImmediate(()=>{
      pending.delete(room)
      const g=room.game
      io.to(channel(room)).emit('state',{patch:'buzz',order:g.order,first:g.first},'buzz')
    }))
  }
  function reportVisibility(room) {
    const sid=room.members.find(v=>v.id===room.host)?.sid
    if (sid) io.to(sid).emit('visibilityReport',room.members
      .filter(v=>v.player && v.sid && v.hidden)
      .map(v=>({id:v.id,hidden:true})))
  }
  function broadcast(room,sound,winners) {
    if (pending.has(room)) {
      clearImmediate(pending.get(room))
      pending.delete(room)
      if (!sound && room.game.phase==='open' && room.game.order.length) sound='buzz'
    }
    io.to(channel(room)).emit('state',arena.snapshot(room),sound ?? null,winners)
    if (room.reportHost!==room.host || room.reportMatch!==room.match || room.visibilityDirty) {
      room.reportHost=room.host
      room.reportMatch=room.match
      room.visibilityDirty=false
      reportVisibility(room)
    }
  }
  const clock = setInterval(() => {
    for (const {room,sound} of arena.tick()) broadcast(room,sound)
  },250)
  clock.unref()
  server.once('close',() => clearInterval(clock))

  io.on('connection',socket => {
    let from = 0, requests = 0
    socket.on('visibility',hidden=>{
      const room=arena.visibility(socket.id,hidden)
      if (room) reportVisibility(room)
    })
    socket.on('command',(data,callback) => {
      const ack = typeof callback === 'function' ? callback : () => {}
      const now = performance.timeOrigin + performance.now()
      if (now-from >= 1000) { from = now; requests = 0 }
      if (++requests > 24) return ack({error:'操作が多すぎます。少し待ってください。'})
      try {
        if (!data || typeof data.type !== 'string') throw Error('操作を指定してください。')
        if (['create','join','resume'].includes(data.type)) {
          const {room,m} = arena.enter(socket.id,data,now)
          socket.join(channel(room))
          ack({room:room.id,me:m.id,token:m.token})
          broadcast(room)
          return
        }
        if (data.type === 'leave') {
          const room = arena.leave(socket.id,now,true)
          if (room) { socket.leave(channel(room)); broadcast(room) }
          ack({ok:true})
          return
        }
        const current = arena.connections.get(socket.id)?.room
        const update=current && arena.updateRoom(current,now)
        if (update) broadcast(current,update.sound)
        // 押下判定の前に非同期の処理を挟まない。受信順のまま配列に追加する。
        const {room,sound,kicked,draw,winners} = arena.act(socket.id,data,now)
        if (kicked) {
          const peer=io.sockets.sockets.get(kicked)
          peer?.leave(channel(room))
          peer?.emit('kicked',room.id)
        }
        if (data.type==='role') room.visibilityDirty=true
        if (data.type==='buzz') queueBuzz(room)
        else if (data.type==='chat') io.to(channel(room)).emit('chatLine',room.messages.at(-1))
        else if (['submitBoard','reveal','mark'].includes(data.type)) {
          io.to(channel(room)).emit('boardState',room.game.boardView(),data.type==='mark'?data.mark:null)
        } else broadcast(room,sound,winners)
        if (draw) io.to(channel(room)).emit('drawResult',draw)
        ack({ok:true})
      } catch (err) {
        ack({retry:err.code==='RESUME_BUSY',error:err.message || '操作できませんでした。'})
      }
    })
    socket.on('disconnect',() => {
      const room = arena.leave(socket.id)
      if (room) broadcast(room)
    })
  })
  return {server,io,arena}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000)
  const {server} = createApp()
  server.listen(port,'0.0.0.0',() => console.log('ボルクイ起動  http://localhost:'+port))
}

