# aero visual design specification

## Purpose and authority

This document is the authoritative visual specification for **aero**. It guides the web experience as product surfaces are designed and delivered. Repository instructions, product requirements, accepted API behavior, and existing accessibility behavior remain binding. Specialist design tools and external references may inform craft, but do not supersede this specification or approved product decisions.

The current Next.js application is a partial foundation. Apply this direction incrementally while preserving its routes, behavior, and working states. Final logos, slogans, spacing scales, component APIs, and business behavior remain outside this specification.

## Product and creative direction

**Brand:** aero, always lowercase in brand presentation.

**Product:** integrated travel discovery, flight and hotel booking, itinerary planning, and travel community.

**Direction:** atmospheric editorial futurism. The experience should feel premium, cinematic, refined, immersive, trustworthy, sophisticated, and human. Use confident art direction, clear information, and deliberate composition. Avoid generic SaaS dashboards, template aesthetics, excessive glassmorphism, meaningless gradients, decorative clutter, and unnecessary animation.

Public discovery and storytelling may use expressive imagery, editorial composition, and selective immersive effects. Search, booking, checkout, account management, and administration must favor clarity, speed, accuracy, and usability. Immersion must never obscure prices, dates, policies, choices, status, or the next action.

## Typography

- **Manrope** is the primary functional typeface for navigation, controls, forms, body copy, and data.
- **Instrument Serif** is an expressive editorial display face for selected headlines, storytelling, and cinematic moments.
- Keep hierarchy purposeful and legible at every viewport. Use display type selectively; operational and dense information stays in the functional face.
- Responsive type must preserve readable line lengths, clear grouping, and usable control labels.

The web app bundles Manrope Variable and Instrument Serif in regular and italic through Fontsource. Manrope supplies the operational typography and Instrument Serif serves editorial display.

## Approved brand gradients

The following palettes are approved. Direction, proportions, and surface-specific use are flexible; gradients should support a clear focal point or atmosphere rather than become decoration.

| Name | Stops |
| --- | --- |
| **Horizon** — primary | `#D9D9D9` at 0%, `#EF8A6C` at 37%, `#1E92FF` at 67%, `#B8DCFE` at 100% |
| **Opal** — secondary | `#FF9B9A` at 0%, `#F6C46B` at 37%, `#B88DEB` at 52%, `#8CB2F8` at 100% |
| **Afterglow** — cinematic | `#1653B8` at 0%, `#4A70C1` at 30%, `#7289C6` at 57%, `#E26C29` at 100% |

## Provisional color foundations

These neutral and functional values are proposals pending contrast and interaction-state validation. Treat them as provisional tokens, not as completed accessibility decisions.

| Role | Light | Dark |
| --- | --- | --- |
| Canvas | `#F8F9FC` | `#090D16` |
| Surface | `#FFFFFF` | `#131A27` |
| Border | `#E2E6ED` | `#293344` |
| Ink | `#111827` | `#F4F6FA` |

| Functional role | Provisional value |
| --- | --- |
| Primary | `#1653B8` |
| Success | `#15803D` |
| Warning | `#B45309` |
| Error | `#DC2626` |

Validate text, controls, focus, disabled, hover, selected, and status combinations in each theme before treating these values as production-ready. Keep semantic state colors distinct from brand gradients and validate each for required contrast.

## Signature experience

Orbital Passage × Atmospheric Descent is the homepage's signature experience. “Beyond the horizon” sits above a twilight Earth, an original [sky plate](public/art/aero-welcome-sky-credit.md), and an acrylic search console. A shared scene carries the Earth from arrival into Discovery as native scroll advances the orbit. The compact mobile header opens the same navigation and account links through a keyboard-operable menu. The quick flight search stays in normal document flow, with real links to hotel search and itineraries.

The sky crops separately on desktop and mobile. Journey, community and the travel tools lead into the homepage's dark editorial footer, with solid surfaces for the directory and account forms.

The Living Atlas replaces the homepage sample planner with a three-day Cairo journey. Its synchronized map markers and timeline select the same editorial day, photographic illustration and schematic connection. The approved photographic alpha masks preserve natural aspect ratios, and the shared atmospheric handoff responds to both the Discovery destination and Atlas day. The sample is not a saved itinerary or a navigable road route; map attribution and generated-illustration disclosure remain visible. The full itinerary routes and their authentication behavior remain unchanged. Clean-browser, responsive and accessibility acceptance is pending.

Use these effects selectively where they strengthen place discovery, storytelling, or a clear transition. Keep content hierarchy and essential controls visible. Reserve optical glass for material accents and immersive treatments for meaningful moments.

