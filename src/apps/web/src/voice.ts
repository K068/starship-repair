import { withShare } from './scan.ts';
import { SOCKET_EVENTS, VOICE_SAMPLES, encodeVoice, decodeVoice, type VoicePacket } from '@starship/shared';
import type { TypedSocket } from './net.ts';

export type VoiceState = 'idle' | 'ready' | 'loading' | 'speaking' | 'muted' | 'unsupported';
export interface VoiceStatus {
  state: VoiceState;
  peers: number;
  reason?: string;
  blocked?: boolean;
}
let status: VoiceStatus = { state: 'idle', peers: 0 };
const listeners = new Set<(value: VoiceStatus) => void>();
export const getVoiceStatus = () => status;
export function subscribeVoice(listener: (value: VoiceStatus) => void) {
  listeners.add(listener);
  listener(status);
  return () => {
    listeners.delete(listener);
  };
}
function update(next: Partial<VoiceStatus>) {
  status = { ...status, ...next };
  listeners.forEach((fn) => fn(status));
}

// Each speaker has a short, independent playout queue. Drop late packets instead
// of falling behind gameplay when the browser pauses or the network stalls.
class Call {
  private peers = new Map<string, { next: number; gain: GainNode; compressed: boolean }>();
  private capture?: AudioWorkletNode;
  private compressed = false;
  private stream?: MediaStream;
  private context?: AudioContext;
  private sequence = 0;
  constructor(
    private socket: TypedSocket,
    private roomId: string,
  ) {
    socket.on(SOCKET_EVENTS.VOICE, this.receive);
    window.addEventListener('pagehide', this.stop);
    const available = !!(window.isSecureContext && navigator.mediaDevices && window.AudioWorkletNode);
    update({
      state: available ? 'ready' : 'unsupported',
      peers: 0,
      blocked: false,
      reason: available
        ? undefined
        : window.isSecureContext
          ? '请用支持网页语音的浏览器打开'
          : '开麦需要 HTTPS 或 localhost',
    });
  }

  private updateCapture() {
    this.compressed = [...this.peers.values()].every((p) => p.compressed);
    this.capture?.port.postMessage(this.peers.size > 0 && !!this.stream?.getAudioTracks()[0]?.enabled);
  }

  private receive = (packet: VoicePacket) => {
    const ctx = this.context;
    if (!ctx || !this.stream || packet.roomId !== this.roomId) return;
    const peer = this.peers.get(packet.peer);
    if (packet.kind === 'join') {
      if (peer) return;
      const gain = ctx.createGain();
      gain.gain.value = 0.8;
      gain.connect(ctx.destination);
      this.peers.set(packet.peer, { next: 0, gain, compressed: packet.codec === 'ima4' });
      this.updateCapture();
      update({ peers: this.peers.size, reason: undefined });
    } else if (packet.kind === 'leave') {
      peer?.gain.disconnect();
      this.peers.delete(packet.peer);
      this.updateCapture();
      update({ peers: this.peers.size, reason: this.peers.size ? undefined : '等待队友加入语音' });
    } else if (packet.kind === 'audio' && peer && ctx.state === 'running') {
      const now = ctx.currentTime;
      if (peer.next > now + 0.16 || !(packet.data instanceof ArrayBuffer)) return;
      const buffer = ctx.createBuffer(1, VOICE_SAMPLES, 16000);
      if (!decodeVoice(packet.data, buffer.getChannelData(0))) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(peer.gain);
      if (peer.next <= now) peer.next = now + 0.048;
      source.start(peer.next);
      peer.next += buffer.duration;
    }
  };

  resume() {
    void this.context?.resume().catch(() => update({ reason: '请允许浏览器播放音频' }));
  }

  async toggle() {
    if (this.stream) {
      const track = this.stream.getAudioTracks()[0];
      track.enabled = !track.enabled;
      this.updateCapture();
      this.resume();
      update({ state: track.enabled ? 'speaking' : 'muted', reason: undefined });
      return;
    }
    if (status.state !== 'ready') return;
    const seq = ++this.sequence;
    update({ state: 'loading', reason: undefined });
    try {
      const ctx = (this.context = new AudioContext({ latencyHint: 'interactive' }));
      ctx.onstatechange = () => {
        if (this.context === ctx) update({ blocked: ctx.state !== 'running' });
      };
      this.resume();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
      if (seq !== this.sequence || !this.socket.connected) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      const track = stream.getAudioTracks()[0];
      track.onended = this.stop;
      await ctx.audioWorklet.addModule(withShare('/voice-capture.js'));
      if (seq !== this.sequence) return;
      const capture = new AudioWorkletNode(ctx, 'voice-capture', { numberOfOutputs: 0 });
      this.capture = capture;
      this.updateCapture();
      capture.port.onmessage = ({ data }) => {
        if (
          seq !== this.sequence ||
          !this.socket.connected ||
          !this.peers.size ||
          !track.enabled
        )
          return;
        this.socket.volatile.emit(SOCKET_EVENTS.VOICE, {
          kind: 'audio',
          peer: '',
          roomId: this.roomId,
          data: this.compressed ? encodeVoice(new Int16Array(data)) : data,
        });
      };
      ctx.createMediaStreamSource(stream).connect(capture);
      this.socket.emit(SOCKET_EVENTS.VOICE, { kind: 'join', peer: '', roomId: this.roomId, codec: 'ima4' });
      update({
        state: 'speaking',
        reason: '已开麦，等待队友加入语音',
        blocked: ctx.state !== 'running',
      });
    } catch {
      if (seq === this.sequence) {
        this.stop();
        update({ reason: '无法开麦，请检查麦克风权限和设备后重试' });
      }
    }
  }
  stop = () => {
    this.sequence++;
    if (this.stream && this.socket.connected)
      this.socket.emit(SOCKET_EVENTS.VOICE, { kind: 'leave', peer: '', roomId: this.roomId });
    this.stream?.getTracks().forEach((t) => t.stop());
    this.capture?.port.close();
    this.capture = undefined;
    this.stream = undefined;
    this.peers.clear();
    void this.context?.close();
    this.context = undefined;
    update({ state: 'ready', peers: 0, reason: undefined, blocked: false });
  };
  dispose() {
    this.socket.off(SOCKET_EVENTS.VOICE, this.receive);
    window.removeEventListener('pagehide', this.stop);
    this.stop();
    update({ state: 'idle' });
  }
}
let call: Call | undefined;
export function joinVoice(socket: TypedSocket, roomId: string) {
  leaveVoice();
  call = new Call(socket, roomId);
}
export function leaveVoice() {
  call?.dispose();
  call = undefined;
}
export const toggleMic = () => call?.toggle();
export const stopVoice = () => call?.stop();
export const resumeVoice = () => call?.resume();
