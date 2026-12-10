import { LiveStateNodeSummary, LiveToolCallMessage, VoiceConnectionState } from '../types';

export interface LiveVoiceCallbacks {
  onStateChange: (state: VoiceConnectionState) => void;
  onTranscript: (speaker: 'user' | 'agent', text: string) => void;
  onToolCall: (call: LiveToolCallMessage) => Record<string, any> | Promise<Record<string, any>>;
  onError: (message: string) => void;
  onAudioLevel?: (inputLevel: number, outputLevel: number) => void;
}

function downsampleTo16k(input: Float32Array, inputSampleRate: number): Float32Array {
  if (inputSampleRate === 16000) return input;
  const ratio = inputSampleRate / 16000;
  const newLength = Math.floor(input.length / ratio);
  const output = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const nextIdx = Math.min(idx + 1, input.length - 1);
    output[i] = input[idx] * (1 - frac) + input[nextIdx] * frac;
  }
  return output;
}

function float32ToBase64Pcm16(samples: Float32Array): string {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(len / 2);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export class LiveVoiceClient {
  private ws: WebSocket | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private mediaStream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private callbacks: LiveVoiceCallbacks;
  private connected = false;
  private latestSnapshot: LiveStateNodeSummary[] = [];
  private levelTimer: number | null = null;
  private lastInputLevel = 0;
  private analyserData = new Uint8Array(64);
  private currentState: VoiceConnectionState = 'idle';

  constructor(callbacks: LiveVoiceCallbacks) {
    this.callbacks = callbacks;
  }

  private setState(next: VoiceConnectionState) {
    if (this.currentState !== next) {
      this.currentState = next;
      this.callbacks.onStateChange(next);
    }
  }

  public syncState(nodes: LiveStateNodeSummary[]) {
    this.latestSnapshot = nodes;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'state_sync', nodes }));
    }
  }

  public async connect(): Promise<void> {
    if (this.connected || this.currentState === 'connecting') return;
    this.setState('connecting');

    try {
      // Request microphone inside user gesture
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });

      this.inputCtx = new AudioContext({ sampleRate: 16000 });
      this.outputCtx = new AudioContext({ sampleRate: 24000 });
      if (this.inputCtx.state === 'suspended') await this.inputCtx.resume();
      if (this.outputCtx.state === 'suspended') await this.outputCtx.resume();

      this.outputAnalyser = this.outputCtx.createAnalyser();
      this.outputAnalyser.fftSize = 128;
      this.outputAnalyser.connect(this.outputCtx.destination);
      this.analyserData = new Uint8Array(this.outputAnalyser.frequencyBinCount);

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/live`;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        // Immediately sync current 3D mindmap state so the agent knows what's on screen
        ws.send(JSON.stringify({ type: 'state_sync', nodes: this.latestSnapshot }));
        this.startMicStream();
        this.startLevelMonitor();
        this.setState('listening');
      };

      ws.onmessage = async (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'ready') {
            this.setState('listening');
          } else if (msg.type === 'audio' && typeof msg.data === 'string') {
            this.setState('speaking');
            this.enqueueOutputAudio(msg.data);
          } else if (msg.type === 'interrupted') {
            this.stopAllPlayback();
            this.setState('listening');
          } else if (msg.type === 'turn_complete') {
            if (this.activeSources.size === 0) {
              this.setState('listening');
            }
          } else if (msg.type === 'input_transcript' && msg.text) {
            this.callbacks.onTranscript('user', msg.text);
          } else if (msg.type === 'output_transcript' && msg.text) {
            this.callbacks.onTranscript('agent', msg.text);
          } else if (msg.type === 'tool_call') {
            this.setState('acting');
            const result = await this.callbacks.onToolCall(msg as LiveToolCallMessage);
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              this.ws.send(
                JSON.stringify({
                  type: 'tool_result',
                  id: msg.id,
                  name: msg.name,
                  result,
                })
              );
            }
            if (this.activeSources.size === 0) {
              this.setState('listening');
            }
          } else if (msg.type === 'error') {
            this.callbacks.onError(msg.message || 'Live-Sprachfehler aufgetreten.');
            this.disconnect();
          } else if (msg.type === 'closed') {
            this.disconnect();
          }
        } catch (err) {
          console.error('Error processing live message:', err);
        }
      };

      ws.onerror = () => {
        this.callbacks.onError('Verbindung zur Live-Sprach-Engine fehlgeschlagen.');
        this.disconnect();
      };

      ws.onclose = () => {
        if (this.connected) {
          this.disconnect();
        }
      };
    } catch (err: any) {
      const msg =
        err?.name === 'NotAllowedError'
          ? 'Mikrofonzugriff wurde abgelehnt. Bitte erlaube das Mikrofon im Browser.'
          : err?.message || 'Mikrofon konnte nicht gestartet werden.';
      this.callbacks.onError(msg);
      this.disconnect();
    }
  }

  private startMicStream() {
    if (!this.inputCtx || !this.mediaStream) return;
    const source = this.inputCtx.createMediaStreamSource(this.mediaStream);
    const processor = this.inputCtx.createScriptProcessor(2048, 1, 1);
    const muteGain = this.inputCtx.createGain();
    muteGain.gain.value = 0;

    processor.onaudioprocess = (e) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.inputCtx) return;
      const raw = e.inputBuffer.getChannelData(0);

      // Compute RMS mic volume for the living voice wave
      let sum = 0;
      for (let i = 0; i < raw.length; i++) sum += raw[i] * raw[i];
      this.lastInputLevel = Math.min(1, Math.sqrt(sum / raw.length) * 6.5);

      const pcm16k = downsampleTo16k(raw, this.inputCtx.sampleRate);
      const base64 = float32ToBase64Pcm16(pcm16k);
      this.ws.send(JSON.stringify({ type: 'audio', data: base64 }));
    };

    source.connect(processor);
    processor.connect(muteGain);
    muteGain.connect(this.inputCtx.destination);
    this.processor = processor;
  }

  private enqueueOutputAudio(base64Pcm24k: string) {
    if (!this.outputCtx || !this.outputAnalyser) return;
    const floatData = base64Pcm16ToFloat32(base64Pcm24k);
    if (floatData.length === 0) return;

    const audioBuffer = this.outputCtx.createBuffer(1, floatData.length, 24000);
    audioBuffer.copyToChannel(floatData, 0);

    const source = this.outputCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.outputAnalyser);

    const now = this.outputCtx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0 && this.connected && this.currentState === 'speaking') {
        this.setState('listening');
      }
    };
    source.start(startAt);
  }

  private stopAllPlayback() {
    this.activeSources.forEach((src) => {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    });
    this.activeSources.clear();
    this.nextStartTime = 0;
  }

  private startLevelMonitor() {
    if (this.levelTimer !== null) window.clearInterval(this.levelTimer);
    this.levelTimer = window.setInterval(() => {
      let outLevel = 0;
      if (this.outputAnalyser && this.activeSources.size > 0) {
        this.outputAnalyser.getByteTimeDomainData(this.analyserData);
        let sum = 0;
        for (let i = 0; i < this.analyserData.length; i++) {
          const norm = (this.analyserData[i] - 128) / 128;
          sum += norm * norm;
        }
        outLevel = Math.min(1, Math.sqrt(sum / this.analyserData.length) * 4.5);
      }
      this.callbacks.onAudioLevel?.(this.lastInputLevel, outLevel);
    }, 33);
  }

  public disconnect() {
    this.connected = false;
    if (this.levelTimer !== null) {
      window.clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
    this.stopAllPlayback();

    if (this.processor) {
      try {
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor = null;
    }

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }

    if (this.inputCtx) {
      this.inputCtx.close().catch(() => {});
      this.inputCtx = null;
    }
    if (this.outputCtx) {
      this.outputCtx.close().catch(() => {});
      this.outputCtx = null;
      this.outputAnalyser = null;
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    this.lastInputLevel = 0;
    this.callbacks.onAudioLevel?.(0, 0);
    this.setState('idle');
  }
}
