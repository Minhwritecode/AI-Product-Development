# Vận hành phát hành · Tuần 15–16

## Dữ liệu và quyền · PRD-PROD-FR-029–038

- Báo cáo chỉ cho Owner/Admin/Manager trong branch scope. Ngày dùng timezone
  chi nhánh. Số bàn bận là ảnh chụp lúc đọc, còn số phiên và thời gian phục vụ
  theo ngày đã chọn. Bộ lọc ca áp dụng cho dữ liệu thu ngân. Báo cáo và JSON
  export đọc từ một snapshot PostgreSQL, tối đa 100 bill và dòng ngoại lệ mỗi nhóm.
- Mỗi dòng order gửi mới giữ recipe version được xuất bản đúng trạm và định lượng
  chuẩn tại thời điểm gửi. Báo cáo chỉ tính khi phiếu đã phục vụ. Dòng lịch sử
  thiếu mapping hiển thị ngoại lệ. Tổng tiêu hao lý thuyết không cập nhật tồn.
- POS review nhận dữ liệu chuẩn tối thiểu theo branch/source/event key. Replay
  chỉ xác nhận mapping và chuyển sang chờ duyệt. Chưa ghi nhận doanh số hoặc stock
  từ POS ngoài. Trợ lý cục bộ chỉ trả tóm tắt/gợi ý và yêu cầu người dùng xem xét.

## Triển khai web

1. Chạy `npm ci`, lint, typecheck, test và build bằng Node 22. Luồng CI tạo database
   mới, chạy migration, seed, kiểm tra PostgreSQL và restore một bản dump.
2. Đặt `CORS_ALLOWED_ORIGINS` thành các origin chính xác, phân tách bằng dấu phẩy
   nếu web/API khác origin. Thêm origin WebView của nền tảng phát hành khi cần.
   Nếu cùng origin, phục vụ frontend và reverse-proxy `/api` qua HTTPS.
3. Kiểm tra `/health` và `/ready`. Nếu readiness trả 503, dừng nhận traffic mới và
   kiểm tra kết nối PostgreSQL. Giữ phiên bản app cũ cho rollback.
4. Thu thập log theo request ID, route template, mã phản hồi và thời gian. Không
   thêm request body, query string, token hoặc dữ liệu thanh toán vào log. Theo
   dõi tỷ lệ 5xx, 429, thời gian phản hồi, readiness và các event thông báo ở trạng
   thái FAILED. Ứng dụng giới hạn request theo IP/process; ingress phía trước cần
   giới hạn theo IP tin cậy nếu chạy nhiều replica. Chỉ bật `TRUST_ONE_PROXY=true`
   khi backend nằm sau đúng một proxy ghi đè `X-Forwarded-For` và client không
   truy cập trực tiếp backend. Docker Compose chỉ publish backend trên loopback.

### Diễn tập prerelease và xác minh staging

1. Sau khi merge, phát hành tag beta hoặc RC qua workflow CI. Lấy hai digest từ
   GitHub Release và giữ cặp digest của bản staging hiện tại để rollback.
2. Chạy workflow **Staging acceptance** từ `main` với tag mới. Job diễn tập kéo
   đúng hai digest, khởi động Compose và PostgreSQL tạm, chạy Chrome, hàng chờ QR,
   phục vụ, thu tiền, nhập và chuyển kho, báo cáo, restore và gián đoạn PostgreSQL.
   Kết quả ghi digest vào Actions Summary.
   Điền `rollback_tag` để chạy thêm rollback trong Compose tạm. Workflow chụp
   database khi chạy cặp image cũ, nâng cấp và chạy nghiệm thu, sau đó phục hồi
   snapshot trước nâng cấp và kiểm tra đăng nhập trên cặp image cũ.
3. Đặt hai digest đã qua diễn tập trên môi trường staging và triển khai theo
   hạ tầng của nhà hàng. Bật `verify_staging` trong workflow khi đã cấu hình biến
   `STAGING_ORIGIN` của GitHub Environment `staging` thành origin HTTPS.
   Job này đọc `/health`, `/ready` và `/guest` qua ingress. Tài khoản và dữ liệu
   smoke chỉ có trong Compose tạm.
