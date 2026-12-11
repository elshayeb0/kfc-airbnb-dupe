'use client';

import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { ChevronLeft, ChevronRight, GripHorizontal } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import type { Day } from '../../lib/planner-api';
import { destinationProfile, journeyDate } from './journey-destinations';
import { requestMessage } from './workflow';
import styles from './studio-workspace.module.css';

interface FilmstripProps {
  days: readonly Day[];
  selectedId: string | undefined;
  name: (id: string) => string;
  selectDay: (id: string) => void;
  reorderDay: (id: string, index: number) => Promise<void>;
  children: ReactNode;
}

interface DayFrameProps {
  day: Day;
  city: string;
  selected: boolean;
  showCity: boolean;
  reorderable: boolean;
  saving: boolean;
  selectDay: (id: string) => void;
}

function DayFrame({ day, city, selected, showCity, reorderable, saving, selectDay }: DayFrameProps): ReactElement {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: day.id, disabled: !reorderable || saving,
    transition: { duration: 220, easing: 'cubic-bezier(.22, 1, .36, 1)' },
  });
  const profile = destinationProfile(day.cityId);
  const artwork = profile.film.length ? profile.film[(day.position - 1) % profile.film.length] : undefined;
  const style = { transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined, transition };
  return <li ref={setNodeRef} style={style} className={styles.filmItem} data-dragging={isDragging}>
    <button type="button" data-day-select="" className={styles.filmFrame} data-atmosphere={profile.atmosphere}
      aria-current={selected ? 'date' : undefined} tabIndex={selected ? 0 : -1} onClick={() => selectDay(day.id)}>
      {artwork && <Image src={artwork} alt="" fill sizes="(max-width: 680px) 150px, 320px" />}
      <span className={styles.filmDate}><span className="sr-only">Day </span>{String(day.position).padStart(2, '0')} <span aria-hidden="true">/</span> <time dateTime={day.date}>{journeyDate(day.date, { day: 'numeric', month: 'short' })}</time></span>
      <strong className={showCity ? undefined : 'sr-only'}>{city}</strong>
    </button>
    {reorderable && <button type="button" {...attributes} {...listeners} ref={setActivatorNodeRef} className={styles.filmGrip}
      aria-label={`Reorder day ${day.position}, ${city}`} aria-disabled={saving} tabIndex={selected ? 0 : -1}
      title="Drag to reorder"><GripHorizontal size={17} aria-hidden="true" /></button>}
  </li>;
}

export function JourneyFilmstrip({ days, selectedId, name, selectDay, reorderDay, children }: FilmstripProps): ReactElement {
  const list = useRef<HTMLOListElement>(null);
  const selectedIndex = days.findIndex(day => day.id === selectedId);
  const dragId = useId();
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  /**
   * GEN-05 / ITN-07: true while a day is picked up. Mandatory scroll snapping is suspended for that time because
   * each small dnd-kit auto-scroll step would otherwise snap a whole frame, which dnd-kit reads as further movement
   * and repeats until a long strip runs away from the pointer (issue #83).
   */
  const [dragging, setDragging] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'status' | 'error'; text: string } | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, scrollBehavior: 'auto' }),
  );
  const label = (id: string | number): string => `day ${days.find(day => day.id === id)?.position ?? ''}`;

  async function finishDrag({ active, over }: DragEndEvent): Promise<void> {
    if (savingRef.current || !over || active.id === over.id) return;
    const day = days.find(item => item.id === active.id);
    const target = days.findIndex(item => item.id === over.id);
    if (!day || target < 0) return;
    savingRef.current = true;
    setSaving(true);
    setFeedback({ kind: 'status', text: 'Moving day…' });
    try {
      await reorderDay(day.id, target);
      setFeedback({ kind: 'status', text: `Day moved to position ${target + 1}.` });
    } catch (cause: unknown) {
      setFeedback({ kind: 'error', text: requestMessage(cause) });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  useEffect(() => {
    const row = list.current;
    const selected = row?.querySelector('[aria-current="date"]');
    if (!row || !selected) return;
    const viewport = row.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    const margin = 12;
    if (item.left >= viewport.left + margin && item.right <= viewport.right - margin) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollTo({ left: row.scrollLeft + item.left - viewport.left - margin, behavior: reduced ? 'instant' : 'smooth' });
  }, [selectedId]);

  function move(offset: number): void {
    const day = days[selectedIndex + offset];
    if (day) selectDay(day.id);
  }

  function navigate(event: KeyboardEvent<HTMLOListElement>): void {
    if (!(event.target instanceof Element) || !event.target.closest('[data-day-select]')) return;
    const change = { ArrowLeft: selectedIndex - 1, ArrowRight: selectedIndex + 1, Home: 0, End: days.length - 1 }[event.key];
    if (change === undefined || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(days.length - 1, change));
    const day = days[index];
    if (!day) return;
    selectDay(day.id);
    list.current?.children[index]?.querySelector('button')?.focus({ preventScroll: true });
  }

  return <section className={styles.filmstrip} aria-label="Itinerary days">
    <div className={styles.filmstripTop}>
      <span>{days.length} {days.length === 1 ? 'day' : 'days'}</span>
      {days.length > 3 && <label className={styles.dayIndex}>
        <span className="sr-only">Jump to a day</span>
        <select value={selectedId ?? ''} onChange={event => selectDay(event.target.value)}>
          {days.map(day => <option key={day.id} value={day.id}>Day {day.position} · {name(day.cityId)}</option>)}
        </select>
      </label>}
    </div>
    <div className={styles.filmstripBody}>
      {days.length > 1 && <button type="button" className={styles.filmArrow} disabled={selectedIndex <= 0} onClick={() => move(-1)} aria-label="Previous day"><ChevronLeft size={17} aria-hidden="true" /></button>}
      {days.length > 0 && <DndContext id={dragId} sensors={sensors} collisionDetection={closestCenter}
        onDragStart={() => setDragging(true)} onDragCancel={() => setDragging(false)}
        onDragEnd={event => { setDragging(false); void finishDrag(event); }}
        accessibility={{
          screenReaderInstructions: { draggable: 'Press Space to pick up the day. Use the arrow keys to move it, Space to drop it, or Escape to cancel.' },
          announcements: {
            onDragStart: ({ active }) => `Picked up ${label(active.id)}.`,
            onDragOver: ({ over }) => over ? `Over ${label(over.id)}.` : '',
            onDragEnd: () => 'Day released.',
            onDragCancel: () => 'Move cancelled.',
          },
        }}>
        <SortableContext items={days.map(day => day.id)} strategy={horizontalListSortingStrategy}>
          <ol className={styles.filmList} ref={list} onKeyDown={navigate} data-reordering={dragging ? 'true' : undefined}>
            {days.map((day, index) => <DayFrame key={day.id} day={day} city={name(day.cityId)} selected={day.id === selectedId}
              showCity={day.id === selectedId || day.cityId !== days[index - 1]?.cityId}
              reorderable={days.length > 1} saving={saving} selectDay={selectDay} />)}
          </ol>
        </SortableContext>
      </DndContext>}
      {days.length > 1 && <button type="button" className={styles.filmArrow} disabled={selectedIndex === -1 || selectedIndex >= days.length - 1} onClick={() => move(1)} aria-label="Next day"><ChevronRight size={17} aria-hidden="true" /></button>}
      {children}
    </div>
    {feedback && <p className={styles.filmFeedback} role={feedback.kind === 'error' ? 'alert' : 'status'}>{feedback.text}</p>}
  </section>;
}
