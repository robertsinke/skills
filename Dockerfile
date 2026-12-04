# Build context: this TypeScript source plus skills/ from a committed Git snapshot.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
RUN npm ci
COPY src ./src
COPY ui ./ui
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/build-ui ./ui
COPY package.json catalog.ts.yaml agents.ts.yaml ./
COPY skills ./skills
ENV CATALOG_FILE=/app/catalog.ts.yaml
USER node
EXPOSE 8000
CMD ["node", "dist/main.js"]
