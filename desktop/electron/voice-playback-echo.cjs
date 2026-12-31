'use strict';

const RATE = 4000;
const FRAME = RATE / 50;
const MAX_DELAY = RATE * 0.26;
const OFFSET_TOLERANCE = RATE * 0.008;

function downsample(pcm, sampleRate) {
  const samples = pcm.length / 2;
  const ratio = sampleRate / RATE;
  const output = new Float32Array(Math.floor(samples / ratio));
  let previous = 0;
  for (let i = 0; i < output.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.floor((i + 1) * ratio);
    let total = 0;
    for (let k = start; k < end; k++) total += pcm.readInt16LE(k * 2);
    const average = total / (end - start);
    output[i] = average - previous;
    previous = average;
  }
  return output;
}

class PlaybackEchoReference {
  constructor(now = () => performance.now()) {
    this.now = now;
    this.queued = new Map();
    this.playing = null;
    this.previousMatch = null;
  }

  append(tag, pcm, sampleRate) {
    let track = this.queued.get(tag);
    if (!track) {
      track = { samples: new Float32Array(RATE * 20), length: 0 };
      this.queued.set(tag, track);
    }
    const block = downsample(pcm, sampleRate);
    const length = track.length + block.length;
    if (length > track.samples.length) {
      const expanded = new Float32Array(Math.max(length, track.samples.length * 2));
      expanded.set(track.samples);
      track.samples = expanded;
    }
    track.samples.set(block, track.length);
    track.length = length;
  }

  start(tag) {
    this.previousMatch = null;
    this.playing = this.queued.get(tag) || null;
    if (this.playing) this.playing.at = this.now();
  }

  done(tag) {
    const track = this.queued.get(tag);
    if (track) track.finished = true;
    this.queued.delete(tag);
  }

  stop() {
    this.queued.clear();
    this.playing = null;
    this.previousMatch = null;
  }

  isEcho(pcm, sampleRate) {
    const previous = this.previousMatch;
    this.previousMatch = null;
    const track = this.playing;
    if (!track || !sampleRate) return false;
    const expected = Math.round((this.now() - track.at) * RATE / 1000);
    if (track.finished && expected > track.length + MAX_DELAY + FRAME) {
      this.playing = null;
      return false;
    }
    const left = Math.max(0, expected - MAX_DELAY - FRAME);
    const right = Math.min(expected + FRAME, track.length - FRAME);
    if (left >= right) return false;

    const mic = downsample(pcm, sampleRate);
    if (mic.length !== FRAME) return false;
    let micEnergy = 0;
    for (let i = 1; i < FRAME; i++) micEnergy += mic[i] * mic[i];
    if (micEnergy < 20_000) return false;

    // A short voiced frame can correlate with unrelated speech somewhere in the
    // wide delay window. Require the match to advance with the next input frame.
    const reference = track.samples;
    let best = 0.72;
    let bestMatch = null;
    let consistent = false;
    for (let offset = left; offset <= right; offset++) {
      let dot = 0;
      let energy = 0;
      for (let i = 1; i < FRAME; i++) {
        const sample = reference[offset + i];
        energy += sample * sample;
        dot += sample * mic[i];
      }
      if (energy <= 20_000) continue;
      const strength = dot * dot / (micEnergy * energy);
      if (strength <= 0.72) continue;
      const sign = Math.sign(dot);
      if (previous?.sign === sign && Math.abs(offset - previous.offset - FRAME) <= OFFSET_TOLERANCE) {
        bestMatch = { offset, sign };
        consistent = true;
        break;
      }
      if (strength > best) {
        best = strength;
        bestMatch = { offset, sign };
      }
    }
    this.previousMatch = bestMatch;
    return consistent;
  }
}

module.exports = { PlaybackEchoReference };
