#!/usr/bin/env bash
set -euo pipefail

directory="${1:?Pass the directory containing Maestro and the fixture data}"
device="$(adb get-serialno)"
if [[ "$device" != emulator-* ]]; then
  printf '%s\n' 'Select a dedicated Android emulator for this suite.' >&2
  exit 1
fi
evidence="$directory/mobile-qa/maestro"
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:15080/ready > /dev/null
adb reverse tcp:15080 tcp:15080
cleanup() {
  adb shell cmd connectivity airplane-mode disable || true
  adb reverse --remove tcp:15080 || true
}
trap cleanup EXIT
adb install -r frontend/android/app/build/outputs/apk/debug/app-debug.apk
maestro=("$directory/maestro/bin/maestro" --device "$device" test --format junit
  --debug-output "$evidence" --test-output-dir "$evidence")
staff_result=0
guest_result=0

# Start the staff journey on the freshly installed APK with its own driver session.
"${maestro[@]}" --output "$directory/mobile-qa/junit-staff.xml" \
  -e MOBILE_QA_CASHIER_ID="$(cat "$directory/mobile-qa/cashier-id")" mobile/maestro/staff-session.yaml || staff_result=$?
"${maestro[@]}" --output "$directory/mobile-qa/junit-guest.xml" \
  -e PILOT_TABLE_TOKEN="$(cat "$directory/mobile-qa/table-token")" \
  mobile/maestro/guest-table.yaml mobile/maestro/guest-queue.yaml mobile/maestro-android || guest_result=$?

if [[ $staff_result == 0 && $guest_result == 0 ]]; then
  exit 0
fi

adb devices -l
adb shell dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' || true
adb logcat -d -s Capacitor chromium | grep -oE 'net::ERR_[A-Z_]+|Uncaught [A-Za-z]+Error|UNIMPLEMENTED' | sort -u || true
inspect_webview() {
  local pid port
  pid="$(adb shell pidof -s vn.luminex.operations | tr -d '\r' || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]] && port="$(adb forward tcp:0 "localabstract:webview_devtools_remote_$pid")"; then
    node scripts/mobile-qa-android-webview.mjs "$port" || true
    adb forward --remove "tcp:$port" || true
  fi
}
inspect_webview
adb shell am force-stop vn.luminex.operations
adb shell am start -W -a android.intent.action.VIEW -d 'luminex://open/guest?branchId=branch_central' -p vn.luminex.operations || true
sleep 2
inspect_webview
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
    const label = attributes.text || attributes.accessibilityText || attributes['content-desc'];

    if (label && !label.includes('://') && !label.includes('token=')) labels.add(label);
    for (const child of node.children ?? []) collect(child);
  }

  collect(hierarchy);
  console.log(basename(file), [...labels].slice(0, 30));
}
JS
exit 1
