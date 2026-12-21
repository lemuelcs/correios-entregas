FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY .npmrc package.json package-lock.json turbo.json ./
COPY frontend/package.json frontend/package.json
COPY backend/package.json backend/package.json

# O `@tevunia/ia` é um pacote privado no GitHub Packages (ADR-0153). O `.npmrc` só nomeia o
# registro; o token entra como segredo do BuildKit, só neste comando:
#   NPM_TOKEN=... docker build --secret id=npm_token,env=NPM_TOKEN .
RUN --mount=type=secret,id=npm_token,required=true \
  export NPM_TOKEN="$(cat /run/secrets/npm_token)" \
  && npm ci

COPY frontend ./frontend

RUN npm run build --workspace frontend

FROM nginx:1.27-alpine AS runtime

COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]

