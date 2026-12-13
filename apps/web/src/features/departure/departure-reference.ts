import { useEffect, useState } from 'react';
import { listReference, type ReferenceKind, type ReferencePage } from '../../lib/api';
import { errorMessage } from '../foundation/error-message';

interface ReferenceResult {
  key: string;
  data: ReferencePage | null;
  error: string;
}

export function useDepartureReference(kind: ReferenceKind, page: number, attempt: number, enabled: boolean) {
  const key = `${kind}:${page}:${attempt}`;
  const [result, setResult] = useState<ReferenceResult | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void listReference(kind, page, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ key, data, error: '' });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setResult({ key, data: null, error: errorMessage(cause) });
    });
    return () => controller.abort();
  }, [kind, page, key, enabled]);

  const current = enabled && result?.key === key ? result : null;
  return {
    key,
    data: current?.data ?? null,
    error: current?.error ?? '',
    loading: !current,
    previousCount: result?.data?.items.length ?? 5,
  };
}
