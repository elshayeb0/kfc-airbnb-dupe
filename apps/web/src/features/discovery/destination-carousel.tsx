'use client';

import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import styles from './orbital-gallery.module.css';

gsap.registerPlugin(useGSAP);

interface Destination {
  name: string;
  country: string;
  character: string;
  image: string;
}

const destinations: readonly Destination[] = [
  {
    name: 'The Dolomites', country: 'Italy', character: 'Alpine lakes and limestone peaks',
    image: '/art/dolomites.jpg',
  },
  {
    name: 'Santorini', country: 'Greece', character: 'Clifftop villages above the Aegean',
    image: '/art/santorini.jpg',
  },
  {
    name: 'The Sinai coast', country: 'Egypt', character: 'Desert ridges and Red Sea shores',
    image: '/art/aero-sinai-coast.webp',
  },
];

const count: number = destinations.length;
const step: number = Math.PI * 2 / count;

function wrap(index: number): number {
  return ((index % count) + count) % count;
}

interface Drag {
  id: number;
  startX: number;
  startY: number;
  startPosition: number;
  lastX: number;
  lastTime: number;
  velocity: number;
  moving: boolean;
}

export function DestinationCarousel({ heading }: Readonly<{ heading: ReactNode }>): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const selection = useRef(0);
  const gestureSeen = useRef(false);
  const choose = useRef<((index: number) => void) | null>(null);
  const [active, setActive] = useState(0);
  const destination = destinations[active]!;

  useGSAP(() => {
    const element = root.current;
    const viewport = stage.current;
    if (!element || !viewport) return;

    const media = gsap.matchMedia();
    media.add('(min-width: 901px) and (prefers-reduced-motion: no-preference) and (forced-colors: none)', () => {
      const frames = Array.from(viewport.querySelectorAll<HTMLElement>('[data-orbit-frame]'));
      let position = selection.current;
      let target = position;
      let velocity = 0;
      let running = false;
      let drag: Drag | null = null;
      let suppressClickUntil = 0;
      let width = viewport.clientWidth;

      const paint = (): void => {
        const radius = width * .46;
        frames.forEach((frame, index) => {
          const angle = (index - position) * step;
          const depth = Math.cos(angle);
          const side = Math.sin(angle);
          frame.style.transform = `translate3d(${side * radius}px, ${side * 38 + (1 - depth) * 18}px, ${(depth - 1) * radius * .72}px) rotateY(${-side * 34}deg) rotateZ(${side * 5}deg)`;
          frame.style.zIndex = String(Math.round((depth + 1) * 100));
          frame.style.opacity = String(.64 + .36 * (depth + 1) / 2);
        });
      };

      const stop = (): void => {
        if (running) gsap.ticker.remove(tick);
        running = false;
      };

      // A damped spring starts with the measured release velocity.
      function tick(_time: number, deltaMs: number): void {
        const dt = Math.min(deltaMs / 1000, .032) / 2;
        for (let i = 0; i < 2; i += 1) {
          velocity += ((target - position) * 110 - velocity * 19) * dt;
          position += velocity * dt;
        }
        if (Math.abs(target - position) < .001 && Math.abs(velocity) < .015) {
          position = wrap(target);
          target = position;
          velocity = 0;
          stop();
        }
        paint();
      }

      const settle = (next: number, releaseVelocity: number): void => {
        target = Math.round(next);
        velocity = gsap.utils.clamp(-8, 8, releaseVelocity);
        selection.current = wrap(target);
        setActive(selection.current);
        if (!running) {
          running = true;
          gsap.ticker.add(tick);
        }
      };

      choose.current = (index: number): void => {
        const normalized = wrap(index);
        const nearest = normalized + Math.round((position - normalized) / count) * count;
        settle(nearest, running ? velocity : 0);
      };

      const down = (event: PointerEvent): void => {
        if (!event.isPrimary || event.button !== 0) return;
        stop();
        suppressClickUntil = 0;
        drag = {
          id: event.pointerId, startX: event.clientX, startY: event.clientY,
          startPosition: position, lastX: event.clientX, lastTime: performance.now(),
          velocity: 0, moving: false,
        };
      };

      const move = (event: PointerEvent): void => {
        if (!drag || drag.id !== event.pointerId) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.moving) {
          if (Math.abs(dy) > 9 && Math.abs(dy) > Math.abs(dx)) {
            drag = null;
            settle(Math.round(position), 0);
            return;
          }
          if (Math.abs(dx) < 7) return;
          drag.moving = true;
          viewport.setPointerCapture(event.pointerId);
          viewport.dataset.dragging = 'true';
        }
        const now = performance.now();
        const distance = Math.max(220, width * .30);
        const sample = -(event.clientX - drag.lastX) / distance / Math.max(.008, (now - drag.lastTime) / 1000);
        drag.velocity = drag.velocity * .35 + sample * .65;
        drag.lastX = event.clientX;
        drag.lastTime = now;
        position = drag.startPosition - dx / distance;
        paint();
        if (event.cancelable) event.preventDefault();
      };

      const finish = (event: PointerEvent): void => {
        if (!drag || drag.id !== event.pointerId) return;
        const moved = drag.moving;
        const released = event.type === 'pointerup';
        const speed = moved && released && performance.now() - drag.lastTime < 100
          ? gsap.utils.clamp(-8, 8, drag.velocity) : 0;
        drag = null;
        delete viewport.dataset.dragging;
        if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
        if (moved) suppressClickUntil = performance.now() + 350;
        settle(Math.round(position + gsap.utils.clamp(-1.2, 1.2, speed * .18)), speed);
      };

      const leave = (event: PointerEvent): void => {
        if (drag && !drag.moving) finish(event);
      };

      const blockDragClick = (event: MouseEvent): void => {
        if (event.detail !== 0 && performance.now() < suppressClickUntil) {
          event.preventDefault();
          event.stopPropagation();
        }
      };

      const resize = new ResizeObserver(() => {
        width = viewport.clientWidth;
        paint();
      });
      const visibility = (): void => {
        if (document.hidden) {
          drag = null;
          delete viewport.dataset.dragging;
          stop();
          position = selection.current;
          target = position;
          velocity = 0;
          paint();
        }
      };

      // A finite invitation, never a perpetual animation.
      const finishGesture = (): void => {
        gestureSeen.current = true;
        element.dataset.gesture = 'complete';
        hintObserver.disconnect();
      };
      const hintObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.intersectionRatio >= .65) && !gestureSeen.current) {
          gestureSeen.current = true;
          element.dataset.gesture = 'ready';
          hintObserver.disconnect();
        }
      }, { threshold: .65 });
      if (!gestureSeen.current) hintObserver.observe(viewport);
      element.addEventListener('pointerdown', finishGesture);
      element.addEventListener('keydown', finishGesture);

      element.dataset.orbitalEnhanced = 'true';
      paint();
      resize.observe(viewport);
      viewport.addEventListener('pointerdown', down);
      viewport.addEventListener('pointermove', move);
      viewport.addEventListener('pointerup', finish);
      viewport.addEventListener('pointercancel', finish);
      viewport.addEventListener('lostpointercapture', finish);
      viewport.addEventListener('pointerleave', leave);
      viewport.addEventListener('click', blockDragClick, true);
      document.addEventListener('visibilitychange', visibility);

      return () => {
        stop();
        choose.current = null;
        resize.disconnect();
        hintObserver.disconnect();
        element.removeEventListener('pointerdown', finishGesture);
        element.removeEventListener('keydown', finishGesture);
        delete element.dataset.gesture;
        delete element.dataset.orbitalEnhanced;
        delete viewport.dataset.dragging;
        viewport.removeEventListener('pointerdown', down);
        viewport.removeEventListener('pointermove', move);
        viewport.removeEventListener('pointerup', finish);
        viewport.removeEventListener('pointercancel', finish);
        viewport.removeEventListener('lostpointercapture', finish);
        viewport.removeEventListener('pointerleave', leave);
        viewport.removeEventListener('click', blockDragClick, true);
        document.removeEventListener('visibilitychange', visibility);
        if (drag && viewport.hasPointerCapture(drag.id)) viewport.releasePointerCapture(drag.id);
        frames.forEach(frame => {
          frame.style.removeProperty('transform');
          frame.style.removeProperty('z-index');
          frame.style.removeProperty('opacity');
        });
      };
    }, element);
    return () => media.revert();
  }, { scope: root });

  function select(index: number): void {
    choose.current?.(index);
  }

  return <div ref={root} className={styles.gallery} data-orbital-gallery data-active={active}
    role="group" aria-label="Destination gallery">
    <div className={styles.intro}>
      {heading}
    </div>

    <div className={styles.handoff} data-aero-gallery-handoff>
      <div className={styles.space}>

        <div ref={stage} id="destination-track" className={styles.stage} role="group" aria-label="Destination photographs">
          {destinations.map((item, index) => <figure key={item.name} className={styles.frame} data-orbit-frame
            data-selected={index === active}>
            <div className={styles.photo} style={{ backgroundImage: `url('${item.image}')` }} aria-hidden="true" />
            <div className={styles.frameLabel} aria-hidden="true"><span>0{index + 1} / {item.country}</span><span>{item.name}</span></div>
            <button className={styles.focusPhoto} type="button" aria-label={`Focus ${item.name}, ${item.country}`}
              aria-pressed={index === active}
              onFocus={event => {
                if (event.currentTarget.matches(':focus-visible') && index !== active) select(index);
              }}
              onClick={() => select(index)} />
            <figcaption className={styles.staticCaption}>
              <p>{item.country}</p><h3>{item.name}</h3><p>{item.character}</p>
            </figcaption>
          </figure>)}
        </div>
      </div>

      <div className={styles.console}>
        <div className={styles.controls}>
          <span className={styles.instruction}>Drag to orbit</span>
          <div className={styles.navigation}>
            <button type="button" aria-label="Previous destination" aria-controls="destination-track"
              onClick={() => select(active - 1)}><ArrowLeft size={20} aria-hidden="true" /></button>
            {destinations.map((item, index) => <button key={item.name} type="button"
              className={styles.index} aria-label={`Show ${item.name}`} aria-pressed={index === active}
              onClick={() => select(index)}>0{index + 1}</button>)}
            <button type="button" aria-label="Next destination" aria-controls="destination-track"
              onClick={() => select(active + 1)}><ArrowRight size={20} aria-hidden="true" /></button>
          </div>
        </div>
        <div className={styles.description} role="status" aria-atomic="true">
          <span>{destination.country} · 0{active + 1} / 0{count}</span>
          <h3>{destination.name}</h3><p>{destination.character}</p>
        </div>
      </div>
    </div>
  </div>;
}
