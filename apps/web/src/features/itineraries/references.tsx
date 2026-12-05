'use client';

import { createContext, useContext, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { type ReferenceItem, type ReferenceKind } from '../../lib/api';
import { referenceOptions } from '../../lib/planner-api';
import { requestMessage } from './workflow';

type Catalog = Partial<Record<ReferenceKind, { items: ReferenceItem[]; error?: string }>>;
const ReferenceContext = createContext<Catalog>({});
const kinds: ReferenceKind[] = ['cities', 'countries', 'airports', 'attractions', 'currencies'];

export function PlannerReferences({ children }: { children: ReactNode }): ReactElement {
  const [catalog, setCatalog] = useState<Catalog>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    for (const kind of kinds) {
      referenceOptions(kind, controller.signal).then(items => {
        if (!controller.signal.aborted) setCatalog(current => ({ ...current, [kind]: { items } }));
      }, (error: unknown) => {
        if (!controller.signal.aborted) setCatalog(current => ({ ...current, [kind]: { items: [], error: requestMessage(error) } }));
      });
    }
    return () => controller.abort();
  }, [attempt]);
  const failures = Object.entries(catalog).filter(([, result]) => result.error);
  return <ReferenceContext.Provider value={catalog}>{failures.length > 0 && <div className="notice error" role="alert">{failures.map(([kind, result]) => <p key={kind}>Could not load {kind}. {result.error}</p>)}<button onClick={() => setAttempt(current => current + 1)}>Retry reference lists</button></div>}{children}</ReferenceContext.Provider>;
}

export function usePlaceName(kind: ReferenceKind): (id: string) => string {
  const items = useContext(ReferenceContext)[kind]?.items;
  return id => items?.find(item => item.id === id)?.name ?? id;
}

export function RefSelect({ kind, name, label, initial, required, filter, multiple }: {
  kind: ReferenceKind; name: string; label: string; initial?: string | string[]; required?: boolean; filter?: (item: ReferenceItem) => boolean; multiple?: boolean;
}): ReactElement {
  const list = useContext(ReferenceContext)[kind];
  return <label>{label}<select key={list ? 'ready' : 'loading'} name={name} defaultValue={initial ?? (multiple ? [] : '')} required={required} multiple={multiple} size={multiple ? 5 : undefined}>
    {!multiple && <option value="">{list ? (required ? 'Choose an option' : 'Any / none') : 'Loading…'}</option>}
    {(list?.items ?? []).filter(item => !filter || filter(item)).map(item => <option key={item.id} value={item.id}>{item.name} ({item.id})</option>)}
  </select></label>;
}
