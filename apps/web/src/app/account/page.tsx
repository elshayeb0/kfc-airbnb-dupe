import { AccountScreen } from '../../features/accounts/account-screen';
import '../../features/accounts/account.css';

export default async function AccountPage({searchParams}: {searchParams: Promise<{returnTo?: string | string[]}>}) {
  const {returnTo} = await searchParams;
  let destination: string | null = null;
  if (typeof returnTo === 'string' && returnTo.startsWith('/')) {
    try {
      const url = new URL(returnTo, 'https://aero.invalid');
      if (url.origin === 'https://aero.invalid' && /^\/(hotels|flights|checkout|itineraries|posts|admin|notifications)(\/|$)/.test(url.pathname)) destination = url.pathname + url.search + url.hash;
    } catch { destination = null; }
  }
  return <main id="main" data-aero-product-journey="" tabIndex={-1} className="community-main aero-account"><AccountScreen returnTo={destination} /></main>;
}
