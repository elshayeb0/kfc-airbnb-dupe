'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

const EarthScene = dynamic(() => import('./earth-scene'), { ssr: false });

gsap.registerPlugin(useGSAP, ScrollTrigger);

function supportsScene(): boolean {
  if (window.matchMedia('(prefers-reduced-motion: reduce), (max-width: 680px)').matches) return false;
  const navigatorWithMemory = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  if (navigatorWithMemory.connection?.saveData || (navigatorWithMemory.deviceMemory !== undefined && navigatorWithMemory.deviceMemory < 4)) return false;
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe) return false;
  probe.getExtension('WEBGL_lose_context')?.loseContext();
  return true;
}

export default function GlobeEnhancement(): ReactElement {
  const marker = useRef<HTMLDivElement>(null);
  const [render, setRender] = useState<boolean>(false);
  const [ready, setReady] = useState<boolean>(false);
  const progress = useRef<number>(0);

  useEffect((): (() => void) => {
    const node = marker.current;
    if (!node) return (): void => {};
    const media = window.matchMedia('(prefers-reduced-motion: reduce), (max-width: 680px)');
    const observer = new IntersectionObserver(([entry]): void => {
      if (entry?.isIntersecting) setRender(supportsScene());
    });
    const change = (): void => setRender(supportsScene());
    observer.observe(node);
    media.addEventListener('change', change);
    return (): void => { observer.disconnect(); media.removeEventListener('change', change); };
  }, []);

  useGSAP((): void => {
    if (!render || !marker.current) return;
    ScrollTrigger.create({
      trigger: marker.current.closest('.aero-hero'),
      start: 'top top', end: 'bottom top',
      onUpdate: (state): void => {
        progress.current = state.progress;
        marker.current?.dispatchEvent(new Event('aero:orbit-scroll'));
      },
    });
  }, { scope: marker, dependencies: [render], revertOnUpdate: true });

  return <div className="aero-globe-layer" ref={marker} data-ready={render && ready}>
    {render && <EarthScene marker={marker} progress={progress} onReady={setReady} />}
  </div>;
}
