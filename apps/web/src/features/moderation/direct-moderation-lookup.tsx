'use client';

import { ProductDisclosure } from '../../components/ui/product-workflow';

import type { FormEvent, ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import type { ContentKind } from '../../lib/moderation-api';
import { Input, Select } from '../../components/ui/form-controls';
import { Button } from '../../components/ui/button';

const contentKinds: readonly ContentKind[] = ['Post', 'Comment', 'Review', 'Itinerary'];

/** GEN-10: open owning-domain evidence even when no report exists. */
export function DirectModerationLookup(): ReactElement {
  const router = useRouter();

  function openEvidence(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const kind = contentKinds.find(value => value === data.get('kind'));
    const id = data.get('id');
    if (kind === undefined || typeof id !== 'string' || !/^[a-fA-F0-9]{24}$/.test(id)) return;
    router.push(`/admin/moderation/${kind}/${id}`);
  }

  return <ProductDisclosure title="Open content by ID" variant="row">
    <form className="planner-form" onSubmit={openEvidence}>
      <label htmlFor="moderation-target-kind">Content type</label>
      <Select appearance="product" id="moderation-target-kind" name="kind">
        {contentKinds.map(kind => <option key={kind} value={kind}>{kind}</option>)}
      </Select>
      <label>Content ID<Input appearance="product" name="id" required pattern="[a-fA-F0-9]{24}" title="Enter a 24-character hexadecimal content ID" /></label>
      <Button appearance="product" tone="primary" type="submit">Open evidence</Button>
    </form>
  </ProductDisclosure>;
}
