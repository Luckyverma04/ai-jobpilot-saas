FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
COPY backend/prisma backend/prisma

RUN npm ci --include=dev

COPY packages packages
COPY backend backend
COPY frontend frontend

RUN npm run prisma:generate && npm run build
RUN npx --workspace=@jobpilot/backend playwright install --with-deps chromium

RUN mkdir -p /app/backend/storage/private/screenshots /app/backend/storage/private/resumes \
  && chown -R node:node /app

USER node

ENV NODE_ENV=production
ENV PORT=4000

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# For dedicated BullMQ/Playwright worker containers, override CMD with:
# ["npm", "run", "worker:start", "--workspace=@jobpilot/backend"]
CMD ["npm", "run", "start", "--workspace=@jobpilot/backend"]
