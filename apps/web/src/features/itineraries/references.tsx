'use client';

import { ValidatedSelect } from '../foundation/validation-scope';

import { createContext, useContext, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { Checkbox, Input, SelectionGroup, type ControlAppearance } from '../../components/ui/form-controls';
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

export function RefSelect({ kind, name, label, initial, required, filter, multiple, errorId, validationField, appearance = 'legacy' }: {
  kind: ReferenceKind; name: string; label: string; initial?: string | string[]; required?: boolean; filter?: (item: ReferenceItem) => boolean; multiple?: boolean; errorId?: string; validationField?: string; appearance?: ControlAppearance;
}): ReactElement {
  const list = useContext(ReferenceContext)[kind];
  return <label>{label}<ValidatedSelect validationField={validationField} appearance={appearance} key={list ? 'ready' : 'loading'} name={name} defaultValue={initial ?? (multiple ? [] : '')} required={required} multiple={multiple} size={multiple ? 5 : undefined} aria-invalid={errorId ? true : undefined} aria-describedby={errorId}>
    {!multiple && <option value="">{list ? (required ? 'Choose an option' : 'Any / none') : 'Loading…'}</option>}
    {(list?.items ?? []).filter(item => !filter || filter(item)).map(item => {
      const text: string = kind === 'attractions' ? item.name
        : kind === 'currencies' ? `${item.id} — ${item.name}` : `${item.name} (${item.id})`;
      return <option key={item.id} value={item.id}>{text}</option>;
    })}
  </ValidatedSelect></label>;
}

/** Native named checkboxes preserve repeated FormData values; the search is only a filter. */
export function DestinationPicker({
  name, initial, errorId, appearance = 'legacy'
}: {
  name: string;
  initial?: string[];
  errorId?: string;
  appearance?: ControlAppearance;
}): ReactElement {
  const list = useContext(ReferenceContext).countries;
  const [selected, setSelected] = useState<string[]>(() => initial ?? []);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const options = (list?.items ?? []).map(item => ({ id: item.id, name: item.name }));
  for (const code of selected) if (!options.some(item => item.id === code)) options.push({ id: code, name: code });
  const matches = (item: { id: string; name: string }): boolean => `${item.name} ${item.id}`.toLowerCase().includes(query.trim().toLowerCase());

  useEffect(() => {
    search.current?.setCustomValidity(selected.length ? '' : 'Choose at least one destination country.');
  }, [selected]);
  useEffect(() => {
    const form = search.current?.form;
    if (!form) return;
    const reset = (): void => { setSelected(initial ?? []); setQuery(''); };
    form.addEventListener('reset', reset);
    return () => form.removeEventListener('reset', reset);
  }, [initial]);

  function toggle(code: string): void {
    setSelected(current => current.includes(code) ? current.filter(item => item !== code) : [...current, code]);
  }

  return <SelectionGroup appearance={appearance} className="aero-destination-picker" aria-describedby={errorId}>
    <legend>Destination countries</legend>
    <div className="aero-picker-chips">{selected.map(code => <button className="secondary" key={code} type="button" onClick={() => { toggle(code); search.current?.focus(); }} aria-label={`Remove ${options.find(item => item.id === code)?.name ?? code}`}>
      {options.find(item => item.id === code)?.name ?? code}<X size={14} aria-hidden="true" />
    </button>)}</div>
    <label className="aero-picker-search" htmlFor={`${id}-search`}><Search size={17} aria-hidden="true" /><span>Find a country</span></label>
    <Input appearance={appearance} ref={search} id={`${id}-search`} type="search" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} aria-invalid={errorId ? true : undefined} aria-describedby={errorId} placeholder="Search by country or code" />
    <p className="aero-picker-status" role="status">{selected.length} selected · {list ? `${options.filter(matches).length} choices` : 'Loading countries…'}</p>
    <div className="aero-picker-options">{options.map(item => <label key={item.id} hidden={!matches(item)} className="aero-picker-option">
      <Checkbox appearance={appearance} name={name} value={item.id} checked={selected.includes(item.id)} onChange={() => toggle(item.id)} />
      <span>{item.name} <small>{item.id}</small></span>
    </label>)}{list && !options.some(matches) && <p className="muted">No matching countries.</p>}</div>
  </SelectionGroup>;
}
