# Product

Current implementation and acceptance status live in the [canonical project status](../../docs/CURRENT_STATUS.md). This product brief describes the product; it is not a status ledger.

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Travelers discover destinations and stories, search and book flights and hotels, plan trip itineraries and budgets, and participate in the travel community. Authorized staff use administrative and moderation workflows.

## Product Purpose

aero brings travel discovery, flight and hotel booking, itinerary planning, and community into one web product. Travelers can move from exploring a trip to arranging it and sharing what they learn.

## Operating Context

The Next.js web workspace uses the NestJS API for domain workflows. The [product requirements](../../docs/requirements/requirements.json) define scope, the [accepted backend contracts](../../docs/BACKEND.md) govern behavior, and the [frontend engineering instructions](AGENTS.md) govern implementation.

## Capabilities and Constraints

The current web app includes travel discovery, flight and hotel search and booking screens, checkout, itinerary planning, community and moderation, accounts, notifications, and provider and administration tools. Route availability does not establish end-to-end acceptance. The [delivery evidence](../../docs/DEVELOPER_GUIDE.md#evidence-boundary-and-remaining-work) describes verified coverage and outstanding work.

## Brand Commitments

Use the lowercase name aero. [DESIGN.md](DESIGN.md) is the authoritative visual specification, including typography, the Horizon, Opal, and Afterglow palettes, and the status of provisional values and open design decisions.

## Product Principles

- Give public discovery and storytelling room for expression.
- Prioritize clarity, speed, and accuracy in search, booking, checkout, account management, and administration.
- Make essential information and actions available through semantic HTML, including when immersive effects are unavailable.

## Accessibility & Inclusion

Target WCAG 2.2 AA. Use [DESIGN.md](DESIGN.md#accessibility-and-performance) for accessibility and performance acceptance targets.
