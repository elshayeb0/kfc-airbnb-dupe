'use client';

import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Button } from './button';
import { ProductDialog } from './product-dialog';
import styles from './travel-date-field.module.css';

interface TravelDateFieldProps {
  name: string;
  label: string;
  value: string;
  minimum: string;
  scene?: boolean;
  inputId?: string;
  validationMessage?: string;
  onChange: (value: string) => void;
}

const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dateName = new Intl.DateTimeFormat('en', { dateStyle: 'full', timeZone: 'UTC' });
const weekdays: readonly string[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function today(): string {
  const date = new Date();
  return isoDate(new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())));
}

function monthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function shiftDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

/** Keep date-only values and native validation while offering the shared aero calendar. */
export function TravelDateField({ name, label, value, minimum, onChange, validationMessage,
  scene = false, inputId }: TravelDateFieldProps): ReactElement {
  const generatedId = useId();
  const id = inputId ?? generatedId;
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dates = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState('2000-01-01');
  const [currentDate, setCurrentDate] = useState('');
  const month: Date = monthStart(new Date(active));
  const title: string = monthName.format(month);
  const offset: number = (month.getUTCDay() + 6) % 7;
  const count: number = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
  const previousMonth: Date = monthStart(shiftDays(month, -1));
  const nextMonth: Date = shiftDays(month, count);
  const canGoBack: boolean = !minimum || isoDate(month) > minimum.slice(0, 7) + '-01';

  function focusDate(date: string): void {
    setActive(date);
    requestAnimationFrame(() => dates.current?.querySelector<HTMLButtonElement>(`[data-date="${date}"]`)?.focus());
  }

  function moveTo(date: Date): void {
    const next: string = isoDate(date);
    focusDate(minimum && next < minimum ? minimum : next);
  }

  function onDateKey(event: KeyboardEvent<HTMLButtonElement>, date: Date): void {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset: number | undefined = offsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    moveTo(shiftDays(date, offset));
  }

  return <div className={scene
      ? 'aero-search-field aero-home-date'
      : styles.field}>
    {scene && <CalendarDays size={19} aria-hidden="true" />}
    <label htmlFor={id}>{label}</label>
    <div className={scene
      ? `${styles.entry} aero-home-date-entry`
      : styles.entry}>
      <input id={id} type="date" name={name} required aria-invalid={Boolean(validationMessage) || undefined} aria-describedby={validationMessage ? id + '-error' : undefined} min={minimum || undefined} value={value} onChange={event => onChange(event.target.value)} />
      <Button ref={trigger}
        className={scene ? 'aero-home-date-trigger' : undefined}
        appearance="product" tone="quiet" density="compact" aria-haspopup="dialog" aria-label={`Choose ${label.toLowerCase()}`}
        onClick={() => {
          const current = today();
          setCurrentDate(current);
          const candidate: string = value || current;
          focusDate(minimum && candidate < minimum ? minimum : candidate);
          dialog.current?.showModal();
        }}>{scene
          ? <ChevronDown size={16} aria-hidden="true" />
          : <CalendarDays aria-hidden="true" />
        }</Button>
    </div>
    {validationMessage && <span id={id + '-error'} className="notice error" role="alert">{validationMessage}</span>}
    <ProductDialog variant="calendar" dialogRef={dialog} title={label} onClose={() => trigger.current?.focus()}>
      <div className={styles.month}>
        <Button appearance="product" tone="quiet" density="compact" aria-label="Previous month" disabled={!canGoBack} onClick={() => moveTo(previousMonth)}><ChevronLeft aria-hidden="true" /></Button>
        <strong aria-live="polite">{title}</strong>
        <Button appearance="product" tone="quiet" density="compact" aria-label="Next month" onClick={() => moveTo(nextMonth)}><ChevronRight aria-hidden="true" /></Button>
      </div>
      <div className={styles.calendar} ref={dates} role="group" aria-label={title}>
        {weekdays.map(day => <span key={day} aria-hidden="true">{day}</span>)}
        {Array.from({ length: offset }, (_, index) => <span key={index} aria-hidden="true" />)}
        {Array.from({ length: count }, (_, index) => {
          const date: Date = shiftDays(month, index);
          const iso: string = isoDate(date);
          return <Button key={iso} appearance="product" tone={iso === value ? 'primary' : 'quiet'} density="compact"
            data-date={iso}
            aria-current={iso === currentDate ? 'date' : undefined}
            aria-label={dateName.format(date)} aria-pressed={iso === value} disabled={Boolean(minimum && iso < minimum)}
            tabIndex={active === iso ? 0 : -1} onKeyDown={event => onDateKey(event, date)}
            onClick={() => { onChange(iso); dialog.current?.close(); }}>{index + 1}</Button>;
        })}
      </div>
    </ProductDialog>
  </div>;
}
