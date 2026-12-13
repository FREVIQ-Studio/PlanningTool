import { invoke } from '@tauri-apps/api/core'

export type StudioContext = {
  generate(request: { task: string; prompt: string; signal?: AbortSignal }): Promise<string>
  openSource(ref: { docId: string; revision?: string; blockId?: string }): void
  notify(message: string): void
  providerLabel?: string
  canEdit?: boolean
  reportDirty?(dirty:boolean):void
}
export type Kind = 'speech' | 'sd' | 'image'
export const defaults = {
  speech: ['http://127.0.0.1:8000/v1/audio/transcriptions', 'whisper-1'],
  sd: ['http://127.0.0.1:7860/sdapi/v1/txt2img', ''],
  image: ['https://api.openai.com/v1/images/generations', 'gpt-image-1'],
}
export function destination(endpoint: string, kind: Kind) {
  const u = new URL(endpoint)
  const path = { speech: '/audio/transcriptions', sd: '/sdapi/v1/txt2img', image: '/images/generations' }[
    kind
  ]
  if (
    !(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(u.hostname))) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !u.pathname.endsWith(path)
  )
    throw Error('주소 오류')
  return u.href
}
export function picture(raw: string) {
  const data = atob(raw)
  const type = data.startsWith('\x89PNG\r\n\x1a\n')
    ? 'image/png'
    : data.startsWith('\xff\xd8\xff')
      ? 'image/jpeg'
      : data.startsWith('RIFF') && data.slice(8, 12) === 'WEBP'
        ? 'image/webp'
        : ''
  if (!type) throw Error('이미지 형식 오류')
  return new File([Uint8Array.from(data, (c) => c.charCodeAt(0))], 'AI.' + type.slice(6), { type })
}
export function encode(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}
export async function media(
  kind: Kind,
  endpoint: string,
  model: string,
  key: string,
  input: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const id = crypto.randomUUID()
  const cancel = () => void invoke('story_cancel', { id }).catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const value = await invoke<string>('story_media', {
      requestData: { id, kind, endpoint: destination(endpoint, kind), model, key, input },
    })
    signal.throwIfAborted()
    return value
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
export function capture(stream: MediaStream, done: (blob: Blob | null) => void) {
  const stopTracks = () => stream.getTracks().forEach((t) => t.stop())
  try {
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' })
    const chunks: Blob[] = []
    let active = true
    const stop = () => {
      if (recorder.state !== 'inactive') recorder.stop()
      stopTracks()
    }
    const limit = setTimeout(stop, 180000)
    const cancel = () => {
      active = false
      clearTimeout(limit)
      chunks.length = 0
      stop()
    }
    recorder.ondataavailable = (e) => {
      if (active) chunks.push(e.data)
    }
    recorder.onerror = () => {
      if (active) {
        cancel()
        done(null)
      }
    }
    recorder.onstop = () => {
      if (!active) return
      const blob = new Blob(chunks, { type: 'audio/webm' })
      cancel()
      done(blob.size && blob.size <= 12 * 1024 * 1024 ? blob : null)
    }
    recorder.start()
    return { stop, cancel }
  } catch (e) {
    stopTracks()
    throw e
  }
}
