FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd cmd
COPY internal internal
RUN CGO_ENABLED=0 go build -o /out/ ./cmd/...

FROM alpine:3
RUN adduser -D -u 10001 rig
COPY --from=build /out/ /usr/local/bin/
USER rig
