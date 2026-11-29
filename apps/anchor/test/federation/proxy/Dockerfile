# Stripe's smokescreen: an SSRF-filtering CONNECT proxy that denies private, loopback and link-local destinations.
FROM golang:1.26-alpine AS build
RUN go install github.com/stripe/smokescreen@v1.0.1

FROM alpine:3.22
COPY --from=build /go/bin/smokescreen /usr/local/bin/smokescreen
ENTRYPOINT ["smokescreen"]
