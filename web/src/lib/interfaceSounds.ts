import { safeGetItem, safeSetItem } from './storage'

export type InterfaceCue = 'resume' | 'attention' | 'interrupted' | 'delivery' | 'starter'
export type SoundPreference = Exclude<InterfaceCue, 'interrupted'>

export const SOUND_SETTINGS_KEY = 'maxma.interface-sounds'
export const SOUND_SETTINGS_CHANGED = 'maxma:interface-sounds-changed'
const defaults: Record<SoundPreference, boolean> = { resume: false, attention: true, delivery: false, starter: false }

export function readSoundSettings(): Record<SoundPreference, boolean> {
  try {
    const value = JSON.parse(safeGetItem(SOUND_SETTINGS_KEY) ?? 'null')
    return {
      resume: typeof value?.resume === 'boolean' ? value.resume : defaults.resume,
      attention: typeof value?.attention === 'boolean' ? value.attention : defaults.attention,
      delivery: typeof value?.delivery === 'boolean' ? value.delivery : defaults.delivery,
      starter: typeof value?.starter === 'boolean' ? value.starter : defaults.starter,
    }
  } catch {
    return { ...defaults }
  }
}

let localSettings: ReturnType<typeof readSoundSettings> | undefined

export function soundSettings() {
  return localSettings ?? readSoundSettings()
}

export function setSoundSetting(key: SoundPreference, enabled: boolean) {
  const settings = { ...soundSettings(), [key]: enabled }
  localSettings = safeSetItem(SOUND_SETTINGS_KEY, JSON.stringify(settings)) ? undefined : settings
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SOUND_SETTINGS_CHANGED))
}

export function userIsPresent(): boolean {
  return typeof document !== 'undefined' && !document.hidden && document.hasFocus()
}

type Pulse = { start: number; duration: number; from: number; to: number; gain: number; dust: number }

// 短促的纸面摩擦与轻敲。用同一组衰减和滤波轮廓区分状态。
const cues: Record<InterfaceCue, Pulse[]> = {
  resume: [{ start: 0, duration: 0.12, from: 390, to: 320, gain: 0.11, dust: 0.78 }],
  starter: [{ start: 0, duration: 0.095, from: 310, to: 410, gain: 0.11, dust: 0.65 }],
  attention: [{ start: 0, duration: 0.15, from: 665, to: 590, gain: 0.15, dust: 0.23 }],
  interrupted: [{ start: 0, duration: 0.21, from: 520, to: 300, gain: 0.14, dust: 0.3 }],
  delivery: [
    { start: 0, duration: 0.14, from: 480, to: 450, gain: 0.12, dust: 0.28 },
    { start: 0.105, duration: 0.18, from: 695, to: 640, gain: 0.13, dust: 0.19 },
  ],
}

export function interfaceCueSamples(kind: InterfaceCue, sampleRate: number): Float32Array {
  const pulses = cues[kind]
  const last = pulses[pulses.length - 1]
  const samples = new Float32Array(Math.ceil((last.start + last.duration) * sampleRate))
  let seed = 71031
  for (const pulse of pulses) {
    const offset = Math.round(pulse.start * sampleRate)
    const count = Math.min(samples.length - offset, Math.round(pulse.duration * sampleRate))
    let phase = 0
    let paper = 0
    for (let i = 0; i < count; i++) {
      const t = i / sampleRate
      const progress = t / pulse.duration
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      paper += 0.26 * (seed / 2147483648 - 1 - paper)
      phase += 2 * Math.PI * (pulse.from + (pulse.to - pulse.from) * progress) / sampleRate
      const resonance = Math.sin(phase) * 0.85 + Math.sin(phase * 2.37) * 0.15
      const envelope = Math.min(t / 0.008, 1) * (1 - progress) ** 3
      samples[offset + i] += (resonance * (1 - pulse.dust) + paper * pulse.dust) * envelope * pulse.gain
    }
  }
  return samples
}

let context: AudioContext | undefined
let lastCue: { requestedAt: number; endsAt: number; needsAttention: boolean } | undefined
const buffers = new Map<InterfaceCue, AudioBuffer>()

export async function playInterfaceCue(kind: InterfaceCue, preview = false): Promise<boolean> {
  if (typeof window === 'undefined' || !userIsPresent()) return false
  const preference = kind === 'interrupted' ? 'attention' : kind
  if (!preview && !soundSettings()[preference]) return false
  if (navigator.userActivation?.hasBeenActive === false) return false
  const requestedAt = performance.now()
  const needsAttention = !preview && preference === 'attention'
  const previous = lastCue
  if (previous && requestedAt - previous.requestedAt < 400 && (!needsAttention || previous.needsAttention)) return false
  // A decision or interruption can follow a routine cue without overlapping it.
  const endsAt = previous?.endsAt ?? 0
  const request = { requestedAt, endsAt, needsAttention }
  lastCue = request
  try {
    if (endsAt > requestedAt) await new Promise<void>((resolve) => window.setTimeout(resolve, Math.ceil(endsAt - requestedAt)))
    context ??= new AudioContext()
    const audio = context
    if (audio.state === 'suspended') await audio.resume()
    if (lastCue !== request || audio.state !== 'running' || !userIsPresent() || performance.now() - requestedAt > 700) return false
    if (!preview && !soundSettings()[preference]) return false
    let buffer = buffers.get(kind)
    if (!buffer) {
      const samples = interfaceCueSamples(kind, audio.sampleRate)
      buffer = audio.createBuffer(1, samples.length, audio.sampleRate)
      buffer.getChannelData(0).set(samples)
      buffers.set(kind, buffer)
    }
    const source = audio.createBufferSource()
    source.buffer = buffer
    source.connect(audio.destination)
    source.start()
    request.endsAt = performance.now() + buffer.duration * 1000
    source.onended = () => source.disconnect()
    return true
  } catch {
    return false
  }
}
