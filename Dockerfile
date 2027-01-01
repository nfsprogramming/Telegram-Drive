# syntax=docker/dockerfile:1

# Stage 1: Verify & build the React/TypeScript frontend
FROM node:20.18.3-alpine3.20 AS frontend-builder
WORKDIR /build/app

COPY app/package.json app/package-lock.json ./
RUN npm ci --ignore-scripts

COPY app/ ./
RUN npm run build

# Stage 2: Production Nginx runtime serving the static website (non-root)
FROM nginx:1.27.4-alpine3.21 AS runtime

# Remove default config and add hardened non-root config
RUN rm -f /etc/nginx/conf.d/default.conf && \
    mkdir -p /var/cache/nginx /var/log/nginx /var/run/nginx && \
    chown -R nginx:nginx /var/cache/nginx /var/log/nginx /var/run/nginx /etc/nginx/conf.d

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --chown=nginx:nginx website/ /usr/share/nginx/html/

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

USER nginx
CMD ["nginx", "-g", "daemon off;"]
