'use client';

import { useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReferenceItem } from '../../lib/api';
import { createDepartureMotion, type DepartureMotion } from './departure-motion';
import { cityImage } from './departure-imagery';
import { paletteIdentity, nationalStyle, referenceCode, referenceMeta, type DepartureMode } from './departure-materials';

interface InstrumentProps {
  section: RefObject<HTMLElement | null>;
  header: RefObject<HTMLElement | null>;
  mode: DepartureMode;
  requestKey: string;
  items: readonly ReferenceItem[];
  shellCount: number;
  loading: boolean;
  loadingIdentity: string | undefined;
  error: string;
  selectedIndex: number;
  onSelectedIndex: (index: number) => void;
}

function CityScene({ name }: { name: string }): ReactElement {
  const image = cityImage(name);
  const [ready, setReady] = useState(false);
  return <span className="departure-city-scene" data-image-ready={ready ? '' : undefined}>
    {/* Preserve the exact licensed, resized photograph; the CSS supplies its crop and grade. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {image && <img src={image.src} alt="" draggable={false} decoding="async" referrerPolicy="no-referrer"
      onLoad={() => setReady(true)} onError={() => setReady(false)} />}
  </span>;
}

function DepartureObject({ item, mode, loadingIdentity }: { item: ReferenceItem | undefined; mode: DepartureMode; loadingIdentity: string | undefined }): ReactElement {
  const code = referenceCode(item);
  const name = item?.name ?? '';
  const meta = referenceMeta(item);
  // Empty loading shells carry only optical identity, never stale record content.
  const identity = item ? paletteIdentity(mode, item) : loadingIdentity;

  return <button type="button" className="departure-object" data-departure-shell="" tabIndex={-1}
    disabled={!item} aria-label={item ? [name, code, meta].filter(Boolean).join(', ') : 'Loading reference'}
    data-departure-country={identity === 'EU' ? undefined : identity} data-departure-palette={identity}
    style={nationalStyle(identity)}>
    <span className="departure-material" aria-hidden="true" />
    <span className="departure-decoration departure-folio-material" aria-hidden="true" />
    <span className="departure-decoration departure-city-material" aria-hidden="true" />
    <span className="departure-decoration departure-currency-material" aria-hidden="true" />
    <span className="departure-noise" aria-hidden="true" />
    <span className="departure-sheen" aria-hidden="true" />
    <span className="departure-content" aria-hidden="true">
      <span className="departure-code" data-long={(code || name).length > 6 ? '' : undefined}>{code || name}</span>
      <span className="departure-name">{code ? name : ''}</span>
      <span className="departure-meta">{meta}</span>
    </span>
    <span className="departure-tag" aria-hidden="true">
      <span className="departure-tag-shape"><span className="departure-tag-stripe" /><span className="departure-tag-hole" /></span>
      {mode === 'airports' && item && <span className="departure-tag-copy">
        <span className="departure-tag-brand">aero.</span>
        <span className="departure-tag-code" data-long={(code || name).length > 5 ? '' : undefined}>{code || name}</span>
        <span className="departure-tag-name">{code ? name : ''}</span>
        <span className="departure-tag-meta">{meta}</span><span className="departure-tag-mark">+</span>
      </span>}
    </span>
    <span className="departure-city" aria-hidden="true">
      {mode === 'cities' && item && <>
        <CityScene key={item.id + ':' + name} name={name} />
        <span className="departure-city-copy">
          <span className="departure-city-name" data-long={name.length > 18 ? '' : undefined}>{name}</span>
          <span className="departure-city-meta">{meta}</span>
        </span>
      </>}
    </span>
    {mode === 'countries' && item && <span className="departure-folio-open" aria-hidden="true">
      <span className="departure-folio-page"><span className="departure-folio-code">{code || name}</span></span>
      <span className="departure-folio-page"><span className="departure-folio-name">{name}</span><span className="departure-folio-meta">{meta}</span></span>
    </span>}
    {mode === 'currencies' && item && <span className="departure-coin-back" aria-hidden="true">
      <span className="departure-coin-name">{name}</span><span className="departure-coin-code">{code}</span><span className="departure-coin-meta">{meta}</span>
    </span>}
  </button>;
}

export function DepartureImageCredits({ items }: { items: readonly ReferenceItem[] }): ReactElement {
  return <details className="departure-credits">
    <summary>Image credits</summary>
    <div className="departure-credit-list">
      {items.map(item => {
        const asset = cityImage(item.name);
        return <p key={item.id}>{item.name} — {asset ? <>
          <a href={asset.source} target="_blank" rel="noreferrer">{asset.title} · {asset.author}</a>
          {' · '}{asset.licenseURL ? <a href={asset.licenseURL} target="_blank" rel="noreferrer">{asset.license}</a> : asset.license}
          {' · Cropped and color-graded for display.'}
        </> : 'Atmospheric fallback; no city photograph displayed.'}</p>;
      })}
    </div>
  </details>;
}

export function DepartureInstrument({ section, header, mode, requestKey, items, shellCount, loading, loadingIdentity, error,
  selectedIndex, onSelectedIndex }: InstrumentProps): ReactElement {
  const stage = useRef<HTMLDivElement>(null);
  const motion = useRef<DepartureMotion | null>(null);
  const [settledIndex, setSettledIndex] = useState(0);

  useLayoutEffect(() => {
    const stageElement = stage.current;
    const sectionElement = section.current ??
      stageElement?.closest<HTMLElement>('[data-departure]');
    const headerElement = header.current ??
      sectionElement?.querySelector<HTMLElement>('.aero-section-header');

    if (!stageElement || !sectionElement || !headerElement) return;

    const owner = createDepartureMotion(
      sectionElement,
      stageElement,
      headerElement,
      value => onSelectedIndex(value.index),
      setSettledIndex
    );
    motion.current = owner;
    return () => { owner.dispose(); motion.current = null; };
  }, [section, header, onSelectedIndex]);

  useLayoutEffect(() => {
    motion.current?.update({ mode, requestKey, pending: loading, count: items.length });
  }, [mode, requestKey, loading, items.length, shellCount]);

  const settled = items[settledIndex];
  const announcement = settled && !loading ? `${settled.name}, ${settledIndex + 1} of ${items.length}` : '';

  const status = loading ? 'Resolving reference information…' : error ? 'Reference information is temporarily unavailable.' :
    items.length === 0 ? 'No entries are available in this category.' : '';

  return <div className="departure-instrument">
    <div className="departure-environment" aria-hidden="true">
      <svg viewBox="0 0 1100 440" preserveAspectRatio="none">
        <defs>
          <radialGradient id="departure-ambient"><stop stopColor="var(--departure-secondary)" stopOpacity=".22" />
            <stop offset=".4" stopColor="var(--departure-tone)" stopOpacity=".085" /><stop offset="1" stopColor="var(--departure-tone)" stopOpacity="0" /></radialGradient>
          <linearGradient id="departure-ray"><stop stopColor="var(--departure-tone)" stopOpacity="0" />
            <stop offset=".48" stopColor="var(--departure-tone)" stopOpacity=".6" /><stop offset=".65" stopColor="#f4f7ff" stopOpacity=".35" />
            <stop offset="1" stopColor="var(--departure-secondary)" stopOpacity="0" /></linearGradient>
        </defs>
        <ellipse cx="550" cy="220" rx="510" ry="209" fill="url(#departure-ambient)" />
        <g className="departure-rays" fill="none" stroke="url(#departure-ray)"><path d="M70 255 Q550 110 1030 255" />
          <path d="M110 290 Q550 365 990 290" opacity=".35" /></g>
      </svg>
    </div>
    <div ref={stage} className="departure-stage" tabIndex={-1} role="group" aria-label="Interactive travel references"
      aria-busy={loading} data-departure-mode={mode} data-departure-ready={!loading && !error ? '' : undefined}>
      <div className="departure-atmosphere" aria-hidden="true" />
      <div className="departure-national-atmosphere" aria-hidden="true" />
      <div className="departure-world">
        {Array.from({ length: shellCount }, (_, index) => <DepartureObject key={index} mode={mode} item={items[index]} loadingIdentity={loadingIdentity} />)}
      </div>
      <p className="departure-status" role="status">{status}</p>
    </div>
    <div className="departure-controls">
      <button type="button" className="departure-arrow departure-prev" aria-label="Previous reference" disabled={loading || items.length < 2}
        onClick={() => motion.current?.move(-1)}><ChevronLeft aria-hidden="true" /></button>
      <div className="departure-progress"><span className="departure-count">{items.length
        ? `${String(Math.min(selectedIndex + 1, items.length)).padStart(2, '0')} / ${String(items.length).padStart(2, '0')}` : '— / —'}</span></div>
      <button type="button" className="departure-arrow departure-next" aria-label="Next reference" disabled={loading || items.length < 2}
        onClick={() => motion.current?.move(1)}><ChevronRight aria-hidden="true" /></button>
      <p className="sr-only" aria-live="polite" aria-atomic="true">{loading ? '' : announcement}</p>
    </div>
  </div>;
}
