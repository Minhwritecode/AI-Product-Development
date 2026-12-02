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
app="$directory/ios-build/Build/Products/Debug-iphonesimulator/App.app"
# Scope the ATS exception to the IPv4 fixture in the disposable simulator bundle.
plutil -replace NSAppTransportSecurity -xml \
  '<dict><key>NSExceptionDomains</key><dict><key>127.0.0.1</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict></dict></dict>' \
  "$app/Info.plist"
xcrun simctl install "$device" "$app"
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:15080/ready > /dev/null
evidence="$directory/mobile-qa/maestro"
if "$directory/maestro/bin/maestro" --device "$device" test --format junit --output "$directory/mobile-qa/junit.xml" \
  --debug-output "$evidence" --test-output-dir "$evidence" \
  -e PILOT_TABLE_TOKEN="$(cat "$directory/mobile-qa/table-token")" \
  -e MOBILE_QA_CASHIER_ID="$(cat "$directory/mobile-qa/cashier-id")" mobile/maestro; then
  exit 0
fi

# Keep request timings and error codes without writing headers, bodies or SQL to CI logs.
jq -Rrc -f scripts/mobile-qa-request-log.jq "$directory/mobile-qa/backend.log" || true
exit 1
