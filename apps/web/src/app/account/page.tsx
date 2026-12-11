import { AccountScreen } from '../../features/accounts/account-screen';
import { GoogleAuthCompletion } from '../../features/accounts/google-auth-completion';
import '../../features/accounts/account.css';

export default async function AccountPage({searchParams}: {searchParams: Promise<{returnTo?: string | string[]; google?: string | string[]}>}) {
  const {returnTo, google} = await searchParams;
  let destination: string | null = null;
  if (
    typeof returnTo === 'string' &&
    returnTo.length <= 2048 &&
    returnTo.startsWith('/') &&
    !returnTo.startsWith('//') &&
    !(returnTo.includes('\\') || Array.from(returnTo).some(character => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    }))
  ) {
    try {
      const url = new URL(returnTo, 'https://aero.invalid');
      if (url.origin === 'https://aero.invalid' && /^\/(hotels|flights|checkout|itineraries|posts|admin|notifications)(\/|$)/.test(url.pathname)) {
      const candidate = url.pathname + url.search + url.hash;
      if (
        candidate.length <= 2048 &&
        !/%(?:2f|5c|00)/i.test(url.pathname)
      ) destination = candidate;
    }
    } catch { destination = null; }
  }
  if (google === 'pending') {
    return (
      <main id="main" data-aero-product-journey="" tabIndex={-1} className="community-main aero-account">
        <GoogleAuthCompletion retryDestination={destination} />
      </main>
    );
  }

  return <main id="main" data-aero-product-journey="" tabIndex={-1} className="community-main aero-account"><AccountScreen
    returnTo={destination}
    googleStatus={typeof google === 'string' ? google : null}
  /></main>;
}
