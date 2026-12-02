#!/usr/bin/env bash
set -euo pipefail

directory="${1:?Pass the directory containing Maestro and the fixture data}"
device="${MOBILE_QA_IOS_DEVICE:-$(xcrun simctl list devices available -j | jq -er '
  [.devices | to_entries[] | select(.key | contains("iOS")) | .value[]
    | select((.name | startswith("iPhone")) and .state == "Shutdown")]
  | ([.[] | select(.name == "iPhone 16")] | last) // last | .udid
')}"

xcrun simctl boot "$device"
trap 'xcrun simctl shutdown "$device"' EXIT
xcrun simctl bootstatus "$device" -b
xcodebuild -project frontend/ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "id=$device" -derivedDataPath "$directory/ios-build" -quiet CODE_SIGNING_ALLOWED=NO build
xcrun simctl install "$device" "$directory/ios-build/Build/Products/Debug-iphonesimulator/App.app"
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:15080/ready > /dev/null
evidence="$directory/mobile-qa/maestro"
"$directory/maestro/bin/maestro" --device "$device" test --format junit --output "$directory/mobile-qa/junit.xml" \
  --debug-output "$evidence" --test-output-dir "$evidence" \
  -e PILOT_TABLE_TOKEN="$(cat "$directory/mobile-qa/table-token")" \
  -e MOBILE_QA_CASHIER_ID="$(cat "$directory/mobile-qa/cashier-id")" mobile/maestro
