import type { Metadata } from 'next';
import { IdentityLink } from '../../features/accounts/recovery';
export const metadata: Metadata = {referrer: 'no-referrer', robots: {index: false, follow: false}};
export default async function IdentityPage({searchParams}: {searchParams: Promise<{token?: string | string[]}>}) {
  const {token} = await searchParams;
  return <main id="main" tabIndex={-1} className="community-main"><IdentityLink purpose="verify" token={typeof token === 'string' ? token : ''} /></main>;
}
