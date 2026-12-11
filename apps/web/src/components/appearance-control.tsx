'use client';

import { Check, Monitor, Moon, Sun } from 'lucide-react';

import { useState, useRef, useId, useEffect, useSyncExternalStore, type ReactElement } from 'react';
import {
  APPEARANCE_KEY,
  isAppearance,
  type Appearance,
  type ResolvedAppearance,
} from '../lib/appearance';

const EVENT = 'aero:appearance-change';

function preference(): Appearance {
  const value = document.documentElement.dataset.aeroPreference;
  return isAppearance(value) ? value : 'system';
}

function resolved(): ResolvedAppearance {
  return document.documentElement.dataset.aeroTheme === 'dusk'
    ? 'dusk' : 'daybreak';
}

function apply(value: Appearance): void {
  const root = document.documentElement;
  root.dataset.aeroPreference = value;
  root.dataset.aeroTheme = value === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dusk' : 'daybreak')
    : value;
  window.dispatchEvent(new Event(EVENT));
}

function storedPreference(): Appearance {
  try {
    const stored = localStorage.getItem(APPEARANCE_KEY);
    return isAppearance(stored) ? stored : 'system';
  } catch {
    return preference();
  }
}

function setAppearance(value: Appearance): void {
  try {
    localStorage.setItem(APPEARANCE_KEY, value);
  } catch {
    // Appearance remains usable when persistent storage is unavailable.
  }
  apply(value);
}

function subscribe(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

export function useAppearance() {
  const selected = useSyncExternalStore(
    subscribe, preference, (): Appearance => 'system'
  );

  const theme = useSyncExternalStore(
    subscribe, resolved, (): ResolvedAppearance => 'daybreak'
  );

  return { selected, theme, setAppearance };
}

export function AppearanceController(): null {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const systemChanged = (): void => {
      if (preference() === 'system') apply('system');
    };

    const storageChanged = (event: StorageEvent): void => {
      if (event.key === APPEARANCE_KEY || event.key === null) {
        apply(storedPreference());
      }
    };

    apply(storedPreference());

    media.addEventListener('change', systemChanged);
    window.addEventListener('storage', storageChanged);

    return () => {
      media.removeEventListener('change', systemChanged);
      window.removeEventListener('storage', storageChanged);
    };
  }, []);

  return null;
}

const appearanceOptions = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'daybreak', label: 'Daybreak', icon: Sun },
  { value: 'dusk', label: 'Dusk', icon: Moon },
] as const;

export function AppearanceControl(): ReactElement {
  const { selected, setAppearance } = useAppearance();
  const [open, setOpen] = useState(false);

  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const current = appearanceOptions.find(
    option => option.value === selected
  ) ?? appearanceOptions[0];

  const CurrentIcon = current.icon;

  function closeAndFocus(): void {
    setOpen(false);
    trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;

    panel.current
      ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      ?.focus();

    function dismiss(event: Event): void {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }

    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);

    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="aero-appearance"
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          closeAndFocus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="aero-appearance-control"
        aria-label="Appearance"
        aria-expanded={open}
        aria-controls={id}
        title={`Appearance: ${current.label}`}
        onClick={() => setOpen(value => !value)}
      >
        <CurrentIcon size={18} aria-hidden="true" />
      </button>

      <div
        ref={panel}
        id={id}
        className="aero-appearance-menu"
        role="group"
        aria-label="Appearance options"
        hidden={!open}
      >
        <span className="aero-appearance-heading">
          Appearance
        </span>

        {appearanceOptions.map(option => {
          const OptionIcon = option.icon;
          const active = selected === option.value;

          return (
            <button
              key={option.value}
              type="button"
              className="aero-appearance-option"
              aria-pressed={active}
              onClick={() => {
                setAppearance(option.value);
                closeAndFocus();
              }}
            >
              <OptionIcon size={17} aria-hidden="true" />
              <span>{option.label}</span>
              {active && <Check size={15} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
