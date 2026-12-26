# NuitSignal — image de production (Next.js + PostgreSQL externe)
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# Tâches en arrière-plan (revue, lectures SuperHote et PriceLabs, rapport, import de relevé), surchargeables par l'environnement du déploiement (Coolify) :
# JOBS_POLL_INTERVAL_MS : intervalle (ms) de relecture de l'avancement par l'écran (250 à 60000) ;
# JOBS_MAX_CONCURRENCY : tâches exécutées en même temps sur tout le serveur (1 à 20) ;
# JOBS_TIMEOUT_SECONDS : secondes sans changement d'étape avant qu'une tâche soit déclarée en échec (10 à 86400).
ENV JOBS_POLL_INTERVAL_MS=2000 JOBS_MAX_CONCURRENCY=2 JOBS_TIMEOUT_SECONDS=300
RUN useradd -r -u 1001 app
COPY --from=build --chown=app /app/node_modules ./node_modules
COPY --from=build --chown=app /app/.next ./.next
COPY --from=build --chown=app /app/public ./public
COPY --from=build --chown=app /app/drizzle ./drizzle
COPY --from=build --chown=app /app/package.json /app/next.config.mjs ./
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=5 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Les migrations SQL (dossier drizzle/) sont appliquées au démarrage par l'application.
CMD ["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
