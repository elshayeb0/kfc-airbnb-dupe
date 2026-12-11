# aero visual design specification

## Purpose and authority

This document is the authoritative visual specification for **aero**. The integrated release is based on the approved creative checkpoint [`2f8fb08`](https://github.com/elshayeb0/kfc-airbnb-dupe/commit/2f8fb08517b46ce3ac43c81431e7a042268e2362). Preserve its locked design system, shared tokens and components. Teammates may fix scoped defects but must not independently redesign shared components. Repository instructions, product requirements, accepted API behavior, and existing accessibility behavior remain binding. Specialist design tools and external references may inform craft, but do not supersede this specification or approved product decisions. See the [current release status](../../docs/CURRENT_STATUS.md).

The current Next.js application is an integrated product with final Milestone 2 acceptance still in progress. Apply this direction within existing routes, behavior, and shared components. Propose any new brand or shared-component direction to the owner instead of replacing the locked system within an acceptance issue.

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

## Unified design-system governance

### Creative authority

The implemented cinematic homepage is the primary visual reference
for the application. Approved concept boards remain supporting
references rather than competing design systems.

Preserve the distinction between Atmospheric Editorial Futurism
for the homepage, Atmospheric Product Futurism for application
workflows, and Atmospheric Cartography for Journey Studio.

The product experience must feel connected to the homepage without
reproducing cinematic effects inside every operational surface.

### Global appearance

Aero exposes three appearance preferences: System, Daybreak and Dusk.

- `src/lib/appearance.ts` owns appearance resolution and persistence.
- `src/components/appearance-control.tsx` owns the shared appearance
  selector and runtime synchronization.
- The persisted preference uses the `aero.appearance` storage key.
- Resolved appearance is exposed through `data-aero-theme`.
- System follows the operating system's light/dark preference.
- Explicit Daybreak and Dusk selections take precedence over that
  preference.
- Initial appearance is resolved before hydration to reduce theme
  inconsistency during loading.
- Theme changes are synchronized between browser tabs.

Feature styles consume semantic appearance tokens rather than
introducing independent operating-system theme detection.

The cinematic scene may retain its scene-specific material and
lighting roles. OS high-contrast accessibility is independent of
Aero's three appearance preferences.

### Spatial contract

The shared product content rail is defined by `--aero-page-rail`
and capped by the existing `--container` token of 84rem.

Standard desktop navigation and product content align to this rail.
Viewport-dependent gutters provide responsive spacing.

Ultrawide displays must not become the default composition baseline.
Additional horizontal space does not justify stretching readable
content, forms or operational records across the entire viewport.

The immersive homepage, Journey Studio and intentional recovery
layouts may use their own composition boundaries.

Shared composition roles include:

| Token | Responsibility |
| --- | --- |
| `--aero-heading-editorial` | Discovery and major product headings |
| `--aero-heading-workspace` | Account and management headings |
| `--aero-heading-reading` | Stories and public itinerary detail |
| `--aero-page-gap` | Consistent product-section rhythm |
| `--aero-panel-padding` | Shared operational surface spacing |

Manrope remains the functional typeface. Instrument Serif is reserved
for editorial and primary workspace hierarchy.

### Material and component ownership

Use the existing Solid, Atmospheric and Optical material hierarchy.

- Solid: dense information, forms, policies and transaction surfaces.
- Atmospheric: environmental composition and brand continuity.
- Optical: navigation, search consoles, selected states and
  restrained interaction surfaces.

The shared navigation owns the standard application navigation
geometry and appearance selector. Product pages must not create
independent visual copies of the global navigation.

Flights and Hotels consume `aero-search-console` for their shared
discovery composition. Compact Community and Itinerary search
forms reuse the corresponding compact-search roles.

Shared interaction owners:

| Component or role | Responsibility |
| --- | --- |
| `airport-picker.tsx` | Airport suggestions and selection |
| `travel-date-field.tsx` | Travel-date entry and calendar |
| `product-dialog.tsx` | Accessible dialog behavior |
| `form-controls.tsx` | Shared form controls |
| `button.tsx` | Shared product actions and navigation links |
| `booking-history.module.css` | Flight and Hotel history composition |
| `aero-workspace-heading` | Common authenticated heading layout |

Homepage search reuses airport and date components while preserving
its existing cinematic material treatment.

Customizable select styling is progressive enhancement. Native
browser selection remains an acceptable functional fallback.

New feature work should consume established roles and components
before introducing feature-specific alternatives.

### Editorial and operational composition

Community and public itinerary discovery use a shared heading,
content alignment and search hierarchy. Decorative mastheads are
not required for ordinary discovery pages.

Use real available photography rather than invented content or
irrelevant imagery. Text-only results must remain meaningful.

Account, booking history and notification workspaces use restrained
heading compositions and consistent actions. Empty states explain
the absence of records without introducing fabricated data.

Booking, hotel-detail and checkout content should scroll naturally.
The homepage scene and the existing contextual Journey Studio
inspector retain their intentional sticky behavior.

### Accessibility and performance constraints

The focused interactive element owns its visible keyboard focus
indicator. Avoid competing outlines on surrounding field wrappers.

Preserve keyboard navigation, dialog dismissal, accessible names,
native form behavior, reduced-motion support and browser
accessibility preferences.

Existing high-contrast compatibility behavior must not be removed
solely for visual consistency. The creative implementation added
targeted compatibility rules for shared controls. These additions
do not introduce another Aero appearance preference.

Do not introduce blanket forced-color overrides.

Preserve demand-based Three.js rendering, adaptive drawing-buffer
limits and the existing non-WebGL fallback. Texture-loader
consolidation and reduced redundant layout-property writes were
implemented during creative refinement. Quantified performance
improvement has not been established.

Do not add animation, dependencies or additional material layers
without a demonstrated product or visual requirement.

### Verification and acceptance boundary

Creative refinement was performed on
`refactor/aero-unified-design-system`, originating at `754e2f7`.

Reported development verification included:

- Global appearance: 10 of 10 targeted checks passed.
- Flight and Hotel discovery: 12 of 12 responsive/theme checks passed.
- Homepage shared search: desktop interaction checks passed before
  the responsive correction; four tablet/mobile theme checks passed
  after that correction.
- Shared content rails: 18 of 18 targeted checks passed.
- Discovery heading hierarchy: eight targeted checks passed.
- Community and public itinerary discovery: 12 of 12 targeted checks
  passed.
- Authenticated traveler access restored on the configured trusted
  frontend origin, `http://localhost:3000`.
- Repeated TypeScript, ESLint and diff-integrity checks passed.
- CSS governance inspected 22 changed stylesheets and detected no
  newly unresolved tokens within its detection coverage.
- Final source cleanup removed redundant appearance-menu styling
  and the duplicate mobile field-wrapper outline.

These are targeted development checks, not independent or
exhaustive acceptance totals. Final production regression testing
and integration verification remain separate.

Populated booking histories, checkout, administrator and moderator
surfaces have not received complete visual acceptance. Comprehensive
WCAG conformance and cross-browser verification are not claimed.

Functional requirements, security contracts, database integrity
and final release acceptance remain governed by the corresponding
engineering documentation and owner approval.

### Final production verification

Production verification was reported on 11 December 2026
against the uncommitted creative worktree based on `754e2f7`.

Runtime and compilation:

- Node.js 24.22.2 and npm 11.21.2 matched the committed pins.
- Next.js 16.4.6 optimized production compilation passed.
- TypeScript compilation passed.
- Static page generation completed 24 of 24 pages.
- Production frontend started on the trusted localhost:3000 origin.
- Existing backend remained on localhost:4000.

Consolidated production regression:

- Global appearance: 8 of 8 checks passed.
- Responsive geometry: 36 of 36 checks passed across desktop
  (1440px), tablet (768px) and mobile (390px), in both appearances.
- All six tested routes had zero horizontal overflow.
- Standard desktop navigation and product rails aligned.
- Homepage occupied the full viewport at all tested sizes.
- Homepage route-swap control was visible at all tested sizes.
- Shared calendar interaction: 6 of 6 route-theme checks passed,
  covering eight individual calendar controls.
- Calendar dismissal preserved field values and restored focus.
- No uncaught browser errors were reported in either automated run.

The initial production regression passed 46 of 50 checks.
Four calendar locators incorrectly assumed that accessible
button names contained the word "date". The corrected semantic
locator verified all six calendar route-theme combinations without
application changes or another production build.

The reconciled result is 50 of 50 targeted checks, rather than
a sum of overlapping test runs.

Live cinematic verification:

- Dusk appearance, reduced motion inactive, forced colors inactive.
- Earth scene reported ready.
- Navbar backdrop: blur(20px) saturate(1.65).
- Search backdrop: blur(3px) saturate(1.25).
- Homepage and viewport widths: 1440px.
- Horizontal overflow: 0px.
- Live Dusk scene readiness and optical materials were verified
  through owner-provided browser diagnostics. Complete subjective
  visual acceptance in both appearances was not explicitly recorded.

Acceptance boundary:

Creative production verification is complete within the reported
scope. This does not establish comprehensive WCAG compliance,
cross-browser acceptance, complete authenticated booking coverage,
or administrator and moderator visual acceptance.

Automated structural checks used reduced motion. Live scene evidence
was collected separately in the owner's normal browser.

The functional and academic release gates remain independent.
Integration into the release branch requires owner approval and
verification against the resulting combined revision.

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

## Consumer optical pilot — pending visual and regression acceptance

Flights is the initial consumer-workspace pilot. `aero.css` owns the
product optical material recipe (`aero-optical` with `data-aero-material`:
console, panel, ticket, review); `data-aero-optics="product"` enables the
shared action and field finish. Warm/cool/violet light is confined to
translucent fills. Neutral specular rims replace chromatic perimeter
strokes. Use native selection controls with `SelectionOption`, shared
`Breadcrumb`, `ProductDisclosure`, `TicketSurface`, and `FloatingReview`.
The static `data-aero-scene="orbital"` composition uses the existing
homepage scene capture, retaining its existing asset attribution; it does
not start another live renderer. Daybreak, reduced transparency and
forced colors have separate material treatments. Dense payment, staff and
policy surfaces retain the solid role. The homepage is unchanged.

Compact consumer routes may opt into `data-aero-layout="compact"`,
`data-aero-console-density="compact"`, and, for short route titles only,
`data-aero-heading-density="compact"` on their discovery heading. These
are reusable composition variants, not independent material recipes.
Keep minimum control sizes, native disclosure and selection semantics,
and the inline `FloatingReview` actions. Use the shared ticket geometry
only for travel objects with a genuine journey/stub composition. Daybreak
uses a lighter environmental illumination profile; Dusk retains the
cinematic orbital scene. The optical pilot remains pending acceptance.

Do not fan out to other routes until the pilot passes visual, keyboard,
responsive, contrast and functional review. Local browser studies are
not production dependencies or evidence of acceptance.

### Shared discovery adoption — verification pending

Flights and Hotels now consume `discovery-patterns.tsx` and its CSS module for
responsive search summaries, filter rails and groups, filter submission, result
headings and quantity counter geometry. The feature owns query parameters,
validation, selection and domain content. Property cards use the existing panel
material, not ticket geometry. Both search routes opt into the static orbital
scene and compact console; hotel detail and transactional screens retain their
existing composition. The three canonical gradient stops and the homepage
remain unchanged. Verify both routes and appearance variants before further
propagation.

### Shared consumer transaction adoption — verification pending

The existing product-workflow component family owns TransactionHeading,
TransactionSectionHeading and TransactionLedger. Travel detail, reservation,
booking history and checkout screens consume these shared roles without
duplicating navigation, material or section-heading recipes.

Discovery and public travel-detail screens may use the static orbital
environment. Transaction forms and payment surfaces remain solid.
The actions-only optical scope adopts the existing product action treatment
without applying optical input styles to sensitive forms.

Flight cabin and hotel room selections consume a common semantic selection
material while retaining their original domain controls. Hotel discovery
cards use compact media geometry and honest missing-photo states.

The canonical Horizon, Opal and Afterglow stops remain unchanged.
Functional behavior, payment contracts, permissions and homepage
composition are outside this batch. Visual, accessibility and functional
regression acceptance remain pending.

### Shared editorial discovery adoption — verification pending

Community and public itinerary discovery use the existing orbital environment,
optical console and panel materials, Breadcrumb, ResultsHeading and shared
product actions. Card materials are owned by aero.css. Public itinerary
filters use ProductDisclosure and native shared controls. Private library tiles
use the same panel material; editors retain solid fields and reading layouts.
The owner Journey Studio, homepage, API behavior and canonical gradients are
unchanged. Visual and functional verification remains pending.


### Shared operational adoption — verification pending

Identity, account settings, notifications, administration and moderation
consume the existing TransactionHeading, Breadcrumb, Button, ButtonLink,
Input and ProductDisclosure components where applicable.

Operational workspaces use solid theme-aware surfaces, shared spacing,
semantic state colors and the existing actions-only optical scope.
Moderation uses a dedicated staff hierarchy rather than Community
story navigation. Existing permissions, native confirmations, validation
and owning-domain API behavior remain unchanged.

The canonical Horizon, Opal and Afterglow gradients remain locked.
Provider-management route refinement, complete authenticated transaction
coverage and final functional and accessibility acceptance remain separate.


### Final frontend refinement consolidation

The airline and hotel provider workspaces adopt the existing shared
TransactionHeading, Breadcrumb, Button and ButtonLink components.
Operational surfaces remain solid and destructive confirmations
retain their existing domain behavior.

Duplicate forced-colors action declarations have been consolidated
while preserving their combined accessibility properties.

The locked homepage, Journey Studio composition, canonical gradient
stops, backend contracts and dependency versions remain unchanged.

Reported local browser evidence before this final batch:
- Discovery: 16 successful checks.
- Consumer transactions: 56 successful checks.
- Community and itineraries: 88 successful checks.
- Operational matrix: 100 of 104 checks initially passed.
- All eight moderation interaction regression checks passed after
  correcting the active-tab state-clearing defect.

Provider verification and production compilation are final local gates.
Populated checkout, booking details, moderation evidence, comprehensive
accessibility, performance and subjective visual acceptance remain
separate evidence requirements. This refinement is not a declaration
of exhaustive functional or academic release acceptance.
