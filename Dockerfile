# PDF-7.3 optional cloud deployment: one image runs the built NestJS API (private, localhost:4000) and the built Next.js
# frontend (public, 0.0.0.0:$PORT, proxying /api to the API). No secrets are baked in; the platform injects them at runtime.
# See docs/DEPLOYMENT.md. Deploy only after the Milestone 2 frontend is complete.

FROM node:24.22.2-bookworm-slim AS build
WORKDIR /app
RUN npm install --global npm@11.21.2
COPY package.json package-lock.json .nvmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci
COPY . .
# Next.js bakes the /api rewrite destination at build time; the API listens on localhost inside the same container.
ENV API_INTERNAL_URL=http://127.0.0.1:4000
ENV NEXT_TELEMETRY_DISABLED=1
# Next.js embeds this public Stripe test key in the browser bundle at build time.
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
RUN npm run build --workspace @giu/api && npm run build --workspace @giu/web

FROM node:24.22.2-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV API_INTERNAL_URL=http://127.0.0.1:4000
ENV API_PORT=4000
RUN npm install --global npm@11.21.2
COPY package.json package-lock.json .nvmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/docs/requirements/evaluation-seed.json docs/requirements/evaluation-seed.json
COPY --from=build /app/apps/api/assets apps/api/assets
COPY --from=build /app/apps/web/.next apps/web/.next
COPY --from=build /app/apps/web/public apps/web/public
COPY --from=build /app/apps/web/next.config.ts apps/web/next.config.ts
COPY deploy/start-production.mjs deploy/start-production.mjs
USER node
EXPOSE 3000
CMD ["node", "deploy/start-production.mjs"]
