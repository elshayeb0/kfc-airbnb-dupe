'use client';

import {
  useId, useRef, useState,
  type ReactElement
} from 'react';
import { PlaneLanding, PlaneTakeoff } from 'lucide-react';
import type { ReferenceItem } from '../../lib/api';
import { useScopedValidation } from '../foundation/validation-scope';
import workspace from './flight-workspace.module.css';

/** A named code field with a keyboard-operable airport directory, without a new dependency. */
export function AirportPicker({ name, label, value, change, airports, pending, unavailable, scene = false, inputId }: {
  name: string; label: string; value: string; change: (value: string) => void;
  airports: ReferenceItem[]; pending: boolean; unavailable: boolean;
  scene?: boolean; inputId?: string;
}): ReactElement {
  const generatedId = useId();
  const id = inputId ?? generatedId;
  const feedback = useScopedValidation(name);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const term = value.trim().toLowerCase();
  const chosen = airports.find(airport => airport.id.toLowerCase() === term);
  const matches = airports.filter(airport => !term || [airport.id, airport.name, airport.cityId, airport.countryCode].some(part => String(part ?? '').toLowerCase().includes(term)))
    .sort((a, b) => Number(b.id.toLowerCase().startsWith(term)) - Number(a.id.toLowerCase().startsWith(term))).slice(0, 6);
  const activeMatch = active >= 0 ? matches[active] : undefined;
  const Icon = name === 'departureAirportCode' ? PlaneTakeoff : PlaneLanding;
  function choose(airport: ReferenceItem): void {
    change(airport.id);
    setOpen(false);
    setActive(-1);
  }
  return <div className={scene
      ? 'aero-search-field aero-home-airport'
      : `aero-console-field ${workspace.airportField}`}
      data-open={open}>
    {scene && <Icon size={19} aria-hidden="true"/>}
    <label htmlFor={id}>
      {!scene && <Icon size={14} aria-hidden="true"/>}
      {label}
    </label>
    <input ref={input} id={id} name={name} role="combobox" aria-autocomplete="list" aria-expanded={open}
      aria-controls={`${id}-options`} aria-activedescendant={open && activeMatch ? `${id}-option-${active}` : undefined}
      aria-invalid={feedback.attributes['aria-invalid']} aria-describedby={[`${id}-hint`, feedback.attributes['aria-describedby']].filter(Boolean).join(' ')} autoComplete="off" autoCapitalize="characters" spellCheck={false}
      placeholder="Airport or city" value={value} required pattern="[A-Za-z]{3}" title="Select an airport or enter its three-letter code."
      onFocus={() => { setOpen(true); setActive(-1); }} onBlur={() => { setOpen(false); setActive(-1); }}
      onChange={event => { change(event.target.value); setOpen(true); setActive(-1); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) { event.preventDefault(); setOpen(false); setActive(-1); }
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); setOpen(true);
          if (matches.length) setActive(index => event.key === 'ArrowDown' ? (index + 1) % matches.length : (index <= 0 ? matches.length - 1 : index - 1));
        } else if (event.key === 'Enter' && open && activeMatch) { event.preventDefault(); choose(activeMatch); }
      }}/>
    <span id={`${id}-hint`} className={scene
      ? `${workspace.airportHint} aero-home-airport-hint`
      : workspace.airportHint}>{chosen ? chosen.name : 'Name or IATA code'}</span>{feedback.notice}
    <div className={`aero-option-surface aero-airport-popup ${workspace.airportPopup}`} hidden={!open}>
      <div className={workspace.popupHeading}>{pending ? 'Loading airports…' : unavailable ? 'Airport directory unavailable' : 'Choose an airport'}</div>
      <ul id={`${id}-options`} role="listbox" aria-label={`${label} suggestions`} className={workspace.airportOptions}>
        {matches.map((airport, index) => <li key={airport.id} role="presentation">
          <button type="button" role="option" id={`${id}-option-${index}`} tabIndex={-1} aria-selected={index === active}
            className={`secondary ${workspace.airportOption}`} onPointerDown={event => event.preventDefault()} onClick={() => { input.current?.focus(); choose(airport); }}>
            <span><strong>{airport.name}</strong><small>{[
              airport.cityId?.replace(/[_-]/g, ' ').replace(
                /\b\w/g, letter => letter.toUpperCase()
              ),
              airport.countryCode
            ].filter(Boolean).join(' · ')}</small></span><b>{airport.id}</b>
          </button>
        </li>)}
      </ul>
      {!matches.length && !pending && <p className={workspace.popupNote}>{unavailable ? 'You can still enter a three-letter airport code.' : 'No airports match. Try another name or enter the three-letter code.'}</p>}
    </div>
  </div>;
}
