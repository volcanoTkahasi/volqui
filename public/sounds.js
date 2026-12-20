export const soundFiles = {
  buzz: 'OtoLogic_Button02-3.mp3',
  yes: 'OtoLogic_DingDong01-4.mp3',
  no: 'OtoLogic_Quiz-Buzzer02-1(Mid).mp3',
  answer: 'bigsoundbank_woodblock_A.mp3',
  win: '3R-21.mp3',
  end: 'end.wav'
}

export function effectLevel(type,settings) {
  const value=settings.levels?.[type]
  return Number.isFinite(value) ? Math.min(100,Math.max(0,value)) : type==='win' ? 65 : 100
}

export function playbackVolume(type,settings) {
  return settings.volume*effectLevel(type,settings)/100
}
