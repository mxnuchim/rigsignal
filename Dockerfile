FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd cmd
COPY internal internal
RUN CGO_ENABLED=0 go build -o /out/ ./cmd/...

FROM node:24-alpine AS web
WORKDIR /src
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web ./
RUN npm run build

FROM alpine:3 AS services
RUN adduser -D -u 10001 rig
COPY --from=build /out/ /usr/local/bin/
USER rig

# The same programs, plus the web app they serve.
FROM services AS app
COPY --from=web /src/dist /srv/web

# Default target, so other builds do not need Node.
FROM services
