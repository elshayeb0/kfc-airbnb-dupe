import type { ReactElement } from 'react';
import { bearings } from './bearing-directions';

/** Original approved V4 optical geometry, including all 120 graduations. */
export function BearingArtwork({ active }: { active: number }): ReactElement {
  return (
    <svg viewBox="0 0 500 500" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="bearing-metal" x1="0" y1="0" x2="1" y2=".85">
          <stop stopColor="#F4F7FF" />
          <stop offset=".12" stopColor="#71859E" />
          <stop offset=".29" stopColor="#25374D" />
          <stop offset=".49" stopColor="#111B2A" />
          <stop offset=".73" stopColor="#1B2B40" />
          <stop offset=".9" stopColor="#7E95B1" />
          <stop offset="1" stopColor="#25354A" />
        </linearGradient>
        <radialGradient id="bearing-face" cx=".28" cy=".13" r=".96">
          <stop stopColor="#2D4057" />
          <stop offset=".46" stopColor="#17263A" />
          <stop offset="1" stopColor="#080F1C" />
        </radialGradient>
        <linearGradient id="bearing-glass" x1="0" y1="0" x2=".8" y2="1">
          <stop stopColor="#FFFFFF" stopOpacity=".13" />
          <stop offset=".45" stopColor="#B8DCFE" stopOpacity="0" />
          <stop offset="1" stopColor="var(--bearing-accent)" stopOpacity=".09" />
        </linearGradient>
        <linearGradient id="bearing-needle-metal">
          <stop stopColor="#F4F7FF" />
          <stop offset=".48" stopColor="var(--bearing-accent)" />
          <stop offset="1" stopColor="var(--bearing-accent)" stopOpacity=".65" />
        </linearGradient>
      </defs>
      <circle cx="250" cy="250" r="224" stroke="#B8DCFE" strokeOpacity=".13" />
      {bearings.map((route, index) => <g key={route.href} className="bearing-anchor" data-active={active === index ? '' : undefined} transform={`rotate(${route.angle} 250 250)`}>
        <path d="M250 47 V26" stroke="currentColor" strokeWidth="1" />
        <circle className="bearing-anchor-halo" cx="250" cy="26" r="12" fill="none" stroke="currentColor" />
        <circle className="bearing-anchor-core" cx="250" cy="26" r="4" fill="currentColor" />
      </g>)}
      <circle cx="250" cy="256" r="202" fill="#060C16" />
      <circle cx="250" cy="250" r="202" fill="url(#bearing-metal)" stroke="#A6B9D0" strokeOpacity=".55" />
      <circle cx="250" cy="250" r="194" fill="#101A2B" stroke="#070E19" strokeWidth="3" />
      <circle cx="250" cy="250" r="188" fill="url(#bearing-face)" stroke="#BDD2EB" strokeOpacity=".32" />
      <path d="M76 147 A202 202 0 0 1 272 49" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" opacity=".74" />
      <path d="M388 394 A199 199 0 0 1 296 444" stroke="var(--bearing-accent)" strokeWidth="1.8" opacity=".62" />
      {Array.from({ length: 120 }, (_, index) => <line key={index} x1="250" x2="250" y1="75" y2={index % 10 === 0 ? 88 : 80}
        transform={`rotate(${index * 3} 250 250)`} stroke="#D4E2F4" strokeWidth={index % 10 === 0 ? 1.7 : .65} opacity={index % 10 === 0 ? .82 : .26} />)}
      <circle cx="250" cy="250" r="142" stroke="#B8DCFE" strokeOpacity=".13" />
      <g fill="#C6D4E7" fontSize="12" textAnchor="middle">
        <text x="250" y="120">N</text>
        <text x="384" y="255">E</text>
        <text x="250" y="390">S</text>
        <text x="116" y="255">W</text>
      </g>
      <g className="bearing-needle-shadow">
        <path d="M250 125 L270 250 L250 366
          L230 250 Z" fill="#000000" opacity=".28" />
      </g>
      <g className="bearing-needle">
        <path d="M250 125 L268 250 L250 365
          L232 250 Z" fill="#4C6079" />
        <path d="M250 125 L268 250
          L250 265 L232 250 Z" fill="url(#bearing-needle-metal)" />
        <path d="M250 125 L250 265 L232 250 Z" fill="#FFFFFF" opacity=".38" />
        <path d="M250 265 L250 365 L268 250 Z" fill="#0C1524" opacity=".42" />
      </g>
      <circle cx="250" cy="250" r="15" fill="url(#bearing-metal)" stroke="#B8DCFE" strokeOpacity=".8" />
      <circle cx="250" cy="250" r="8" fill="#15263B" />
      <circle cx="250" cy="250" r="3.5" fill="#F4F7FF" />
      <circle cx="250" cy="250" r="188" fill="url(#bearing-glass)" />
    </svg>
  );
}
