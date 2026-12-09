'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type MouseEvent, type ReactElement } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { BearingArtwork } from './bearing-artwork';
import { bearings, nearestBearing, shortestBearingDelta } from './bearing-directions';

interface BearingInstrumentProps {
  active: number;
  onSelect: (index: number) => void;
}
interface Gesture { id: number; x: number; y: number; moved: boolean }

function pointerBearing(event: { clientX: number; clientY: number }, dial: HTMLButtonElement): number | null {
  const rect = dial.getBoundingClientRect();
  const x = event.clientX - rect.left - rect.width / 2;
  const y = event.clientY - rect.top - rect.height / 2;
  if (Math.hypot(x, y) < rect.width * .06) return null;
  return Math.atan2(x, -y) * 180 / Math.PI;
}

export function BearingInstrument({ active, onSelect }: BearingInstrumentProps): ReactElement {
  const dial = useRef<HTMLButtonElement>(null);
  const optics = useRef<HTMLSpanElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const angleRef = useRef(bearings[0]!.angle);
  const [angle, setAngle] = useState(bearings[0]!.angle);
  const [dragging, setDragging] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const route = bearings[active] ?? bearings[0]!;

  function rotate(value: number): void {
    angleRef.current += shortestBearingDelta(value - angleRef.current);
    setAngle(angleRef.current);
  }

  function select(index: number, announce: boolean): void {
    const next = bearings[index];
    if (!next) return;
    rotate(next.angle);
    onSelect(index);
    if (announce) setAnnouncement(`${next.name} selected. ${next.description}`);
  }

  function down(event: PointerEvent<HTMLButtonElement>): void {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLButtonElement>): void {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 6) return;
    const next = pointerBearing(event, event.currentTarget);
    if (next === null) return;
    current.moved = true;
    setDragging(true);
    rotate(next);
    onSelect(nearestBearing(angleRef.current));
  }

  function finish(event: PointerEvent<HTMLButtonElement>): void {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(current.id)) event.currentTarget.releasePointerCapture(current.id);
    if (current.moved) {
      suppressClick.current = true;
      select(nearestBearing(angleRef.current), true);
    }
  }

  function click(event: MouseEvent<HTMLButtonElement>): void {
    if (suppressClick.current && event.detail !== 0) { suppressClick.current = false; return; }
    if (event.detail === 0) { select((active + 1) % bearings.length, true); return; }
    const next = pointerBearing(event, event.currentTarget);
    if (next !== null) select(nearestBearing(next), true);
  }

  function keydown(event: KeyboardEvent<HTMLButtonElement>): void {
    let next: number;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowDown': next = (active + 1) % bearings.length; break;
      case 'ArrowLeft': case 'ArrowUp': next = (active - 1 + bearings.length) % bearings.length; break;
      case 'Home': next = 0; break;
      case 'End': next = bearings.length - 1; break;
      default: return;
    }
    event.preventDefault();
    select(next, true);
  }

  function resetOptics(): void {
    const element = optics.current;
    if (!element) return;
    element.style.removeProperty('--bearing-rx');
    element.style.removeProperty('--bearing-ry');
    element.style.removeProperty('--bearing-light-x');
    element.style.removeProperty('--bearing-light-y');
  }

  function light(event: PointerEvent<HTMLDivElement>): void {
    if (event.pointerType === 'touch' || matchMedia('(prefers-reduced-motion: reduce)').matches ||
      matchMedia('(forced-colors: active)').matches || !dial.current || !optics.current) return;
    const bounds = dial.current.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = Math.max(-1, Math.min(1, (event.clientX - bounds.left) / bounds.width * 2 - 1));
    const y = Math.max(-1, Math.min(1, (event.clientY - bounds.top) / bounds.height * 2 - 1));
    optics.current.style.setProperty('--bearing-rx', `${-y * 5}deg`);
    optics.current.style.setProperty('--bearing-ry', `${x * 7}deg`);
    optics.current.style.setProperty('--bearing-light-x', `${50 + x * 32}%`);
    optics.current.style.setProperty('--bearing-light-y', `${35 + y * 24}%`);
  }

  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const forced = matchMedia('(forced-colors: active)');
    const abort = new AbortController();
    const options = { signal: abort.signal };
    const cancel = (): void => {
      const current = gesture.current;
      gesture.current = null;
      if (!current) return;
      setDragging(false);
      if (dial.current?.hasPointerCapture(current.id)) dial.current.releasePointerCapture(current.id);
      if (current.moved) {
        const index = nearestBearing(angleRef.current);
        const next = bearings[index]!;
        angleRef.current += shortestBearingDelta(next.angle - angleRef.current);
        setAngle(angleRef.current);
        onSelect(index);
        suppressClick.current = true;
      }
    };
    window.addEventListener('blur', cancel, options);
    reduced.addEventListener('change', resetOptics, options);
    forced.addEventListener('change', resetOptics, options);
    return () => abort.abort();
  }, [onSelect]);

  return <div className="bearing-instrument" data-dragging={dragging ? '' : undefined}
    style={{ '--bearing-angle': `${angle}deg` } as CSSProperties}>
    <div className="bearing-atmosphere" aria-hidden="true" />
    <div className="bearing-field" onPointerMove={light} onPointerLeave={resetOptics}>
      <button ref={dial} type="button" className="bearing-dial"
        aria-label={`${route.name} selected. Use arrow keys or drag to change direction.`}
        onPointerDown={down} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}
        onLostPointerCapture={finish} onClick={click} onKeyDown={keydown}>
        <span ref={optics} className="bearing-optics" aria-hidden="true">
          <BearingArtwork active={active} />
          <span className="bearing-reflection" />
        </span>
      </button>
      <nav className="bearing-routes" aria-label="Choose your next destination">
        {bearings.map((item, index) => <Link key={item.href} href={item.href} data-bearing-route={index}
          data-active={active === index ? '' : undefined}
          onPointerEnter={event => { if (!gesture.current && event.pointerType !== 'touch') select(index, false); }}
          onFocus={() => { if (!gesture.current) select(index, true); }}>
          <span className="bearing-route-dot" aria-hidden="true" />{item.name}
        </Link>)}
      </nav>
    </div>
    <div className="bearing-context">
      <p className="bearing-instruction">Drag to find your bearing</p>
      <Link className="bearing-action" href={route.href}>{route.action}<ArrowUpRight size={15} aria-hidden="true" /></Link>
      <p className="bearing-description">{route.description}</p>
      <span className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>
    </div>
  </div>;
}
