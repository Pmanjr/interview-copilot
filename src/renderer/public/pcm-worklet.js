// Runs on the audio thread. Collects the (already 16 kHz, mono) input into
// 1024-sample int16 chunks (64 ms) and posts them with their RMS level.
// When the source is silent or has no data yet, zeros are sent so that the
// VAD downstream still sees time passing and can detect end of speech.
const CHUNK = 1024

class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buf = new Int16Array(CHUNK)
    this.n = 0
    this.sum = 0
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    for (let i = 0; i < 128; i++) {
      const s = ch ? Math.max(-1, Math.min(1, ch[i])) : 0
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff
      this.sum += s * s
      if (this.n === CHUNK) {
        const out = this.buf.slice(0)
        this.port.postMessage({ pcm: out.buffer, rms: Math.sqrt(this.sum / CHUNK) }, [out.buffer])
        this.n = 0
        this.sum = 0
      }
    }
    return true
  }
}

registerProcessor('pcm-capture', PcmCapture)
