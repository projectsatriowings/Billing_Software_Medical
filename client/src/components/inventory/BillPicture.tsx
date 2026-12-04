import React, { useEffect, useRef, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import type { BillReading } from '../../../../shared/billReading.ts';

const ZOOMS = [1, 1.4, 1.9, 2.6];

/** The photo of the bill, scrolled to the line of the row the user is at, so values can be compared without the paper. */
export const BillPicture: React.FC<{ reading: BillReading; line: number | null }> = ({ reading, line }) => {
  const [open, setOpen] = useState(true);
  const [zoom, setZoom] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  const place = line === null ? null : reading.places[line] ?? null;

  useEffect(() => {
    const b = box.current;
    const m = mark.current;
    if (!b || !m) return;
    const top = m.getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop;
    b.scrollTo({ top: top - b.clientHeight / 2 + m.offsetHeight / 2, behavior: 'smooth' });
  }, [place, zoom, open]);

  return (
    <section className="bs-picture" aria-label="Picture of the bill">
      <div className="bs-picture-bar">
        <strong>Your bill</strong>
        <span>{place ? 'The marked line is the row you are at.' : 'Click a row below to see its line here.'}</span>
        {open && (
          <>
            <button type="button" className="ps-icon-btn" title="Smaller" aria-label="Smaller picture" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}><ZoomOut size={16} /></button>
            <button type="button" className="ps-icon-btn" title="Larger" aria-label="Larger picture" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}><ZoomIn size={16} /></button>
          </>
        )}
        <button type="button" className="ps-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      </div>
      {open && (
        <div className="bs-picture-box" ref={box} tabIndex={0}>
          {reading.pages.map((src, i) => (
            <div key={i} className="bs-picture-page" style={{ width: `${ZOOMS[zoom] * 100}%` }}>
              <img src={src} alt={`Page ${i + 1} of the bill`} />
              {place?.page === i && <div ref={mark} className="bs-picture-mark" style={{ top: `calc(${place.y0 * 100}% - 5px)`, height: `calc(${(place.y1 - place.y0) * 100}% + 10px)` }} />}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
