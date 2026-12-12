// One independent IMA ADPCM block per 32 ms. Even after a dropped frame the next
// predictor and step index are available without waiting for a key frame.
export const VOICE_SAMPLES = 512;
export const PCM_BYTES = VOICE_SAMPLES * 2;
export const IMA_BYTES = 4 + Math.ceil((VOICE_SAMPLES - 1) / 2);
const stepTable = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80,
  88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598,
  658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
  3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289,
  16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const adjust = [-1, -1, -1, -1, 2, 4, 6, 8];
const nextIndex = (index: number, code: number) => Math.max(0, Math.min(88, index + adjust[code & 7]));

function predict(sample: number, step: number, code: number) {
  let delta = step >> 3;
  if (code & 4) delta += step;
  if (code & 2) delta += step >> 1;
  if (code & 1) delta += step >> 2;
  return Math.max(-32768, Math.min(32767, sample + (code & 8 ? -delta : delta)));
}

export function encodeVoice(input: Int16Array): ArrayBuffer {
  if (input.length !== VOICE_SAMPLES) throw new RangeError('Invalid voice frame length');
  const bytes = new Uint8Array(IMA_BYTES);
  let sample = input[0];
  // Start close to the local slope, including after silence or a new speaker.
  let index = 0;
  const slope = Math.abs(input[1] - sample);
  while (index < 88 && stepTable[index] < slope) index++;
  new DataView(bytes.buffer).setInt16(0, sample, true);
  bytes[2] = index; // Byte 3 is reserved. Pack codes low nibble first.
  for (let i = 1; i < input.length; i++) {
    const step = stepTable[index];
    let delta = input[i] - sample;
    let code = delta < 0 ? 8 : 0;
    delta = Math.abs(delta);
    if (delta >= step) {
      code |= 4;
      delta -= step;
    }
    if (delta >= step >> 1) {
      code |= 2;
      delta -= step >> 1;
    }
    if (delta >= step >> 2) code |= 1;
    sample = predict(sample, step, code);
    index = nextIndex(index, code);
    bytes[4 + ((i - 1) >> 1)] |= code << (((i - 1) % 2) * 4);
  }
  return bytes.buffer;
}

// Decode directly into the Web Audio channel. PCM keeps older clients interoperable.
export function decodeVoice(data: ArrayBuffer, channel: Float32Array): boolean {
  if (channel.length !== VOICE_SAMPLES) return false;
  if (data.byteLength === PCM_BYTES) {
    const samples = new Int16Array(data);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    return true;
  }
  if (data.byteLength !== IMA_BYTES) return false;
  const bytes = new Uint8Array(data);
  let index = bytes[2];
  if (index > 88 || bytes[3] !== 0) return false;
  let sample = new DataView(data).getInt16(0, true);
  channel[0] = sample / 32768;
  for (let i = 1; i < channel.length; i++) {
    const byte = bytes[4 + ((i - 1) >> 1)];
    const code = i % 2 ? byte & 15 : byte >> 4;
    sample = predict(sample, stepTable[index], code);
    index = nextIndex(index, code);
    channel[i] = sample / 32768;
  }
  return true;
}