4. Ghi nhận digest đang phục vụ, dữ liệu đối soát, diễn tập rollback staging và
   người tiếp nhận cảnh báo. Dùng [hồ sơ chi nhánh](pilot-branch-profiles.md)
   đã được duyệt cho nghiệm thu nghiệp vụ.

## Backup và phục hồi

- Trước migration, tạo snapshot của môi trường đích và thử restore ở database mới.
  Với PostgreSQL CLI cùng major, lưu dump custom bằng `pg_dump -Fc --no-owner
  --no-acl`. Dùng `pg_restore --exit-on-error --no-owner --no-acl` vào database
  rỗng. Giữ DSN trong môi trường được cấp quyền.
- So khớp phiên bản migration, inventory ledger, hóa đơn, thanh toán và audit
  trước khi chuyển traffic. Chạy smoke login, đọc tồn/số dư và ghi nhận thanh
  toán trên bản sao. Giữ khóa ghi trong lúc đổi đường kết nối để tránh hai nơi
  cùng ghi giao dịch. Migration 014 bổ sung dữ liệu; khi rollback app giữ schema
  bổ sung và dùng restore nếu dữ liệu đã hỏng.
- Sau timeout thanh toán giữ trạng thái chờ cho đến khi có xác nhận gateway. Retry
  cùng idempotency key. Không thu lại chỉ vì kết nối bị gián đoạn. Khi push ngoài
  lỗi, theo dõi outbox và dùng inbox trong ứng dụng.

## Mobile Android/iOS

- Dự án Capacitor dùng chung API và giao diện web. Android cần JDK 21 và SDK 36. Đặt `VITE_API_BASE_URL` thành
  API HTTPS của môi trường tương ứng và `VITE_PUBLIC_WEB_ORIGIN` thành origin QR
  đã xác minh. Chạy `npm run mobile:sync --workspace frontend`.
- Mở `frontend/android` trong Android Studio và `frontend/ios/App/App.xcodeproj`
  trong Xcode. Dự án nhận các deep link `luminex://open/guest`,
  `luminex://open/guest/table?token=…` và `luminex://open/staff/tasks` hoặc
  `/staff/queue`, `/staff/inventory`, `/staff/serving`. Staff phải đăng nhập và
  có quyền với màn đích. Liên kết HTTPS cần App Links/Universal Links của domain
  phát hành, certificate fingerprint và Apple Team ID trước khi bật ngoài máy dev.
- Khi mất mạng, màn đã mở có thể hiển thị dữ liệu cũ. Các thao tác gọi API báo
  trạng thái mất mạng để nhân viên thử lại. Phiên staff được giữ để khôi phục
  sau sự cố kết nối. Không lưu bản sao offline của bill, thông tin khách hoặc
  token QR trong cache dùng chung.
- Push thiết bị cần cấu hình APNs/FCM, signing và kênh phát hành trước khi gửi
  thật. Đặt `STATION_NOTIFICATION_INCLUDE_DEVICES=true` chỉ khi gateway HTTPS dành riêng
  cho push đã sẵn sàng. Server/Manager đăng ký hoặc tắt thiết bị theo chi nhánh.
  Gateway nhận thêm mảng `devices` ({platform, token}) và chỉ được dùng để giao
  thông báo. Không log hoặc lưu token ở gateway. Outbox xác nhận sau receipt.
  Thiết bị hết hạn, người mất quyền và phiên đã đăng xuất bị loại khỏi danh sách.
  Chưa nghiệm thu APNs/FCM trên thiết bị thật.

### Nghiệm thu thiết bị

