"use client";
import { useState, type ReactNode } from "react";
import { ImageIcon, VideoIcon } from "./icons.tsx";

function Thumb({ src, type }: { src: string; type: string }) {
  const [broken, setBroken] = useState(false);
  if (broken || type === "audio") return <span className="thumb-missing" title="Preview not available">{type === "video" ? <VideoIcon /> : <ImageIcon />}</span>;
  return <img src={src} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} />;
}

/** Wraps a media count: hovering (or tabbing to) it shows up to six of the pictures. Pictures load only once it is shown. */
export function MediaPeek({ items, thumb, children }: { items: { id: string; type: string }[]; thumb: (id: string) => string; children: ReactNode }) {
  const shown = items.slice(0, 6);
  return (
    <span className="peek" tabIndex={0}>
      {children}
      <span className="peek-pop" role="tooltip">
        <span className="peek-grid">{shown.map((m) => <Thumb key={m.id} src={thumb(m.id)} type={m.type} />)}</span>
        {items.length > shown.length && <span className="peek-more">+{items.length - shown.length} more</span>}
      </span>
    </span>
  );
}
