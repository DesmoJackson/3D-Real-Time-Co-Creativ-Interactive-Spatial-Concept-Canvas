import React, { useEffect, useRef } from 'react';
import { VoiceConnectionState } from '../types';

interface VoicePresenceProps {
  state: VoiceConnectionState;
  inputLevelRef: React.MutableRefObject<number>;
  outputLevelRef: React.MutableRefObject<number>;
  whisperText: string;
  whisperSpeaker: 'user' | 'agent' | null;
  errorText: string | null;
  onToggleVoice: () => void;
}

/**
 * Ultra-clean, zero-button acoustic presence wave floating quietly at the bottom center.
 * Clicking the wave activates or pauses the live voice session.
 */
export const VoicePresence: React.FC<VoicePresenceProps> = ({
  state,
  inputLevelRef,
  outputLevelRef,
  whisperText,
  whisperSpeaker,
  errorText,
  onToggleVoice,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = 260;
    const h = 48;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let rafId = 0;
    let smoothAmp = 0;

    const render = (tMs: number) => {
      const t = tMs * 0.001;
      const curState = stateRef.current;
      const inLvl = inputLevelRef.current;
      const outLvl = outputLevelRef.current;

      const targetAmp =
        curState === 'idle'
          ? 0.08
          : curState === 'connecting'
          ? 0.24
          : curState === 'speaking'
          ? Math.max(0.28, outLvl)
          : curState === 'acting'
          ? 0.42
          : Math.max(0.14, inLvl);

      smoothAmp += (targetAmp - smoothAmp) * 0.16;

      ctx.clearRect(0, 0, w, h);

      const color =
        curState === 'speaking' || curState === 'acting'
          ? '245, 158, 11' // warm amber
          : curState === 'listening'
          ? '56, 189, 248' // ice cyan
          : '203, 213, 225'; // calm slate-silver

      const cy = h / 2;

      // Two delicate harmonic sine filaments tapered smoothly at left/right edges
      for (let layer = 0; layer < 2; layer++) {
        ctx.beginPath();
        const freq = layer === 0 ? 0.045 : 0.072;
        const speed = layer === 0 ? 3.2 : -4.4;
        const maxH = (layer === 0 ? 18 : 11) * smoothAmp;

        for (let x = 0; x <= w; x += 2) {
          const normX = x / w;
          const envelope = Math.sin(normX * Math.PI);
          const envSq = envelope * envelope;
          const y =
            cy +
            Math.sin(x * freq + t * speed) * maxH * envSq +
            Math.sin(x * freq * 1.9 - t * (speed * 0.7)) * (maxH * 0.35) * envSq;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        ctx.strokeStyle = `rgba(${color}, ${layer === 0 ? 0.92 : 0.36})`;
        ctx.lineWidth = layer === 0 ? 1.6 : 1.0;
        ctx.stroke();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [inputLevelRef, outputLevelRef]);

  const hintText =
    errorText ||
    (state === 'idle'
      ? 'Tippen zum Sprechen — steuere alles per Stimme'
      : state === 'connecting'
      ? 'Verbinde Echtzeit-Sprache…'
      : state === 'acting'
      ? 'Raum wird angepasst…'
      : null);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-7 z-30 flex flex-col items-center px-6">
      {/* Soft fading live whisper transcript */}
      {whisperText && (
        <p
          className={`mb-2 max-w-xl text-center text-[13px] leading-snug transition-opacity duration-500 ${
            whisperSpeaker === 'agent' ? 'text-amber-200/90' : 'text-slate-200/90'
          }`}
        >
          {whisperText}
        </p>
      )}

      {/* Living acoustic filament (sole interactive gesture for mic activation/mute — zero button chrome) */}
      <div
        role="button"
        tabIndex={0}
        onClick={onToggleVoice}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleVoice();
          }
        }}
        aria-label={
          state === 'idle'
            ? 'Echtzeit-Sprachsteuerung aktivieren'
            : 'Echtzeit-Sprachsteuerung pausieren'
        }
        className="pointer-events-auto cursor-pointer select-none px-4 py-1 outline-none focus-visible:ring-1 focus-visible:ring-sky-400/60"
      >
        <canvas ref={canvasRef} style={{ width: 260, height: 48 }} className="block" />
      </div>

      {/* Quiet unboxed hint (disappears cleanly once live listening is active) */}
      {hintText && (
        <p
          className={`mt-1 text-center font-mono text-[11px] tracking-wide ${
            errorText ? 'text-red-400/90' : 'text-slate-400/80'
          }`}
        >
          {hintText}
        </p>
      )}
    </div>
  );
};
