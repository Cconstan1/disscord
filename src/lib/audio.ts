import { MAX_SOUND_DURATION_MS } from './soundboard.ts'

export async function readSoundDuration(file: File): Promise<number> {
  const objectUrl = URL.createObjectURL(file)
  const audio = document.createElement('audio')
  audio.preload = 'metadata'

  return new Promise<number>((resolve, reject) => {
    let settled = false
    const timeoutId = window.setTimeout(() => {
      finish(new Error('Could not read the audio duration.'))
    }, 10_000)

    function finish(error?: Error, duration?: number) {
      if (settled) {
        return
      }
      settled = true
      window.clearTimeout(timeoutId)
      audio.onloadedmetadata = null
      audio.onerror = null
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(objectUrl)

      if (error) {
        reject(error)
      } else if (duration !== undefined) {
        resolve(duration)
      }
    }

    audio.onloadedmetadata = () => {
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) {
        finish(new Error('The audio file has no readable duration.'))
        return
      }
      if (audio.duration > MAX_SOUND_DURATION_MS / 1000) {
        finish(new Error('Audio clips must be no more than 5 seconds long.'))
        return
      }
      finish(undefined, Math.round(audio.duration * 1000))
    }
    audio.onerror = () => finish(new Error('This audio file could not be decoded.'))
    audio.src = objectUrl
  })
}
