'use client';

import dynamic from 'next/dynamic';
import {
  useEffect,
  useRef,
  useState,
  type ReactElement
} from 'react';

const EarthScene = dynamic(
  () => import('./earth-scene'),
  { ssr: false }
);

function supportsScene(): boolean {
  if (
    window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches
  ) return false;

  const device = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };

  if (
    device.connection?.saveData ||
    (device.deviceMemory !== undefined &&
      device.deviceMemory < 4)
  ) return false;

  const probe = document
    .createElement('canvas')
    .getContext('webgl2', { failIfMajorPerformanceCaveat: true });

  if (!probe) return false;

  // Some browsers admit a software context even with failIfMajorPerformanceCaveat.
  const info = probe.getExtension('WEBGL_debug_renderer_info');
  const renderer: unknown = info ? probe.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
  probe.getExtension('WEBGL_lose_context')
    ?.loseContext();

  return typeof renderer !== 'string'
    || !/swiftshader|llvmpipe|softpipe|basic render driver|software rasterizer/i.test(renderer);
}

export default function GlobeEnhancement(): ReactElement {
  const marker = useRef<HTMLDivElement>(null);
  const progress = useRef(0);

  const [render, setRender] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const node = marker.current;
    if (!node) return;

    const track = node.closest<HTMLElement>('.aero-discovery-stage');
    const hero = track?.querySelector<HTMLElement>('.aero-hero');

    if (!track || !hero) return;

    const measure = (): void => {
      const height = hero.getBoundingClientRect().height;

      if (height > 0) {
        const value = height + 'px';

        if (
          track.style.getPropertyValue(
            '--aero-arrival-height'
          ) !== value
        ) {
          track.style.setProperty(
            '--aero-arrival-height',
            value
          );
        }
      }
    };

    const receiveProgress = (): void => {
      const value = Number(
        node.dataset.orbitProgress ?? 0
      );

      progress.current = Number.isFinite(value)
        ? Math.max(0, Math.min(1, value))
        : 0;
    };

    const resize = new ResizeObserver(measure);

    resize.observe(hero);
    measure();

    receiveProgress();

    node.addEventListener(
      'aero:orbit-scroll',
      receiveProgress
    );

    return () => {
      resize.disconnect();

      node.removeEventListener(
        'aero:orbit-scroll',
        receiveProgress
      );

      track.style.removeProperty(
        '--aero-arrival-height'
      );
    };
  }, []);

  useEffect(() => {
    const node = marker.current;
    if (!node) return;

    let activated = false;

    const media = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    );

    const update = (): void => {
      if (activated) setRender(supportsScene());
    };

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;

        activated = true;
        observer.disconnect();
        update();
      }
    );

    observer.observe(node);
    media.addEventListener('change', update);

    return () => {
      observer.disconnect();
      media.removeEventListener('change', update);
    };
  }, []);

  return (
    <div
      className="aero-globe-layer"
      ref={marker}
      data-ready={render && ready}
    >
      {render && (
        <EarthScene
          marker={marker}
          progress={progress}
          onReady={setReady}
        />
      )}
    </div>
  );
}
