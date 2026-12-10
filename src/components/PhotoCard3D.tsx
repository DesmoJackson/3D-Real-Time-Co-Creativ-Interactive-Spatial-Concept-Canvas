import React from 'react';
import { SpatialNode } from '../types';

interface PhotoCard3DProps {
  node: SpatialNode;
  connectedTitles: string[];
  onToggleExpand: (nodeId: string) => void;
}

export const PhotoCard3D: React.FC<PhotoCard3DProps> = ({
  node,
  connectedTitles,
  onToggleExpand,
}) => {
  const accent = node.accentColor || '#38BDF8';
  const showPhoto = Boolean(node.imageUrl) && !node.imageError;

  return (
    <article
      onClick={(e) => {
        e.stopPropagation();
        onToggleExpand(node.id);
      }}
      className={`group w-[316px] overflow-hidden rounded-xl border bg-[#10141D]/95 text-slate-100 transition-colors duration-200 cursor-pointer ${
        node.expanded
          ? 'border-white/25 shadow-[0_28px_70px_rgba(0,0,0,0.78)]'
          : 'border-white/10 hover:border-white/22 shadow-[0_18px_46px_rgba(0,0,0,0.62)]'
      }`}
    >
      {/* Edge-to-Edge Real AI Photography Header */}
      <div className="relative h-[206px] w-full overflow-hidden bg-[#0D1119]">
        {showPhoto ? (
          <img
            src={node.imageUrl}
            alt={node.title}
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
          />
        ) : node.imageLoading ? (
          <div className="photo-shimmer flex h-full w-full flex-col items-center justify-center px-6 text-center">
            <div
              className="h-px w-16 opacity-60"
              style={{ backgroundColor: accent }}
            />
            <span className="mt-3 font-mono text-[10px] tracking-widest text-slate-400">
              Foto wird entwickelt
            </span>
          </div>
        ) : (
          <div
            className="flex h-full w-full items-end p-4"
            style={{
              background: `radial-gradient(circle at 30% 25%, ${accent}24, #0B0E16 74%)`,
            }}
          >
            <div
              className="h-px w-12 opacity-60"
              style={{ backgroundColor: accent }}
            />
          </div>
        )}

        {/* Measured luminance scrims for crisp legibility */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/55 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#10141D] via-[#10141D]/35 to-transparent" />

        {/* Quiet unboxed cluster label */}
        {node.cluster && (
          <div className="pointer-events-none absolute top-3 left-3.5 font-mono text-[10px] font-medium tracking-wider text-slate-200/85">
            {node.cluster}
          </div>
        )}
      </div>

      {/* Minimal Photo-First Content: Crisp Title + 2-3 Short Stichpunkte */}
      <div className="px-4 pt-2 pb-4">
        <h3 className="font-display text-[19px] font-semibold leading-snug tracking-tight text-slate-50">
          {node.title}
        </h3>

        {node.bullets.length > 0 && (
          <ul className="mt-2.5 space-y-1.5">
            {node.bullets.slice(0, 3).map((bullet, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2 text-[13px] leading-snug text-slate-300"
              >
                <span
                  aria-hidden="true"
                  className="mt-[7px] h-px w-2.5 shrink-0 opacity-85"
                  style={{ backgroundColor: accent }}
                />
                <span>{bullet}</span>
              </li>
            ))}
          </ul>
        )}

        {/* Expandable Reading Window ("Aufklappbares Fenster") */}
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
            node.expanded ? 'mt-3.5 grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
          }`}
        >
          <div className="overflow-hidden">
            <div
              className="drawer-scroll max-h-[220px] overflow-y-auto border-t border-white/10 pt-3 pr-1 select-text"
              onWheel={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <p className="text-[13.5px] leading-relaxed text-slate-200/95">
                {node.details}
              </p>

              {connectedTitles.length > 0 && (
                <div className="mt-3 border-t border-white/8 pt-2.5 font-mono text-[10.5px] leading-relaxed text-slate-400">
                  {connectedTitles.join(' · ')}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Ultra-quiet affordance cue (no buttons!) */}
        <div className="mt-3 flex items-center justify-between font-mono text-[10px] text-slate-500 transition-colors group-hover:text-slate-300">
          <span>{node.expanded ? 'Einklappen' : 'Aufklappen für Details'}</span>
          <span
            className="h-1 w-4 rounded-full opacity-50 transition-opacity group-hover:opacity-90"
            style={{ backgroundColor: accent }}
          />
        </div>
      </div>
    </article>
  );
};
