'use client';

import { useEffect, useRef } from 'react';

/**
 * Coordinates decorative photography with a functional
 * workspace without coupling layout to destination assets.
 */
export function useWorkspaceBackdrop() {
  const sceneRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scene = sceneRef.current;
    const frame = frameRef.current;

    if (!scene || !frame) return;

    const properties = [
      '--aero-backdrop-width',
      '--aero-backdrop-height',
      '--aero-backdrop-top',
      '--aero-backdrop-right',
    ];

    const sync = () => {
      const s = scene.getBoundingClientRect();
      const f = frame.getBoundingClientRect();

      if (!f.width || !f.height) return;

      const height = Math.min(
        f.height * 0.92,
        f.width * 0.74 * 2 / 3
      );

      const width = height * 1.5;

      const bottom = Math.min(
        s.height,
        f.bottom - s.top + f.height * 0.04
      );

      const right = Math.max(
        0,
        s.right - f.right - f.width * 0.08
      );

      const top = Math.max(0, bottom - height);

      const values = [width, height, top, right];

      properties.forEach((property, index) => {
        scene.style.setProperty(
          property, `${values[index]}px`
        );
      });

      scene.dataset.workspaceBackdropReady = 'true';
    };

    const observer = new ResizeObserver(sync);

    observer.observe(scene);
    observer.observe(frame);

    window.addEventListener('resize', sync);

    sync();

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', sync);

      properties.forEach(property => {
        scene.style.removeProperty(property);
      });

      delete scene.dataset.workspaceBackdropReady;
    };
  }, []);

  return { sceneRef, frameRef };
}
