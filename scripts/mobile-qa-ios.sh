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
cashier_id="$(cat "$directory/mobile-qa/cashier-id")"
table_token="$(cat "$directory/mobile-qa/table-token")"
result=0
maestro=("$directory/maestro/bin/maestro" --device "$device" test --no-reinstall-driver --format junit)

# Authorize the simulator to open this URL scheme before testing a real QR.
# The consent dialog can consume the first launch on a freshly installed app.
xcrun simctl openurl "$device" 'luminex://open/'
"${maestro[@]}" --output "$directory/mobile-qa/junit-link-consent.xml" \
  --debug-output "$evidence/link-consent" --test-output-dir "$evidence/link-consent" mobile/support/confirm-ios-link.yaml
xcrun simctl terminate "$device" vn.luminex.operations > /dev/null 2>&1 || true

run_flow() {
  local name="$1" link="$2" flow="$3"
  # Send the URL through iOS itself. Maestro accepts the first-launch prompt
  # by its label when the simulator presents one.
  if ! xcrun simctl openurl "$device" "$link" ||
     ! "${maestro[@]}" --output "$directory/mobile-qa/junit-$name.xml" \
        --debug-output "$evidence/$name" --test-output-dir "$evidence/$name" \
        -e PILOT_TABLE_TOKEN="$table_token" \
        -e MOBILE_QA_CASHIER_ID="$cashier_id" "$flow"; then
    result=1
  fi
}

run_flow table "luminex://open/guest/table?token=$table_token" mobile/maestro/guest-table.yaml
run_flow invalid-table 'luminex://open/guest/table?token=invalid-mobile-qa-token-placeholder' mobile/support/invalid-table-qr.yaml
run_flow queue 'luminex://open/guest?branchId=branch_central' mobile/maestro/guest-queue.yaml
run_flow staff 'luminex://open/staff/inventory' mobile/maestro/staff-session.yaml

# Keep request timings and error codes without writing headers, bodies or SQL to CI logs.
if [[ $result != 0 ]]; then
  jq -Rrc -f scripts/mobile-qa-request-log.jq "$directory/mobile-qa/backend.log" || true
fi
exit "$result"
