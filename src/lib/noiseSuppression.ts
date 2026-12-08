import {
  GtcrnWorkletNode,
  loadGtcrn,
} from '@sapphi-red/web-noise-suppressor'
import gtcrnWorkletUrl from '@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url'
import gtcrnWasmUrl from '@sapphi-red/web-noise-suppressor/gtcrn.wasm?url'

export async function createEnhancedNoiseSuppressor(
  context: AudioContext,
): Promise<GtcrnWorkletNode> {
  if (!context.audioWorklet) {
    throw new Error('This browser does not support audio worklets.')
  }

  const wasmBinary = await loadGtcrn({ url: gtcrnWasmUrl })
  await context.audioWorklet.addModule(gtcrnWorkletUrl)
  return new GtcrnWorkletNode(context, {
    wasmBinary,
    maxChannels: 1,
  })
}
