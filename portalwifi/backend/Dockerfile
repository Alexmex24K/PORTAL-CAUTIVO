# ---- Etapa de build ----
FROM node:20-alpine AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- Etapa de producción ----
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh

# ffmpeg para comprimir la publicidad al subirla (1.16.0, ver
# optimizarPromoService.ts). Trae ffprobe, x264 y libwebp.
RUN apk add --no-cache ffmpeg

RUN addgroup -S appgroup && adduser -S appuser -G appgroup

# Se crea (y se le da dueño) ANTES de montar el volumen `promo_uploads` encima:
# así Docker inicializa el volumen nuevo con estos permisos, y appuser (no
# root) puede escribir ahí.
RUN mkdir -p /app/uploads/promo && chown -R appuser:appgroup /app/uploads

USER appuser

EXPOSE 4000

ENTRYPOINT ["./docker-entrypoint.sh"]
