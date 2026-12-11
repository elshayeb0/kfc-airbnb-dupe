'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import type { ReferenceItem, ReferenceKind } from '../../lib/api';
import { AccountPanel } from '../foundation/account-panel';
import { ReferenceDirectory } from '../foundation/reference-browser';
import { DepartureImageCredits, DepartureInstrument } from './departure-instrument';
import { atmosphereStyle, paletteIdentity, departureModes, headingStyle, isDepartureMode, type DepartureMode } from './departure-materials';
import { useDepartureReference } from './departure-reference';

const emptyItems: readonly ReferenceItem[] = [];
type Panel = 'directory' | 'account' | null;
interface RequestState { mode: DepartureMode; page: number; revision: number; heldIdentity: string | undefined }

/** GEN-01: public reference discovery; protected account actions retain their owning implementation. */
export function DeparturePreparation(): ReactElement {
  const section = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const indicator = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState<RequestState>({ mode: 'airports', page: 1, revision: 0, heldIdentity: undefined });
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [panel, setPanel] = useState<Panel>(null);
  const [attractions, setAttractions] = useState(false);
  const [attractionRequest, setAttractionRequest] = useState({ page: 1, revision: 0 });

  const result = useDepartureReference(request.mode, request.page, request.revision, true);
  const attractionResult = useDepartureReference('attractions', attractionRequest.page, attractionRequest.revision,
    panel === 'directory' && attractions);
  const items = result.data?.items ?? emptyItems;
  const selected = items[selectedIndex] ?? items[0];
  const identity = paletteIdentity(request.mode, selected) ?? (result.loading ? request.heldIdentity : undefined);
  const shellCount = result.loading ? Math.max(5, result.previousCount) : items.length;

  function chooseMode(mode: DepartureMode): void {
    setAttractions(false);
    if (mode === request.mode) return;
    setSelectedIndex(0);
    setRequest(current => ({ mode, page: 1, revision: current.revision + 1, heldIdentity: identity }));
  }

  function choosePage(page: number): void {
    setSelectedIndex(0);
    setRequest(current => ({ ...current, page, revision: current.revision + 1, heldIdentity: identity }));
  }

  function retry(): void {
    setRequest(current => ({ ...current, revision: current.revision + 1, heldIdentity: identity }));
  }

  function changeDirectoryKind(kind: ReferenceKind): void {
    if (isDepartureMode(kind)) chooseMode(kind);
    else {
      setAttractions(true);
      setAttractionRequest(current => ({ page: 1, revision: current.revision + 1 }));
    }
  }

  useLayoutEffect(() => {
    const group = tabs.current, marker = indicator.current;
    if (!group || !marker) return;
    const synchronize = (): void => {
      const selectedTab = group.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      if (!selectedTab) return;
      marker.style.width = `${selectedTab.offsetWidth}px`;
      marker.style.height = `${selectedTab.offsetHeight}px`;
      marker.style.transform = `translate(${selectedTab.offsetLeft}px,${selectedTab.offsetTop}px)`;
    };
    const observer = new ResizeObserver(synchronize);
    observer.observe(group);
    synchronize();
    return () => observer.disconnect();
  }, [request.mode]);

  useEffect(() => {
    let frame: number | null = null;
    const respectAccountAnchor = (): void => {
      if (location.hash !== '#account') return;
      setPanel('account');
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => document.getElementById('account')?.scrollIntoView({ block: 'start' }));
    };
    // The initial hash may point to the collapsed account; reveal it first.
    frame = requestAnimationFrame(respectAccountAnchor);
    window.addEventListener('hashchange', respectAccountAnchor);
    return () => {
      window.removeEventListener('hashchange', respectAccountAnchor);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);

  const directoryResult = attractions ? attractionResult : result;
  const directoryPage = attractions ? attractionRequest.page : request.page;

  return <section ref={section} className="aero-home-section aero-utilities" data-departure=""
    data-departure-mode={request.mode} data-departure-palette={identity}
    style={atmosphereStyle(identity)} aria-labelledby="discover-title">
    <header ref={header} className="aero-section-header">
      <h2 id="discover-title" tabIndex={-1}><span className="departure-word">Before</span>{' '}
        <em className="departure-word" style={headingStyle(identity)}>you go.</em></h2>
      <p className="departure-intro">A little curiosity takes you a long way.</p>
    </header>
    <div className="aero-utility-grid">
      <div className="departure-root">
        <DepartureInstrument section={section} header={header} mode={request.mode} requestKey={result.key}
          items={items} shellCount={shellCount} loading={result.loading} error={result.error}
          loadingIdentity={result.loading ? identity : undefined}
          selectedIndex={selectedIndex} onSelectedIndex={setSelectedIndex} />
        <div ref={tabs} className="departure-categories" role="group" aria-label="Travel reference categories">
          <div ref={indicator} className="departure-indicator" aria-hidden="true" />
          {departureModes.map(mode => <button type="button" className="departure-tab" key={mode}
            aria-pressed={request.mode === mode} onClick={() => chooseMode(mode)}>{mode.charAt(0).toUpperCase() + mode.slice(1)}</button>)}
        </div>
        {result.error && <button type="button" className="secondary departure-retry" onClick={retry}>Reload reference information</button>}
        {result.data && result.data.total > result.data.pageSize && <nav className="departure-pagination" aria-label="Instrument reference pages">
          <button type="button" className="secondary" disabled={request.page <= 1} onClick={() => choosePage(request.page - 1)}>Previous page</button>
          <span>Page {result.data.page} of {Math.ceil(result.data.total / result.data.pageSize)}</span>
          <button type="button" className="secondary" disabled={request.page * result.data.pageSize >= result.data.total}
            onClick={() => choosePage(request.page + 1)}>Next page</button>
        </nav>}
        <div className="departure-secondary-actions">
          <button type="button" className="departure-directory" aria-controls="departure-directory" aria-expanded={panel === 'directory'}
            onClick={() => { if (panel !== 'directory' && attractions) setAttractionRequest(current => ({ ...current, revision: current.revision + 1 })); setPanel(current => current === 'directory' ? null : 'directory'); }}>
            Full reference directory <span aria-hidden="true">↗</span></button>
          <button type="button" className="departure-account" aria-controls="account" aria-expanded={panel === 'account'}
            onClick={() => setPanel(current => current === 'account' ? null : 'account')}>Your aero account <span aria-hidden="true">↗</span></button>
        </div>
        {request.mode === 'cities' && !result.loading && items.length > 0 && <DepartureImageCredits items={items} />}
      </div>
      <div id="departure-directory" className="departure-panel" hidden={panel !== 'directory'}>
        <ReferenceDirectory kind={attractions ? 'attractions' : request.mode} page={directoryPage}
          data={directoryResult.data} loading={directoryResult.loading} error={directoryResult.error}
          onKindChange={changeDirectoryKind}
          onPageChange={page => attractions
            ? setAttractionRequest(current => ({ page, revision: current.revision + 1 })) : choosePage(page)}
          onRetry={() => attractions ? setAttractionRequest(current => ({ ...current, revision: current.revision + 1 })) : retry()} />
      </div>
      <section id="account" className="aero-home-account departure-panel" aria-label="Your account" hidden={panel !== 'account'}>
        <AccountPanel />
      </section>
    </div>
  </section>;
}
