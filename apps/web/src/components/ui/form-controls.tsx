import { clsx } from 'clsx';
import type { ComponentProps, ReactElement } from 'react';
import styles from './form-controls.module.css';

export type ControlAppearance = 'legacy' | 'product';

type AppearanceProps = {
  appearance?: ControlAppearance;
};

type InputProps = ComponentProps<'input'> & AppearanceProps;
type SelectProps = ComponentProps<'select'> & AppearanceProps;
type TextareaProps = ComponentProps<'textarea'> & AppearanceProps;

export function Input({
  appearance = 'legacy', className, ...props
}: InputProps): ReactElement {
  return <input
    {...props}
    data-aero-field={appearance === 'product' ? 'product' : undefined}
    className={clsx(
      appearance === 'product' && styles.control,
      className
    ) || undefined}
  />;
}

export function Select({
  appearance = 'legacy', className, ...props
}: SelectProps): ReactElement {
  return <select
    {...props}
    data-aero-field={appearance === 'product' ? 'product' : undefined}
    className={clsx(
      appearance === 'product' && styles.control,
      className
    ) || undefined}
  />;
}

export function Textarea({
  appearance = 'legacy', className, ...props
}: TextareaProps): ReactElement {
  return <textarea
    {...props}
    data-aero-field={appearance === 'product' ? 'product' : undefined}
    className={clsx(
      appearance === 'product' && styles.control,
      className
    ) || undefined}
  />;
}


type CheckboxProps = Omit<InputProps, 'type'>;

export function Checkbox({
  appearance = 'legacy', className, ...props
}: CheckboxProps): ReactElement {
  return <input
    {...props}
    type="checkbox"
    data-aero-selection-control={
      appearance === 'product' ? 'checkbox' : undefined
    }
    className={clsx(
      appearance === 'product' && styles.checkbox,
      className
    ) || undefined}
  />;
}

type SelectionGroupProps =
  ComponentProps<'fieldset'> & AppearanceProps;

export function SelectionGroup({
  appearance = 'legacy', className, ...props
}: SelectionGroupProps): ReactElement {
  return <fieldset
    {...props}
    data-aero-selection={
      appearance === 'product' ? 'product' : undefined
    }
    className={clsx(
      appearance === 'product' && styles.selection,
      className
    ) || undefined}
  />;
}

/** Native radio/checkbox label with shared optical selection treatment. */
export function SelectionOption({ className, ...props }: ComponentProps<'label'>): ReactElement {
  return <label {...props} data-aero-option="optical" className={clsx(styles.option, className)}/>;
}
