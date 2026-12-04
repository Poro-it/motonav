#!/usr/bin/env bash
# Development only: Keycloak and Postgres for MotoNav in one Podman pod (run in WSL).
#   Keycloak  http://localhost:8280   admin / admin
#   Postgres  localhost:5442          user motonav / motonav, databases motonav and keycloak
# Throwaway: `podman pod rm -f motonav` removes it; data lives in the named volume motonav-pg.
set -euo pipefail
podman pod exists motonav || podman pod create --name motonav -p 127.0.0.1:8280:8080 -p 127.0.0.1:5442:5432
podman container exists motonav-db || podman run -d --pod motonav --name motonav-db \
  -e POSTGRES_USER=motonav -e POSTGRES_PASSWORD=motonav -e POSTGRES_DB=motonav \
  -v motonav-pg:/var/lib/postgresql/data docker.io/library/postgres:17-alpine
podman start motonav-db >/dev/null
for i in $(seq 1 30); do podman exec motonav-db pg_isready -U motonav -q && break; sleep 1; done
podman exec motonav-db psql -U motonav -tc "SELECT 1 FROM pg_database WHERE datname='keycloak'" | grep -q 1 \
  || podman exec motonav-db psql -U motonav -c "CREATE DATABASE keycloak"
podman container exists motonav-kc || podman run -d --pod motonav --name motonav-kc \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin \
  -e KC_DB=postgres -e KC_DB_URL=jdbc:postgresql://localhost:5432/keycloak -e KC_DB_USERNAME=motonav -e KC_DB_PASSWORD=motonav \
  quay.io/keycloak/keycloak:26.0.7 start-dev --http-port=8080
podman start motonav-kc >/dev/null
echo "waiting for Keycloak..."
for i in $(seq 1 90); do curl -sf -o /dev/null http://localhost:8280/realms/master && { echo "Keycloak is up"; exit 0; }; sleep 2; done
echo "Keycloak did not answer in time"; exit 1
