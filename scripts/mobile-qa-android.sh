#!/usr/bin/env bash
set -euo pipefail

directory="${1:?Pass the directory containing Maestro and the fixture data}"
if [[ "$(adb get-serialno)" != emulator-* ]]; then
  printf '%s\n' 'Select a dedicated Android emulator for this suite.' >&2
  exit 1
fi
adb reverse tcp:15080 tcp:15080
cleanup() {
  adb shell cmd connectivity airplane-mode disable || true
  adb reverse --remove tcp:15080 || true
}
trap cleanup EXIT
adb install -r frontend/android/app/build/outputs/apk/debug/app-debug.apk
if "$directory/maestro/bin/maestro" test --format junit --output "$directory/mobile-qa/junit.xml" \
  --debug-output "$directory/mobile-qa/maestro" \
  -e PILOT_TABLE_TOKEN="$(cat "$directory/mobile-qa/table-token")" \
  -e MOBILE_QA_CASHIER_ID="$(cat "$directory/mobile-qa/cashier-id")" mobile/maestro mobile/maestro-android; then
  exit 0
fi

adb devices -l
adb logcat -d -s Capacitor chromium | grep -oE 'net::ERR_[A-Z_]+|Uncaught [A-Za-z]+Error|UNIMPLEMENTED' | sort -u || true
node --input-type=module - "$directory/mobile-qa" <<'JS'
import { glob, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const directory = process.argv[2];
const routes = (await readFile(join(directory, 'backend.log'), 'utf8')).matchAll(/"method":"([A-Z]+)","route":"([^"]+)","statusCode":(\d+)/g);
for (const [, method, route, status] of routes) console.log(method, route, status);

for await (const file of glob('maestro/**/screen-hierarchy/*.json', { cwd: directory })) {
  const hierarchy = JSON.parse(await readFile(join(directory, file), 'utf8'));
  const labels = new Set();

  function collect(node) {
    const attributes = node.attributes ?? {};
    const label = attributes.text || attributes.accessibilityText;

    if (label && !label.includes('://') && !label.includes('token=')) labels.add(label);
    for (const child of node.children ?? []) collect(child);
  }

  collect(hierarchy);
  console.log(basename(file), [...labels].slice(0, 30));
}
JS
exit 1
