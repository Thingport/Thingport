#!/bin/bash
# Puts the newest release on demo.thingport.net. demo-update.yml runs it over SSH after a release, with a key that can
# start this and nothing else. It's installed on that server by hand, as /usr/local/sbin/thingport-update: copy it there
# again after changing it.
#
# By hand, `thingport-update 1.10.1` puts that version there instead. The database isn't taken back with it: the copies
# made before each update are in backups/, beside the compose file.
#
# Migrations change the database, so two versions can't run side by side. The app is stopped, the database copied, and
# the new version started; Caddy holds visitors' requests meanwhile (lb_try_duration). A version that doesn't become
# healthy is taken off again, and the database put back if it had changed it.
#
# What it prints ends up in a public log: never the app's own output, nor anything from .env.
set -euo pipefail
IMAGE=ghcr.io/thingport/thingport
# The next three are only set to try this on another copy of the setup; SSH doesn't pass them on.
DIR=${THINGPORT_DIR:-/root/thingport}
LIVE=${THINGPORT_LIVE:-$IMAGE:latest} # what the compose file runs
PATIENCE=${THINGPORT_PATIENCE:-300}   # seconds; the migrations are in it
PREVIOUS=${LIVE%:*}:previous

# A dropped connection mustn't end this halfway.
trap '' HUP PIPE
say() { echo "$*" 2> /dev/null || true; }

version=
[ -n "${SSH_ORIGINAL_COMMAND:-}" ] || version=${1:-}
[[ $version =~ ^[A-Za-z0-9._-]*$ ]] || {
  say "That isn't a version."
  exit 2
}
exec 9> "/run/thingport-update.lock"
flock -w 600 9 || {
  say "Another update is still running."
  exit 1
}
cd "$DIR"
umask 077
mkdir -p backups

app() { docker compose ps -aq thingport; }
in_db() { docker compose exec -T db sh -c "$1" 9>&-; }
migrations() { in_db 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select count(*), max(started_at) from _prisma_migrations"'; }
label() { docker image inspect "$1" --format '{{index .Config.Labels "org.opencontainers.image.version"}} ({{printf "%.7s" (index .Config.Labels "org.opencontainers.image.revision")}})'; }
start() { docker compose up -d --no-deps --pull never thingport > /dev/null 2>&1 9>&-; }
healthy() {
  local port end=$((SECONDS + $1))
  while [ $SECONDS -lt $end ]; do
    port=$(docker compose port thingport 8080 2> /dev/null | sed 's/.*://') || port=
    [ -n "$port" ] && [ "$port" != 0 ] && curl -fs -m 5 -o /dev/null "http://127.0.0.1:$port/api/health" && return 0
    # It keeps ending and being started again.
    [ "$(docker inspect -f '{{.RestartCount}}' "$(app)" 2> /dev/null || echo 0)" -lt 4 ] || return 1
    sleep 1
  done
  return 1
}

old=$(docker inspect -f '{{.Image}}' "$(app)")
if ! docker pull -q "$IMAGE:${version:-latest}" > /dev/null 2>&1; then
  # By hand, one that's only on this server will do.
  [ -n "$version" ] && docker image inspect "$IMAGE:$version" > /dev/null 2>&1 || {
    say "Couldn't get the image."
    exit 1
  }
fi
new=$(docker image inspect -f '{{.Id}}' "$IMAGE:${version:-latest}")
docker tag "$new" "$LIVE"
if [ "$new" = "$old" ] && healthy 5; then
  say "Already on $(label "$new")."
  exit 0
fi

say "From $(label "$old") to $(label "$new")"
before=$(migrations)
stamp=$(date -u +%Y%m%d-%H%M%S)
copy=backups/$stamp.dump

# From here on anything that goes wrong ends in the old version running again.
back() {
  trap - EXIT
  set +e
  say "The new version didn't work. Putting the old one back; its log is backups/$stamp.log on the server."
  docker logs "$(app)" > "backups/$stamp.log" 2>&1
  docker compose stop -t 30 thingport > /dev/null 2>&1
  docker tag "$old" "$LIVE"
  if [ -s "$copy" ] && [ "$(migrations)" != "$before" ]; then
    # The changed database is kept under another name until the next time this happens.
    in_db 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "drop database if exists \"${POSTGRES_DB}_failed\" with (force)" -c "alter database \"$POSTGRES_DB\" rename to \"${POSTGRES_DB}_failed\"" -c "create database \"$POSTGRES_DB\"" ' > /dev/null 2>> "backups/$stamp.log" \
      && in_db 'pg_restore --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$copy" > /dev/null 2>> "backups/$stamp.log" \
      && say "The database is as it was before." || say "The database could NOT be put back. The copy is $copy."
  fi
  start
  healthy 120 && say "$(label "$old") is running again." || say "The old version isn't answering either: look at the server."
  exit 1
}
trap back EXIT

docker compose stop -t 30 thingport > /dev/null 2>&1
in_db 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$copy.part" 2> /dev/null
mv "$copy.part" "$copy"
start
healthy "$PATIENCE"
trap - EXIT
say "$(label "$new") is live"

# Kept to go back to: the version before this one, and five copies of the database.
gone=$(docker image inspect -f '{{.Id}}' "$PREVIOUS" 2> /dev/null || true)
docker tag "$old" "$PREVIOUS"
if [ -n "$gone" ] && [ "$gone" != "$old" ] && [ "$gone" != "$new" ]; then docker rmi "$gone" > /dev/null 2>&1 || true; fi
find backups -name '*.dump' | sort -r | tail -n +6 | xargs -r rm -f
find backups -name '*.part' -delete
