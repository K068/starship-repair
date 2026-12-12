// Downsample the device's native rate to 16 kHz mono, passing 32 ms at a time.
class VoiceCapture extends AudioWorkletProcessor {
  frame = new Int16Array(512);
  index = 0;
  phase = 0;
  sum = 0;
  count = 0;

  enabled = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      this.enabled = data;
      if (!data) this.index = this.phase = this.sum = this.count = 0;
    };
  }

  process(inputs) {
    if (!this.enabled) return true;
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      this.sum += sample;
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      const value = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = this.count = 0;
      this.frame[this.index++] = Math.round(value * 32767);
      if (this.index === this.frame.length) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
        this.frame = new Int16Array(512);
        this.index = 0;
      }
    }
    return true;
  }
}
registerProcessor('voice-capture', VoiceCapture);
