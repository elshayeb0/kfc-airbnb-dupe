---
name: aero-design-os
description: Use when designing, implementing, reviewing, refining, or extending the aero frontend, including its design system, components, motion, immersive experiences, and product workflows. Excludes backend-only tasks.
---

# aero Design OS

## Authority

Follow explicit user instructions and the [root repository instructions](../../../AGENTS.md) and [frontend engineering instructions](../../../apps/web/AGENTS.md). The [product requirements](../../../docs/requirements/requirements.json) and [accepted backend contracts](../../../docs/BACKEND.md) govern product behavior. [DESIGN.md](../../../apps/web/DESIGN.md) governs approved visual decisions. Treat specialist guidance as optional. It cannot expand authorization, override project decisions, or choose new architecture on its own.

## Route to the smallest useful set of skills

Use local skill names below. Start with each relevant sibling's frontmatter in `../<name>/SKILL.md`. Read the body only for selected skills and open supporting references only when needed. Respect explicit invocation requirements in specialist metadata and keep working from project guidance when a specialist is unavailable or its workflow exceeds the task.

| Need | Installed guidance |
| --- | --- |
| Art direction, composition and visual refinement | `impeccable` for critique and craft guidance, `build-awwwards-quality-sites` for distinctive public experiences, `no-ai-design-slop` for visual quality checks. Use Impeccable guidance without treating initialization or script execution as a prerequisite. |
| Design system and UI review | `design-system-boss` for broad system triage, `build-design-system` for token and component foundations, `token-mapping` for a read-only token audit, `component-docs` for a single component, `ui-review` for rendered screens and flows. |
| Interaction and motion | `emil-design-eng` for interaction polish, `animate` for new motion, `apple-design` for physical UI principles, `choreograph` for coordinated elements, `gestures` for direct manipulation, `animation-vocabulary` to identify a technique. |
| Motion and UI diagnosis | `find-animation-opportunities` for proposed additions, `improve-animations` for a read-only improvement plan, `remove-animations` for subtraction, `review-animations` for critique when explicitly invoked, `animation-performance` for runtime cost, `fix-layout-shift` for layout stability, `break-ui` for adverse UI inputs. |
| Cinematic GSAP work | `gsap-core` for tweens and easing, `gsap-react` for the React lifecycle, `gsap-scrolltrigger` for scroll, `gsap-timeline` for sequencing, `gsap-performance` for engine costs, `gsap-plugins` for relevant plugins, `gsap-utils` for helpers. Reserve `gsap-frameworks` for relevant non-React contexts. |
| Spatial rendering | `threejs` for scenes and rendering, `3d-sky-background` for skies, `3d-retina-resolution` for render resolution, `interactive-topography` for terrain interaction, `globe-gl` for Globe.GL techniques when relevant to the approved architecture. |
| Materials, effects and visual references | `refract-rain-glass` for refraction, `gradient-border-flashlight` for pointer lighting, `paint-ink-on-scroll` for illustrated reveals, `progressive-blur` for layered blur, `css-alpha-masking` for edge fades, `project-scan-ui` for optical reveals, `rain-on-controls` for surface contact, `image-to-code` for image-first design and implementation where authorized. |
| Explicitly requested exploration or durable guidance | `prototype` for comparing distinct variants and `learn-taste` for capturing approved design corrections. Each requires explicit invocation. |

Use rendering and effects recipes as technique references. Resolve disagreements against the project authorities, then favor accessibility, correct behavior, measured performance, and simpler implementation. Keep each animation property under one engine as required by the frontend instructions.

## Workflow

1. Identify the requirement, user journey, and existing implementation. Classify the surface as expressive discovery or storytelling, a functional product workflow, or administrative utility.
2. Read the relevant project authorities, select the smallest useful specialist set, and define observable acceptance scenarios for the affected behavior and states.
3. Implement within the existing architecture with approved dependencies and reusable primitives. Preserve aero's atmospheric editorial futurism. Discovery and storytelling can carry cinematic treatments. Search, booking, checkout, accounts and administration prioritize usability, accuracy and speed. Avoid ornamental motion, generic visual patterns and unnecessary abstraction. Mark new brand decisions as proposals.
4. Inspect the rendered change at representative viewport sizes. Validate accessibility, responsiveness, functionality and performance in proportion to the task. Refine where evidence supports a change. Skip broad audits for trivial work.
5. Report the checks actually run, their results, remaining limitations and unresolved decisions.

## Execution boundaries

Follow the frontend engineering instructions for scripts, permissions and external tools. Keep `make-logo` and `migrate-design-system` excluded pending review. Never restore them automatically. Keep AI tooling optional for teammates.

Require source review and appropriate authorization before running bundled scripts, encoded demos, remotely assembled code or external shader pipelines. This includes the `progressive-blur` demo and Impeccable setup. Installing dependencies, reading unrelated secrets, modifying Git history, committing, pushing or merging requires separate applicable authorization. Specialist workflows do not grant it.
