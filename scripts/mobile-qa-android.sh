#!/usr/bin/env bash
set -euo pipefail

directory="${1:?Pass the directory containing Maestro and the fixture data}"
device="$(adb get-serialno)"
if [[ "$device" != emulator-* ]]; then
  printf '%s\n' 'Select a dedicated Android emulator for this suite.' >&2
  exit 1
fi
evidence="$directory/mobile-qa/maestro"
run_bounded() {
  node --input-type=module -e '
    import { spawnSync } from "node:child_process";

    const [seconds, command, ...args] = process.argv.slice(1);
    const result = spawnSync(command, args, {
      timeout: Number(seconds) * 1000, killSignal: "SIGKILL", stdio: "inherit"
    });
    if (result.error) console.error(`${command} did not finish: ${result.error.code}`);
    process.exitCode = result.status ?? 1;
  ' -- "$@"
}
adb_on_emulator() { run_bounded 15 adb -s "$device" "$@"; }
emulator_online() { [[ "$(adb_on_emulator get-state 2>/dev/null)" == device ]]; }

curl --fail --silent --show-error --max-time 5 http://127.0.0.1:15080/ready > /dev/null
adb_on_emulator reverse tcp:15080 tcp:15080
cleanup() {
  if emulator_online; then
    adb_on_emulator shell cmd connectivity airplane-mode disable || true
    adb_on_emulator reverse --remove tcp:15080 || true
  fi
}
trap cleanup EXIT
run_bounded 90 adb -s "$device" install -r frontend/android/app/build/outputs/apk/debug/app-debug.apk
maestro=(run_bounded 420 "$directory/maestro/bin/maestro" --device "$device" test --format junit
  --debug-output "$evidence" --test-output-dir "$evidence")
staff_result=0
guest_result=0

# Start the staff journey on the freshly installed APK with its own driver session.
"${maestro[@]}" --output "$directory/mobile-qa/junit-staff.xml" \
  -e MOBILE_QA_CASHIER_ID="$(cat "$directory/mobile-qa/cashier-id")" mobile/maestro/staff-session.yaml || staff_result=$?
if emulator_online; then
  "${maestro[@]}" --output "$directory/mobile-qa/junit-guest.xml" \
    -e PILOT_TABLE_TOKEN="$(cat "$directory/mobile-qa/table-token")" \
    mobile/maestro/guest-table.yaml mobile/maestro/guest-queue.yaml mobile/maestro-android || guest_result=$?
else
  printf '%s\n' 'The Android emulator disconnected during the staff flow.' >&2
  guest_result=1
fi

if [[ $staff_result == 0 && $guest_result == 0 ]]; then
  exit 0
fi

run_bounded 15 adb devices -l || true
inspect_webview() {
  local pid port
  pid="$(adb_on_emulator shell pidof -s vn.luminex.operations | tr -d '\r' || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]] && port="$(adb_on_emulator forward tcp:0 "localabstract:webview_devtools_remote_$pid")"; then
    run_bounded 15 node scripts/mobile-qa-android-webview.mjs "$port" || true
    adb_on_emulator forward --remove "tcp:$port" || true
  fi
}
if emulator_online; then
  adb_on_emulator shell dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' || true
  adb_on_emulator logcat -d -s Capacitor chromium | grep -oE 'net::ERR_[A-Z_]+|Uncaught [A-Za-z]+Error|UNIMPLEMENTED' | sort -u || true
  inspect_webview
  adb_on_emulator shell am force-stop vn.luminex.operations || true
  adb_on_emulator shell am start -W -a android.intent.action.VIEW -d 'luminex://open/guest?branchId=branch_central' -p vn.luminex.operations || true
  sleep 2
  inspect_webview
fi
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