Workflow **Native mobile QA** chạy Maestro trên Android Emulator và iPhone
Simulator khi thay đổi mobile, frontend hoặc backend. Hai job build app từ
cùng mã nguồn và khởi tạo PostgreSQL tạm riêng. Android dùng ảnh hệ thống
AOSP Android 15. Maestro chạy hàng chờ song ngữ,
QR đúng bàn và mã lỗi, đăng nhập Thu ngân, giới hạn deep link, đăng xuất và
thu hồi tài khoản đang đăng nhập. Android có thêm bước bật chế độ máy bay,
xem dữ liệu cũ rồi thử lại. iPhone Simulator nhận deep link qua `simctl openurl`,
sau đó Maestro kiểm tra màn hình và thao tác người dùng. QR tại bàn được mở
khi app chưa chạy. Mã không hợp lệ được mở tiếp trên app đang chạy.
Artifact của từng job chứa báo cáo JUnit và ảnh khi một bước thất bại.
Bước khởi tạo kiểm tra API QR trả đúng bàn trước khi chạy Maestro. Nếu Android
mất kết nối với emulator, job báo lỗi và lưu thông tin từ API trong giới hạn
thời gian của bước chẩn đoán.
[Maestro CLI](https://docs.maestro.dev/maestro-cli)

Build kiểm thử dùng API loopback qua `LUMINEX_MOBILE_QA=true`. Android dùng
`http://localhost:15080/api` qua `adb reverse`. Runner iPhone Simulator dùng
`http://127.0.0.1:15080/api` và đặt ngoại lệ ATS cho địa chỉ này trong bundle
Debug tạm. Build staging dùng origin HTTPS và signing theo nền tảng.

Build debug từ commit dự kiến đưa lên staging. Dùng URL API HTTPS và origin QR
của staging khi đồng bộ Capacitor.

```bash
npm run mobile:sync --workspace frontend
(cd frontend/android && ./gradlew :app:assembleDebug)
xcodebuild -project frontend/ios/App/App.xcodeproj -scheme App \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
```

Ghi commit, mã bản dựng, thiết bị, hệ điều hành và kết quả từng luồng trong biên
bản nghiệm thu. Chạy trên ít nhất một Android và một iPhone thực tế trước pilot.

| Luồng | Thao tác | Kết quả cần xác nhận |
| --- | --- | --- |
| QR trước cửa | Quét từ camera, chọn VI/EN, vào và rời hàng chờ | Đúng chi nhánh, có mã chờ và có cách liên hệ nhân viên |
| QR tại bàn | Quét link hiện tại, xem phục vụ, đổi QR từ console rồi quét cả hai link | Link mới đúng bàn. Link cũ hiện thông báo chung và hướng dẫn hỏi nhân viên |
| Deep link nhân viên | Mở khi đã đăng xuất, đăng nhập bằng Server và thử màn chỉ dành cho Manager | Đăng nhập về đúng màn được cấp quyền. Màn ngoài quyền báo rõ giới hạn |
| Mất mạng và khôi phục | Ngắt mạng khi đang mở bảng phục vụ. Thử lại sau khi có mạng | Màn báo dữ liệu cũ. Retry một thao tác nghiệp vụ giữ một kết quả |
| Đăng xuất và thu hồi | Đăng xuất khi offline rồi khôi phục mạng. Dùng quản trị thu hồi quyền của tài khoản khác | Ứng dụng khóa màn làm việc. Phiên đã thu hồi không truy cập được dữ liệu của chi nhánh |
| Push Server/Manager | Đăng ký thiết bị thử, kích hoạt một ticket và thử lại sau đăng xuất | Push đến đúng thiết bị khi tích hợp được bật. Inbox trong app vẫn hiển thị. Thiết bị đã đăng xuất ngừng nhận |

Build debug xác nhận dự án native đóng gói được. Bản ký nội bộ, camera, App
Links hoặc Universal Links và push cần bằng chứng thiết bị tương ứng.
Maestro CLI hỗ trợ Android vật lý. iPhone thật cần nghiệm thu riêng, gồm cả
tắt mạng và quét QR bằng camera. [Maestro cho Android](https://docs.maestro.dev/get-started/supported-platform/android) · [Maestro cho iOS](https://docs.maestro.dev/get-started/supported-platform/ios)

## Nghiệm thu trước khi mở pilot

- [ ] Guest mobile 320px: queue join/leave, table QR, trạng thái cũ, retry và hỏi nhân viên.
- [ ] Staff tablet/desktop: seat → send → station → serving → cash → receipt → close.
- [ ] BOH: nhập kho, chuyển, kiểm kê, hao hụt, exception và chứng từ.
- [ ] Manager: lọc báo cáo, mở bill gốc, export, recipe thiếu mapping và POS review.
- [ ] [Thiết bị iOS và Android](#nghiệm-thu-thiết-bị) đã qua QR, deep link, đăng xuất, mất mạng, retry và push theo phạm vi triển khai.
- [ ] Staging: smoke sau migration, phục hồi backup, thử timeout và lỗi DB, ghi nhận kết quả.
- [ ] Xác nhận tài khoản test gateway/thiết bị và chính sách thu ngân cho từng branch.

## Nghiệm thu thu tiền mặt theo chi nhánh

**Diễn tập cô lập.** Build hai image từ repository và chạy
`bash scripts/smoke-compose.sh`. Bộ kiểm thử dùng dữ liệu mẫu, tự mở ca,
gửi món, phục vụ, duyệt giảm giá, thu tiền mặt, mở biên nhận và chốt ca theo
ngày của chi nhánh. Tài khoản bếp báo hao hụt và tài khoản quản lý nhận xử lý
trên đúng chi nhánh. Bộ kiểm thử so sánh dữ liệu tài chính, tồn kho, audit và
xác nhận cảnh báo trên bản phục hồi với database gốc, rồi quan sát `/ready`
khi dừng và khởi động lại PostgreSQL.

**Trước khi chạy trên staging**, điền và xác nhận các thông số với người
phụ trách vận hành và tài chính của từng chi nhánh. Giữ các bước trong
môi trường staging với tài khoản đúng vai trò và chứng từ thử nghiệm.

| Cần chốt | Ghi nhận |
| --- | --- |
| Chi nhánh, timezone, giờ ca | Branch ID, timezone IANA, giờ mở/đóng và tài khoản được mở ca |
| Thuế, phí phục vụ, giảm giá | Giá trị đã duyệt, phạm vi món áp dụng, hạn mức của thu ngân, người duyệt và ngày hiệu lực |
| Quyền thu và chốt ca | Thu ngân thử chốt khi khớp. Quản lý duyệt chênh lệch và ghi lý do |
| Sự cố và phục hồi | Người trực nhận cảnh báo, mục tiêu phục hồi, mã snapshot đã diễn tập, kết quả restore |
| Ký nghiệm thu | Commit hoặc image digest, Branch ID, ID ca, ID bill/biên nhận và người xác nhận |

1. Tạo ca rồi mở ca từ trang Nhân sự và ca làm bằng tài khoản có quyền.
2. Gửi và phục vụ một lượt món. Kiểm tra bill, chính sách đã lưu trong bill,
   quyền duyệt giảm giá và biên nhận.
3. Ghi nhận tiền mặt, gửi lại cùng idempotency key. Đối chiếu số giao dịch
   và số tiền nhận, thử chốt khi còn bill chưa thu, rồi thử chốt với chênh lệch.
4. Diễn tập phục hồi vào database staging riêng từ snapshot. So khớp bill,
   payment, receipt và kỳ đã chốt. Dừng ghi trước khi chuyển kết nối hoặc
   rollback image. Khi triển khai migration chuẩn hóa tồn, kiểm tra các dòng
   `reconciliation_required` và các kho chưa xác định chủ sở hữu.
5. Ghi thời điểm hoàn tất, chứng từ dùng để đối chiếu và người nhận cảnh báo.
   Lưu cấu hình được phê duyệt trong hệ thống quản lý cấu hình của môi trường.

Kịch bản mặc định của smoke test chỉ dùng chính sách mẫu để kiểm tra công
thức. Cấu hình thuế theo nhóm mặt hàng để nghiệm thu nhà hàng thực tế phải
được xác nhận trong phạm vi bill hỗ trợ.

**Rollback sau migration 016.** Backend trước bản chuẩn hóa tồn có thể ghi lại
số liệu theo đơn vị cũ. Khi cần quay về image đó, dừng ghi và dùng snapshot
trước migration hoặc triển khai bản sửa tiến tương thích. Ghi lại giao dịch
phát sinh sau snapshot để đối chiếu với phiếu và sổ thu tiền trước khi chuyển
traffic. Giữ snapshot gốc và bản mới đến khi có ký nghiệm thu.
