# Stage 1: build dist/ (minified scripts for modern browsers plus the js-es5/ copy for old phones).
FROM node:22-alpine AS build
WORKDIR /app
COPY scripts ./scripts
COPY public ./public
RUN node scripts/build.mjs

# Stage 2: the Wi-Fi hub serving the built site. No npm packages are needed to run it.
FROM node:22-alpine
WORKDIR /app
COPY lan-hub.mjs ./
COPY --from=build /app/dist ./public
# Shared quizzes and saved results live in /data: mount a volume there so they survive updates.
ENV PORT=8080 DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "lan-hub.mjs"]
