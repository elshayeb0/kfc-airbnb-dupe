'use client';

import Image from 'next/image';
import { useState, useSyncExternalStore, type ReactElement } from 'react';
import type { JourneyTheme } from './journey-destinations';
import styles from './studio-workspace.module.css';

interface BackdropState {
  current: string | null;
  previous: string | null;
  settled: boolean;
  failed: boolean;
}

function observeLightScheme(listener: () => void): () => void {
  const preference = window.matchMedia('(prefers-color-scheme: light)');
  preference.addEventListener('change', listener);
  return () => preference.removeEventListener('change', listener);
}

function prefersLight(): boolean {
  return window.matchMedia('(prefers-color-scheme: light)').matches;
}

export function JourneyBackdrop({ dusk, daybreak, theme }: { dusk: string | null; daybreak: string | undefined; theme: JourneyTheme }): ReactElement {
  const systemLight = useSyncExternalStore(observeLightScheme, prefersLight, () => false);
  const daylight = theme === 'daybreak' || (theme === 'system' && systemLight);
  const src = daylight && daybreak ? daybreak : dusk;
  const [layer, setLayer] = useState<BackdropState>({ current: src, previous: null, settled: false, failed: false });
  if (layer.current !== src) {
    setLayer({ current: src, previous: layer.settled && !layer.failed ? layer.current : layer.previous, settled: src === null, failed: false });
  }

  function settle(current: string, failed: boolean): void {
    setLayer(value => value.current === current ? { ...value, settled: true, failed } : value);
  }

  const current = layer.current;
  return <div className={styles.backdrop} data-daybreak-photo={Boolean(daybreak && daylight)} aria-hidden="true">
    {layer.previous && layer.previous !== layer.current && <div key={`previous:${layer.previous}`} className={styles.photoLayer} data-visible={!layer.settled}>
      <Image src={layer.previous} alt="" fill sizes="(max-width: 680px) 100vw, (max-width: 1800px) 88vw, 1580px" />
    </div>}
    {current && !layer.failed && <div key={`current:${current}`} className={styles.photoLayer} data-visible={layer.settled || !layer.previous}>
      <Image src={current} alt="" fill sizes="(max-width: 680px) 100vw, (max-width: 1800px) 88vw, 1580px"
        loading="eager" fetchPriority="high" onLoad={() => settle(current, false)} onError={() => settle(current, true)} />
    </div>}
  </div>;
}
