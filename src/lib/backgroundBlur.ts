import type { ImageSegmenter } from '@mediapipe/tasks-vision'

const MEDIAPIPE_VERSION = '1.3.0'
const VISION_WASM_URL =
  `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`
const SELFIE_SEGMENTER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/1/selfie_segmenter_landscape.tflite'
export const DEFAULT_BACKGROUND_BLUR = 10
export const MAX_BACKGROUND_BLUR = 24
export const DEFAULT_CAMERA_ZOOM = 1
export const MAX_CAMERA_ZOOM = 3

export type CameraEffectsSettings = {
  backgroundBlur: boolean
  blurAmount: number
  zoom: number
  panX: number
  panY: number
}

export type CameraEffectsProcessor = {
  track: MediaStreamTrack
  setSettings: (settings: CameraEffectsSettings) => void
  stop: () => void
}

export async function createCameraEffectsProcessor(
  sourceTrack: MediaStreamTrack,
  initialSettings: CameraEffectsSettings,
  onError: (error: Error) => void,
): Promise<CameraEffectsProcessor> {
  const video = document.createElement('video')
  video.autoplay = true
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([sourceTrack])

  let segmenter: ImageSegmenter | null = null
  let foregroundMaskIndex = -1
  let outputTrack: MediaStreamTrack | null = null
  let frameRequest = 0
  let stopped = false
  let settings = normalizeCameraEffectsSettings(initialSettings)
  let firstFrameRendered = false
  let resolveFirstFrame: (() => void) | null = null
  let rejectFirstFrame: ((error: Error) => void) | null = null
  const firstFrame = new Promise<void>((resolve, reject) => {
    resolveFirstFrame = resolve
    rejectFirstFrame = reject
  })

  const stop = () => {
    if (stopped) {
      return
    }
    stopped = true
    cancelAnimationFrame(frameRequest)
    outputTrack?.stop()
    segmenter?.close()
    video.pause()
    video.srcObject = null
  }

  try {
    if (settings.backgroundBlur) {
      const { FilesetResolver, ImageSegmenter: ImageSegmenterClass } =
        await import('@mediapipe/tasks-vision')
      const vision = await FilesetResolver.forVisionTasks(VISION_WASM_URL)
      segmenter = await ImageSegmenterClass.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: SELFIE_SEGMENTER_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })
      foregroundMaskIndex = segmenter
        .getLabels()
        .findIndex((label) => /selfie|person/i.test(label))
      if (foregroundMaskIndex < 0) {
        throw new Error('The background segmentation model has no person mask.')
      }
    }

    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadedmetadata', () => resolve(), { once: true })
      video.addEventListener(
        'error',
        () => reject(new Error('Could not read the camera video for background blur.')),
        { once: true },
      )
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
        resolve()
      }
    })
    await video.play()
    if (sourceTrack.readyState === 'ended') {
      throw new Error('The camera stopped before background blur could start.')
    }

    const width = video.videoWidth
    const height = video.videoHeight
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const output = canvas.getContext('2d')
    const foreground = document.createElement('canvas')
    foreground.width = width
    foreground.height = height
    const foregroundContext = foreground.getContext('2d')
    const maskCanvas = document.createElement('canvas')
    const maskContext = maskCanvas.getContext('2d')
    if (!output || !foregroundContext || !maskContext) {
      throw new Error('This browser could not initialize camera background blur.')
    }

    const outputStream = canvas.captureStream(24)
    outputTrack = outputStream.getVideoTracks()[0] ?? null
    if (!outputTrack) {
      throw new Error('This browser could not capture the blurred camera video.')
    }

    let lastVideoTime = -1
    const renderFrame = (timestamp: number) => {
      if (stopped) {
        return
      }
      try {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
          && video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime
          const crop = getCameraCrop(width, height, settings.zoom, settings.panX, settings.panY)
          const drawFrame = (mask?: Float32Array, maskWidth = width, maskHeight = height) => {
            if (mask) {
              if (maskCanvas.width !== maskWidth || maskCanvas.height !== maskHeight) {
                maskCanvas.width = maskWidth
                maskCanvas.height = maskHeight
              }
              const image = maskContext.createImageData(maskWidth, maskHeight)
              for (let index = 0; index < mask.length; index += 1) {
                const pixel = index * 4
                image.data[pixel] = 255
                image.data[pixel + 1] = 255
                image.data[pixel + 2] = 255
                image.data[pixel + 3] = mask[index] >= 0.35 ? 255 : 0
              }
              maskContext.putImageData(image, 0, 0)

              foregroundContext.clearRect(0, 0, width, height)
              foregroundContext.drawImage(
                video,
                crop.x,
                crop.y,
                crop.width,
                crop.height,
                0,
                0,
                width,
                height,
              )
              foregroundContext.globalCompositeOperation = 'destination-in'
              foregroundContext.filter = 'blur(2px)'
              foregroundContext.drawImage(
                maskCanvas,
                crop.x * maskWidth / width,
                crop.y * maskHeight / height,
                crop.width * maskWidth / width,
                crop.height * maskHeight / height,
                0,
                0,
                width,
                height,
              )
              foregroundContext.filter = 'none'
              foregroundContext.globalCompositeOperation = 'source-over'
            }

            output.clearRect(0, 0, width, height)
            output.filter = settings.backgroundBlur
              ? `blur(${settings.blurAmount}px)`
              : 'none'
            output.drawImage(
              video,
              crop.x,
              crop.y,
              crop.width,
              crop.height,
              0,
              0,
              width,
              height,
            )
            output.filter = 'none'
            if (settings.backgroundBlur) {
              output.drawImage(foreground, 0, 0)
            }
            if (!firstFrameRendered) {
              firstFrameRendered = true
              resolveFirstFrame?.()
            }
          }

          if (settings.backgroundBlur) {
            if (!segmenter) {
              throw new Error('The background segmentation model is not initialized.')
            }
            segmenter.segmentForVideo(video, timestamp, (result) => {
            const mask = result.confidenceMasks?.[foregroundMaskIndex]
            if (!mask) {
              throw new Error('The background segmentation model returned no person mask.')
            }
              const confidenceMask = mask.getAsFloat32Array()
              drawFrame(confidenceMask, mask.width, mask.height)
            })
          } else {
            drawFrame()
          }
        }
        frameRequest = requestAnimationFrame(renderFrame)
      } catch (error) {
        stop()
        const processingError = error instanceof Error
          ? error
          : new Error('Background blur stopped because video processing failed.')
        if (firstFrameRendered) {
          onError(processingError)
        } else {
          rejectFirstFrame?.(processingError)
        }
      }
    }
    frameRequest = requestAnimationFrame(renderFrame)
    let firstFrameTimeout = 0
    try {
      await Promise.race([
        firstFrame,
        new Promise<void>((_, reject) => {
          firstFrameTimeout = window.setTimeout(
            () => reject(new Error('Timed out waiting for the first blurred camera frame.')),
            15_000,
          )
        }),
      ])
    } finally {
      window.clearTimeout(firstFrameTimeout)
    }

    return {
      track: outputTrack,
      setSettings: (nextSettings) => {
        settings = normalizeCameraEffectsSettings(nextSettings)
      },
      stop,
    }
  } catch (error) {
    stop()
    throw error
  }
}

export function normalizeCameraEffectsSettings(
  settings: CameraEffectsSettings,
): CameraEffectsSettings {
  return {
    backgroundBlur: settings.backgroundBlur,
    blurAmount: clampValue(settings.blurAmount, 0, MAX_BACKGROUND_BLUR, DEFAULT_BACKGROUND_BLUR),
    zoom: clampValue(settings.zoom, DEFAULT_CAMERA_ZOOM, MAX_CAMERA_ZOOM, DEFAULT_CAMERA_ZOOM),
    panX: clampValue(settings.panX, -1, 1, 0),
    panY: clampValue(settings.panY, -1, 1, 0),
  }
}

function clampValue(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback
}

function getCameraCrop(
  width: number,
  height: number,
  zoom: number,
  panX: number,
  panY: number,
): { x: number; y: number; width: number; height: number } {
  const cropWidth = width / zoom
  const cropHeight = height / zoom
  return {
    x: (width - cropWidth) / 2 * (1 + panX),
    y: (height - cropHeight) / 2 * (1 + panY),
    width: cropWidth,
    height: cropHeight,
  }
}
