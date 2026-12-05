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

Font sourcing, loading, and fallback details remain unresolved. Do not imply that either font is already bundled or loaded.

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

The signature direction may combine an interactive atmospheric globe, sunrise-inspired lighting, cinematic scroll-driven camera transitions, editorial typography reveals, optical glass materials, restrained spatial depth, and meaningful micro-interactions.

Use these effects selectively where they strengthen place discovery, storytelling, or a clear transition. Keep content hierarchy and essential controls visible. Reserve optical glass for material accents and immersive treatments for meaningful moments.

Three.js and React Three Fiber are the intended foundation for immersive work, subject to implementation validation. Provide lightweight alternatives for constrained devices, unsupported WebGL, and reduced-motion preferences. Semantic HTML must carry all essential information and actions; shaders, canvas, and spatial controls are supplementary.

## Motion

Every animation must communicate hierarchy, continuity, feedback, or atmosphere. Avoid motion that delays an essential action. Use purposeful entrances and exits, natural easing, coherent choreography, interruption-safe interactions, and reduced-motion alternatives.

GSAP is intended for cinematic timelines and scroll-driven choreography. Motion is intended for appropriate interface transitions. Do not animate the same element property with competing engines. Dependency installation and implementation validation remain open.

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

**Unresolved:** final logo and brand assets; font licensing, sourcing, and loading; validated neutral and functional tokens and theme behavior; where each gradient is applied; which surfaces receive immersive treatments; supported-device thresholds and the implementation choice for each fallback; final motion details. Resolve these through product and implementation review. Do not treat proposals or targets as final decisions or measured results.
