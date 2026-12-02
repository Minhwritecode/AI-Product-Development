#!/usr/bin/env bash
set -euo pipefail

export MAESTRO_CLI_NO_ANALYTICS=true

destination="${1:?Pass a temporary Maestro installation directory}"
version=2.12.1
digest=54dbb0716425626604973cbb374c585ca30272375d9ce15177a1152765ddd9d7

mkdir -p "$destination"
curl --fail --silent --show-error --location --max-time 180 \
  "https://github.com/mobile-dev-inc/maestro/releases/download/cli-$version/maestro.zip" \
  -o "$destination/maestro.zip"
(cd "$destination" && printf '%s  maestro.zip\n' "$digest" | shasum -a 256 -c -)
unzip -q -o "$destination/maestro.zip" -d "$destination"
"$destination/maestro/bin/maestro" --version
