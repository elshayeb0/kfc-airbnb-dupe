import type { Metadata } from 'next';
import { IdentityLink } from '../../features/accounts/recovery';
import '../../features/accounts/account.css';
export const metadata: Metadata = {referrer: 'no-referrer', robots: {index: false, follow: false}};
export default async function IdentityPage({searchParams}: {searchParams: Promise<{token?: string | string[]}>}) {
  const {token} = await searchParams;
  return <main id="main" data-aero-product-journey="" tabIndex={-1} className="community-main aero-account aero-account-recovery"><IdentityLink purpose="verify" token={typeof token === 'string' ? token : ''} /></main>;
}
