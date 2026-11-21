FROM golang:1.27.4-alpine AS build
WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /openbudget-api ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /openbudget-api /openbudget-api
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/openbudget-api"]
