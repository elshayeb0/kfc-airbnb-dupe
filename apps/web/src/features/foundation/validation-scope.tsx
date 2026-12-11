'use client';

import { createContext, useCallback, useContext, useId, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { PaginatedFields } from '../../components/ui/paginated-list';
import { Input, Select, Textarea } from '../../components/ui/form-controls';
import { TravelDateField } from '../../components/ui/travel-date-field';
import { ApiError, type ApiFieldError } from '../../lib/api';

const FieldContext = createContext<readonly ApiFieldError[]>([]);

/** Scope structured feedback to the form that produced it. */
export function ValidationScope({ errors, children }: { errors: readonly ApiFieldError[]; children: ReactNode }): ReactElement {
  return <FieldContext.Provider value={errors}>{children}</FieldContext.Provider>;
}

/** Reveal the page containing the first structured indexed validation error. */
export function IndexedFields<T>({ items, label, prefix, children, rowKey }: {
  items: readonly T[]; label: string; prefix: string;
  children: (item: T, index: number) => ReactNode; rowKey: (item: T, index: number) => string | number;
}): ReactElement {
  const errors = useContext(FieldContext);
  const indices = errors.flatMap(error => {
    if (!error.field.startsWith(prefix + '.')) return [];
    const part = error.field.slice(prefix.length + 1).split('.')[0];
    if (!part || !/^\d+$/.test(part)) return [];
    const index = Number(part);
    return index >= 0 && index < items.length ? [index] : [];
  });
  const errorIndex = indices.length ? Math.min(...indices) : null;
  return <PaginatedFields items={items} label={label} errorIndex={errorIndex} rowKey={rowKey}>{children}</PaginatedFields>;
}

function messages(errors: readonly ApiFieldError[], field: string | readonly string[] | undefined, exact = false): string {
  const names = typeof field === 'string' ? [field] : field ?? [];
  return [...new Set(errors.filter(error => names.some(name => error.field === name || (!exact && error.field.startsWith(name + '.')))).map(error => error.message))].join(' ');
}

export function useScopedValidation(field: string | readonly string[] | undefined, exact = false) {
  const id = useId();
  const message = messages(useContext(FieldContext), field, exact);
  return {
    message,
    attributes: { 'aria-invalid': message ? true as const : undefined, 'aria-describedby': message ? id : undefined },
    notice: message ? <span id={id} className="notice error" role="alert">{message}</span> : null
  };
}

type FieldName = { validationField?: string | readonly string[] };

export function ValidatedInput({ validationField, ...props }: ComponentProps<typeof Input> & FieldName): ReactElement {
  const feedback = useScopedValidation(validationField ?? props.name);
  return <><Input {...props} aria-invalid={feedback.attributes['aria-invalid'] ?? props['aria-invalid']}
    aria-describedby={[props['aria-describedby'], feedback.attributes['aria-describedby']].filter(Boolean).join(' ') || undefined} />{feedback.notice}</>;
}

export function ValidatedSelect({ validationField, ...props }: ComponentProps<typeof Select> & FieldName): ReactElement {
  const feedback = useScopedValidation(validationField ?? props.name);
  return <><Select {...props} aria-invalid={feedback.attributes['aria-invalid'] ?? props['aria-invalid']}
    aria-describedby={[props['aria-describedby'], feedback.attributes['aria-describedby']].filter(Boolean).join(' ') || undefined} />{feedback.notice}</>;
}

export function ValidatedTextarea({ validationField, ...props }: ComponentProps<typeof Textarea> & FieldName): ReactElement {
  const feedback = useScopedValidation(validationField ?? props.name);
  return <><Textarea {...props} aria-invalid={feedback.attributes['aria-invalid'] ?? props['aria-invalid']}
    aria-describedby={[props['aria-describedby'], feedback.attributes['aria-describedby']].filter(Boolean).join(' ') || undefined} />{feedback.notice}</>;
}

export function ValidationNotice({ field, exact }: { field: string; exact?: boolean }): ReactElement | null {
  return useScopedValidation(field, exact).notice;
}

/** Local field errors use the same shape as structured backend validation. */
export function validationFailure(field: string, message: string): ApiError {
  return new ApiError(400, { code: 'VALIDATION_ERROR', message, requestId: '', fieldErrors: [{ field, code: 'invalid', message }] });
}

/** Only upload-content errors belong to the file field; ownership and service errors remain general. */
export function associateMediaFailure(cause: unknown, field: string): unknown {
  if (!(cause instanceof ApiError) || !['IMAGE_TOO_LARGE', 'IMAGE_EMPTY', 'IMAGE_TYPE_UNSUPPORTED'].includes(cause.code)) return cause;
  return new ApiError(cause.status, { code: cause.code, message: cause.message, requestId: cause.requestId, details: cause.details,
    fieldErrors: [...cause.fieldErrors, { field, code: cause.code, message: cause.message }] });
}

/** Attach a known single-field business rejection without changing its status or request identity. */
export function associateFailure(cause: unknown, fieldsByCode: Readonly<Record<string, string>>): unknown {
  if (!(cause instanceof ApiError)) return cause;
  const field = fieldsByCode[cause.code];
  if (!field || cause.fieldErrors.length > 0) return cause;
  return new ApiError(cause.status, { code: cause.code, message: cause.message, requestId: cause.requestId, details: cause.details,
    fieldErrors: [{ field, code: cause.code, message: cause.message }] });
}

export function ValidatedDateField(props: ComponentProps<typeof TravelDateField>): ReactElement {
  const feedback = useScopedValidation(props.name);
  return <TravelDateField {...props} validationMessage={feedback.message || props.validationMessage} />;
}

/** Read forms can retain their fields while results load or fail. */
export function useQueryFeedback() {
  const [fields, setFields] = useState<readonly ApiFieldError[]>([]);
  const acceptsResult = useRef(true);
  const capture = useCallback((cause: unknown): void => {
    if (acceptsResult.current) setFields(cause instanceof ApiError ? cause.fieldErrors : []);
  }, []);
  function clear(): void { acceptsResult.current = false; setFields([]); }
  function begin(): void { acceptsResult.current = true; setFields([]); }
  function invalid(field: string, message: string): void { acceptsResult.current = false; setFields(validationFailure(field, message).fieldErrors); }
  return { fields, capture, clear, begin, invalid };
}