The Three.js scene uses demand-based rendering and caps its drawing buffer using viewport area, device density, and GPU limits. A static [twilight poster](public/art/earth-twilight-credit.md) uses a frame from that scene for reduced motion, unavailable WebGL, and devices that report a major performance caveat or an identifiable software renderer. The poster scrolls in document flow. Its header and search console use tinted surfaces without live backdrop blur. With hardware WebGL, the sunrise fades through opacity on its own layers. The gallery uses native scroll snap with arrow controls, keyboard navigation, and touch scrolling.

## Product screens

The approved application-side extension is **Atmospheric Product Futurism**: preserve the existing brand, but design product workflows around decisions rather than exposed endpoint forms. Use compact discovery consoles, contextual filtering, meaningful selection cards and progressive transaction workspaces. Use restrained, theme-aware optical accents to communicate selected state and hierarchy; dense operational surfaces remain solid. These are design targets, not a declaration that all routes have been redesigned or accepted.

- Community browsing, public author profiles, and public itineraries use editorial typography and imagery where it supports discovery. Public itineraries open the first day's activities and let readers reveal later days as needed. Story editors keep draft and publish actions together on a solid surface.
- The owner Journey Studio uses **Atmospheric Cartography**. The filmstrip is the primary day navigator, with compact day indices where space or trip length calls for them. The activity stream and contextual editor keep their existing API behavior. The budget leads with recorded spending and keeps zero totals, daily totals, city stays and FX details available on demand.
- The Studio uses the shared atmospheric and acrylic roles, with Dusk and Daybreak palettes, sourced [imagery and geography](public/art/journey-assets-credit.md), and the approved [reference contract](../../.impeccable/reference/aero/journey-studio/direction-contract.md). A local geographical overview follows persisted cities and groups repeated days at one position. The interactive map loads external tiles only after the traveler opens it. Connections are schematic. Locations without verified precision stay textual.
- On desktop, the Studio uses Aero Optics for tinted materials, directional reflections and selected states. The budget and filmstrip use translucent materials with a solid treatment for the inspector fields. The planner keeps a clear reading area over the atmosphere. The embedded Atlas fades above the Cairo photographs and remains visible while the full map initializes. The full map uses distinct road hierarchies at regional, city and street scales in both themes.
- The product shell carries the homepage palette into a violet, blue, and warm atmospheric canvas. The bearing footer belongs to the homepage. The flight journey uses the shared acrylic search surface, solid transaction panels, a tinted booking ledger, and common action and field styles from search to confirmation.
- Flights and hotels use the same travel calendar and filter actions. Booking history, provider management, and checkout use solid surfaces, semantic status colors, readable prices, and responsive control groups. Flight and hotel history place the booking status and total next to the journey or stay. Checkout places policy and payment beside the invoice when space allows.
- Accounts, notifications, administration, and moderation share the type, spacing, focus, and surface tokens. Status and permissions retain their existing meanings.
- Search, directory and account errors explain what the traveler can do next. Desktop and mobile preserve access to flight search even when airport suggestions are unavailable.

## Motion

Every animation must communicate hierarchy, continuity, feedback, or atmosphere. Avoid motion that delays an essential action. Use purposeful entrances and exits, natural easing, coherent choreography, interruption-safe interactions, and reduced-motion alternatives.

GSAP owns homepage typography entrances and reversible scroll timelines, including the Living Atlas entrance. The orbital gallery owns its own frame motion and selection; CSS owns the Atlas photographic crossfade, chromatic transitions and small hover, focus, and press transitions. Reduced motion uses the static scene and immediate controls.

## Accessibility and performance

- Target **WCAG 2.2 AA**.
- Provide responsive layouts, keyboard navigation, visible focus, sufficient contrast, accessible form feedback, and complete loading, empty, success, and error states.
- Preserve semantic structure and make all essential content and actions available without animation, WebGL, or pointer-only interaction.
- Core Web Vitals acceptance targets: **LCP ≤ 2.5 s**, **INP ≤ 200 ms**, **CLS ≤ 0.1**.
- Target smooth **60 FPS** motion on capable devices, with reduced work and alternatives on constrained devices.

These are acceptance targets, not measured achievements. Validate them against real implementations and supported devices before reporting results.

## Creative references

Use these references for principles, technique, and inspiration; do not reproduce their designs directly.

- **Merge:** atmospheric gradients and art direction.
- **Meng To / ThreeUI / Exuvia:** [threeui.com/exuvia](https://threeui.com/exuvia).
- **Emil Kowalski:** interaction craftsmanship.
- [header.design](https://header.design)
- [godly.website](https://godly.website)
- [recent.design](https://recent.design)
- [footer.design](https://footer.design)

## Approved foundations and open decisions

**Approved foundations:** brand name and lowercase presentation; product scope; creative direction; typeface roles; three named gradient palettes and stops; provisional neutral and functional colors; signature experience principles; intended immersive and motion technologies; accessibility and performance targets.

**Unresolved:** final brand identity beyond the current wordmark and favicon, a complete contrast and theme audit, and measured Core Web Vitals and frame pacing on real devices.
