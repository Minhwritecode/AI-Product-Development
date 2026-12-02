#!/usr/bin/env bash
set -euo pipefail

directory="${1:?Pass the directory containing Maestro and the fixture data}"
if [[ "$(adb get-serialno)" != emulator-* ]]; then
  printf '%s\n' 'Select a dedicated Android emulator for this suite.' >&2
  exit 1
fi
(cd frontend/android && ./gradlew :app:assembleDebug --console=plain)
adb reverse tcp:15080 tcp:15080
cleanup() {
  adb shell cmd connectivity airplane-mode disable || true
  adb reverse --remove tcp:15080 || true
}
trap cleanup EXIT
adb install -r frontend/android/app/build/outputs/apk/debug/app-debug.apk
"$directory/maestro/bin/maestro" test --format junit --output "$directory/mobile-qa/junit.xml" \
  -e PILOT_TABLE_TOKEN="$(cat "$directory/mobile-qa/table-token")" \
  -e MOBILE_QA_CASHIER_ID="$(cat "$directory/mobile-qa/cashier-id")" mobile/maestro
"$directory/maestro/bin/maestro" test --format junit --output "$directory/mobile-qa/junit-offline.xml" mobile/maestro-android
