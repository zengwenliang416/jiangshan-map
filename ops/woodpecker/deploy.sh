#!/usr/bin/env bash
set -Eeuo pipefail

sha="${CI_COMMIT_SHA:-}"
repository="local/jiangshan-map"
image="${repository}:${sha}"
container="jiangshan-map"
previous="${container}-previous"
port="3140"
curl_image="curlimages/curl:8.16.0"
expected_title='<title>江山时序 · 中国历史地图时间轴'
old_image=""
renamed_previous=false
new_id=""

log() {
  printf '[jiangshan-map-deploy] %s\n' "$*"
}

fail() {
  log "ERROR: $*"
  exit 1
}

rollback() {
  local exit_code=$?
  trap - EXIT
  trap '' INT TERM
  if [[ -n "${new_id}" ]]; then
    log "removing failed container ${new_id}"
    docker rm -f "${new_id}" >/dev/null || log "ERROR: rollback could not remove container ${new_id}" >&2
  fi
  if [[ "${renamed_previous}" == true ]]; then
    log "restoring ${previous} as ${container}"
    if docker rename "${previous}" "${container}"; then
      docker start "${container}" >/dev/null || log "ERROR: rollback could not start ${container}" >&2
    else
      log "ERROR: rollback could not rename ${previous} to ${container}" >&2
    fi
  fi
  exit "${exit_code}"
}

trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

[[ "${sha}" =~ ^[0-9a-fA-F]{40}$ ]] || fail "CI_COMMIT_SHA must be a 40-character hex Git SHA"

export DOCKER_BUILDKIT=1

log "building ${image}"
docker build \
  --file Dockerfile \
  --label "org.opencontainers.image.revision=${sha}" \
  --tag "${image}" \
  .

docker image inspect "${curl_image}" >/dev/null 2>&1 || docker pull --quiet "${curl_image}" >/dev/null

if docker container inspect "${previous}" >/dev/null 2>&1; then
  docker rm -f "${previous}" >/dev/null
fi
if docker container inspect "${container}" >/dev/null 2>&1; then
  old_image="$(docker container inspect --format '{{.Config.Image}}' "${container}")"
  docker rename "${container}" "${previous}"
  renamed_previous=true
  docker stop "${previous}" >/dev/null
fi

log "starting ${container} from ${image}"
new_id="$(docker create \
  --name "${container}" \
  --restart unless-stopped \
  --publish "127.0.0.1:${port}:80" \
  "${image}")"
docker start "${new_id}" >/dev/null

log "waiting for http://127.0.0.1:${port}/"
healthy=false
SECONDS=0
while ((SECONDS < 60)); do
  if response="$(docker run --rm --network host "${curl_image}" \
    --silent --max-time 3 --write-out '\n%{http_code}' "http://127.0.0.1:${port}/")" \
    && [[ "${response##*$'\n'}" == 200 && "${response}" == *"${expected_title}"* ]]; then
    healthy=true
    break
  fi
  sleep 1
done
[[ "${healthy}" == true ]] || fail "${container} did not serve the site with HTTP 200 within 60s"

trap - EXIT INT TERM
if [[ "${renamed_previous}" == true ]]; then
  docker rm -f "${previous}" >/dev/null
fi

image_refs="$(docker image ls --format '{{.Repository}}:{{.Tag}}' "${repository}")"
retained_previous=""
while IFS= read -r ref; do
  [[ -n "${ref}" && "${ref}" != "${image}" ]] || continue
  if [[ "${ref}" == "${old_image}" ]]; then
    retained_previous="${ref}"
    break
  fi
  [[ -n "${retained_previous}" ]] || retained_previous="${ref}"
done <<<"${image_refs}"
while IFS= read -r ref; do
  [[ -n "${ref}" && "${ref}" != "${image}" && "${ref}" != "${retained_previous}" ]] || continue
  log "removing image ${ref}"
  docker image rm "${ref}" >/dev/null
done <<<"${image_refs}"

log "deployed ${sha} on 127.0.0.1:${port}"
