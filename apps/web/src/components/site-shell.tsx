import type { ReactElement } from 'react';
import { RouteFooter } from '../features/bearing/route-footer';
export { SiteNavigation as SiteHeader } from './site-navigation';

export function SiteFooter(): ReactElement {
  const credits = <details className="aero-footer-credits">
      <summary>Imagery and asset credits</summary>
      <p>Earth surface: NASA Blue Marble (2002),
        NASA Goddard Space Flight Center,
        Reto Stöckli and Robert Simmon.
        {' '}<a href="https://commons.wikimedia.org/wiki/File:Blue_Marble_2002.jpg">Source</a>
        {' · Public domain in the United States.'}
      </p>
      <p>Earth clouds: Solar System Scope.
        {' '}<a href="https://commons.wikimedia.org/wiki/File:Solarsystemscope_texture_2k_earth_clouds.jpg">Source</a>
        {' · '}<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>
        {' · Rendered as a translucent cloud opacity map.'}
      </p>
      <p>Earth night lights: NASA Earth Observatory, Black Marble 2016 (Suomi NPP VIIRS).
        {' '}<a href="https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/">Source</a>
      </p>
      <p>The twilight globe poster uses the same surface, clouds and night lights.
        {' '}The original globe artwork was <a href="https://www.naturalearthdata.com/about/terms-of-use/">made with Natural Earth</a>.
      </p>
      <p>Welcome sky artwork created for aero using OpenAI ImageGen.</p>
      <p>The Dolomites: <a href="https://homegets.com/">David Stewart / Homegets</a>.
        {' '}<a href="https://commons.wikimedia.org/wiki/File:Lago_di_Braies_in_the_Dolomites.jpg">Source</a>
        {' · '}<a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>
        {' · Resized and cropped for display.'}
      </p>
      <p>Santorini: <a href="https://commons.wikimedia.org/wiki/File:Sunset_in_Santorini1.jpg">kuhnmi / source</a>
        {' · '}<a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>
        {' · Resized and cropped for display.'}
      </p>
      <p>The Sinai coast: generated travel illustration.</p>
    </details>;
  return <RouteFooter credits={credits} />;
}
