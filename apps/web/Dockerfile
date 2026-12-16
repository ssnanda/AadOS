FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
# No package needs its install script here. The optional "canvas" package (PDF page images, unused) downloads a binary from
# GitHub with no time limit, and a stalled connection held a release for over 9 minutes.
RUN npm ci --no-audit --no-fund --ignore-scripts --fetch-timeout=30000 --fetch-retries=4
COPY . .
RUN npm run check && npm run build

FROM node:22-alpine
RUN apk add --no-cache imagemagick tesseract-ocr tesseract-ocr-data-eng
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY --from=builder /app/build ./build
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
RUN addgroup -S aados && adduser -S aados -G aados && mkdir -p /data/aados && chown aados:aados /data/aados
USER aados
EXPOSE 3000
CMD ["node", "build"]
