# API Conventions

## Base

`/api/v1`

## Response shape

```json
{
  "data": {},
  "meta": {"requestId": "req_123"},
  "error": null
}
```

Error:

```json
{
  "data": null,
  "meta": {"requestId": "req_123"},
  "error": {"code": "VALIDATION_ERROR", "message": "...", "fields": {}}
}
```

## HTTP semantics

- `GET` read, `POST` command/create, `PATCH` editable draft, `PUT` replace versioned resource.
- State transitions use named commands (`/send`, `/approve`, `/confirm`) for auditability.
- `401` unauthenticated, `403` unauthorized, `404` not found/in-scope, `409` state/idempotency conflict, `422` validation.

## Idempotency

Client gửi `Idempotency-Key` cho goods receipt confirm, shipment confirm và future POS import. Server lưu result theo actor/endpoint/key trong retention window.

## Pagination/filter

`?page=1&page_size=25&sort=-created_at&status=...`; backend phải enforce maximum page size.

## Dates and numbers

- ISO-8601 UTC trong API.
- Decimal quantities và money không serialize bằng binary float nếu có thể gây sai số.
- Unit luôn gửi cùng quantity.
- Guest QR endpoints must return only session-scoped data; signed token failures use a generic not-found/expired response without leaking table/session details.
- Guest status responses include `as_of`, status text key and recovery action metadata; never rely on color alone.

## Operational and integration conventions

- Commands that change operating state, queue policy, token, approval or correction use named endpoints and require `Idempotency-Key` where retry could create an event.
- Public guest endpoints are rate-limited per token/session/IP policy; the response must not reveal whether another table/session exists.
- Notification delivery is asynchronous; source command returns business result independently from delivery result. Delivery status is read through a separate resource.
- Import/POS event failures return a stable error code and create a quarantine record with replay metadata; replay uses the original external event ID.
- Export endpoints enforce the same branch/role scope as dashboard queries and include `as_of`, timezone and source identifiers.

## Station exception delivery · F-13 / F-20

External delivery is optional. Configure `STATION_NOTIFICATION_URL` (HTTPS) and
`STATION_NOTIFICATION_TOKEN` (at least 24 characters) to enable the PostgreSQL
outbox worker. The gateway receives `eventId`, `branchId`, `eventType` and
`audienceRoles` in a bearer-authenticated POST. Route to active Server/Manager
recipients for the given branch. Deduplicate deliveries by `Idempotency-Key`
and return `{"eventId":"<same id>","deliveryStatus":"DELIVERED"}` only after
confirmation from the configured delivery channel. Repeated requests may
retrieve the latest receipt for the same event. HTTP acceptance alone leaves
the event pending. The payload contains no guest details, staff notes or
payment data.

Operators can inspect `notification_events.status`, `attempts`,
`next_attempt_at`, `delivered_at` and `delivery_error`. After eight attempts,
unconfirmed events move to `FAILED`. The inbox and station ticket remain
available throughout. Device confirmation requires a configured gateway that
verifies receipt for the target recipients.

## Thanh toán ngoài qua gateway · F-23

Backend cần `PAYMENT_GATEWAY_SECRET` riêng (ít nhất 32 ký tự). Thu ngân
đăng ký giao dịch thẻ/chuyển khoản/ví với mã duy nhất từ thiết bị hoặc gateway.
Gateway gọi `POST /api/v1/payments/webhooks/gateway` với JSON gồm `eventId`,
`resource` (`payment` hoặc `refund`), `reference`, `amount` (VND nguyên),
`state` và `timestamp` (Unix giây). Header `X-Payment-Signature` là HMAC-SHA256
dạng hex chữ thường của UTF-8 `JSON.stringify([eventId, resource, reference,
amount, state, timestamp])`. Cửa sổ chấp nhận là năm phút. Khi retry, giữ id và
nội dung giao dịch, làm mới timestamp và chữ ký. Gateway dùng `SUCCEEDED`,
`FAILED` hoặc `CANCELLED` cho payment, và `SUCCEEDED` hoặc `FAILED` cho refund.
Mã hoàn do Luminex cấp khi thu ngân tạo yêu cầu; dùng mã này khi đối chiếu giao
dịch hoàn trên thiết bị. Lỗi mạng hoặc thiếu xác nhận giữ trạng thái chờ. Không
gửi số thẻ, thông tin chủ thẻ hoặc dữ liệu cá nhân trong webhook.

Đây là hợp đồng dành cho gateway do đơn vị vận hành kết nối. Máy thanh toán,
quy trình settlement và việc lưu biên nhận pháp lý phụ thuộc cấu hình triển khai.

## Đổi lịch và QR tại bàn

Host hoặc nhân viên có quyền đặt bàn gọi
`POST /api/v1/reservations/:reservationId/reschedule` với `reservedFor` theo ISO 8601,
`reason` và `durationMinutes` nếu cần đổi thời lượng. Giữ nguyên mã, số khách và
trạng thái của lịch. Lịch đang giữ chỗ phải còn hạn giữ. Chi nhánh kiểm tra giờ
phục vụ, sức chứa và các lịch trùng trước khi ghi lịch mới cùng audit. Danh sách
`GET /api/v1/reservations?branchId=…&date=YYYY-MM-DD` dùng ngày địa phương của chi nhánh.

`POST /api/v1/tables/:tableId/qr-token` cấp link cho phiên đang phục vụ. Owner
hoặc Admin tại chi nhánh gọi `POST /api/v1/tables/:tableId/token/rotate` hoặc
`POST /api/v1/tables/:tableId/token/revoke` với `reason`. Hai lệnh vô hiệu hóa
các link của phiên bản cũ và ghi audit. Lệnh rotate trả link mới cho phiên hiện tại.
Mã hết hạn, sai phiên hoặc đã thu hồi trả lỗi chung khi khách mở menu, xem trạng
thái hoặc gửi yêu cầu. Đổi lịch, đổi QR và thu hồi QR yêu cầu `Idempotency-Key`.

`POST /api/v1/service-sessions/:sessionId/merge` nhận `targetSessionId`, `reason`
và `Idempotency-Key`. Hai phiên phải đang phục vụ tại cùng chi nhánh, bàn đích đủ
chỗ, yêu cầu và món ở bàn nguồn đã xử lý xong, các hóa đơn đang thanh toán đã
được giải quyết. Phiên nguồn đóng và giữ liên kết đến phiên đích, order, bill
và dữ liệu đặt bàn ban đầu. Bàn nguồn chuyển sang hàng chờ vệ sinh.

## Quyền vận hành theo chi nhánh

`GET /api/v1/branches/:branchId/memberships` liệt kê thành viên và vai trò hiện
tại cho Owner hoặc Admin tại chi nhánh. `POST …/memberships/grant` cấp quyền cho
tài khoản hiện hữu của cùng nhà hàng theo `email`, `roles` và `reason`.
`POST …/memberships/:userId/revoke` thu hồi quyền chi nhánh bằng `reason`. Hai
lệnh yêu cầu `Idempotency-Key` và ghi actor, lý do, vai trò trước và sau. Việc
thu hồi có hiệu lực ở request tiếp theo và gỡ thiết bị nhận thông báo của tài
khoản ở chi nhánh đó. Chỉ Owner được quản lý quyền Admin. Quyền Owner dùng quy
trình quản trị riêng.

`POST /api/v1/branches/:branchId/accounts` tạo tài khoản đăng nhập với
`displayName`, `email`, `password` và `roles`. Mật khẩu từ 12 ký tự, lưu dạng
băm và không xuất hiện trong phản hồi hay audit. `POST …/accounts/:userId/deactivate`
yêu cầu lý do. Người thực hiện cần có quyền quản trị ở mọi chi nhánh đang cấp
quyền cho tài khoản. Lệnh chặn lần đăng nhập mới và các request tiếp theo của
phiên hiện hữu, gỡ thiết bị thông báo và ghi audit ở từng chi nhánh liên quan.
Hai lệnh yêu cầu `Idempotency-Key`. Dùng thu hồi membership nếu chỉ cần ngừng
quyền ở một chi nhánh.

`POST /api/v1/branches/:branchId/memberships/:userId/set-roles` thay toàn bộ vai trò
của một thành viên đã được cấp chi nhánh bằng `{ "roles": ["CASHIER"] }`. Owner
hoặc Admin của chi nhánh được gọi lệnh, thay đổi có audit. Mảng rỗng thu hồi
vai trò của người dùng tại chi nhánh ngay cả khi JWT vẫn còn hiệu lực. Quyền
Owner toàn nhà hàng được quản lý riêng. Membership cũ giữ quyền đã cấp từ
`user_roles` đến khi cấu hình vai trò riêng cho chi nhánh đó.

`GET /api/v1/auth/me` trả thêm `branchAccess` gồm vai trò và quyền thao tác theo
từng chi nhánh. Backend kiểm tra quyền dựa vào chi nhánh của tài nguyên trước
khi xử lý lệnh hoặc trả kết quả retry. Mua hàng tạo và gửi PO. Kho xác nhận
receipt, duyệt và xuất transfer. Quản lý chi nhánh gửi và nhận transfer, ghi
kiểm kê và hao hụt. Kho cũ có nhiều nhà hàng cùng sử dụng cần được đối soát và
gán lại chủ sở hữu trước khi xuất hoặc nhập hàng.

## Đơn vị tồn kho và nhận hàng

`GET /api/v1/stock-adjustments?branchId=…` trả phiếu trong phạm vi kho của người
dùng. `POST /api/v1/stock-adjustments` tạo bản nháp với `branchId`,
`sourceEventId`, `kind`, `reason` và mã chứng từ hoặc ghi chú `evidence` nếu có.
`ADJUSTMENT` cần thêm `direction` (`INCREASE` hoặc `DECREASE`), `quantity` và
`unit`. `REVERSAL` đảo toàn bộ số lượng của bút toán nguồn.

Các lệnh `/submit`, `/approve`, `/reject` và `/post` đặt sau ID phiếu.
Người tạo cần người khác duyệt mọi phiếu. Điều chỉnh kho trung tâm cần Owner
hoặc Admin duyệt. Từ chối cần lý do. Chỉ `/post` cập nhật tồn kho và thêm bút
toán liên kết nguồn. Bút toán đã đảo, tồn âm và số dư cần đối soát trả xung
đột. Phiếu nhập và chuyển hàng gốc vẫn dùng ID và lịch sử ban đầu. Lệnh ghi
yêu cầu `Idempotency-Key`.

Kiểm kê và hao hụt có lệnh `/approve` và `/reject` sau ID chứng từ đã gửi.
Từ chối cần lý do. Dashboard tách phiếu chờ duyệt khỏi giá trị hao hụt đã duyệt.
`GET /api/v1/branches/:branchId/inventory-periods/:businessDate` xem trạng thái
ngày theo múi giờ chi nhánh. Owner, Admin và Manager được gọi `/lock` khi
đã xử lý các chứng từ nháp hoặc chờ duyệt. `/reopen` dành cho Owner và Admin.
Hai lệnh cần lý do và `Idempotency-Key`. Khóa áp dụng cho kiểm kê, hao hụt và
ghi điều chỉnh trong ngày. Điều chỉnh của một ngày đã khóa được ghi trong
kỳ đang mở bằng bút toán mới liên kết nguồn.

PO giữ số lượng theo đơn vị đặt với nhà cung cấp. Kho có thể xác nhận bằng
đơn vị mua, đơn vị tồn hoặc một đơn vị cùng chiều đo trong danh mục. API quy
đổi phần đạt, hỏng và từ chối trước khi so với số lượng còn lại trên PO. Chỉ
phần đạt tạo biến động tồn. Phiếu đã xuất chờ chi nhánh xác nhận nhận hàng.
Mỗi lần xuất hoặc nhận ghi số dư và biến động bằng đơn vị tồn trong cùng
transaction. Kiểm kê và hao hụt lưu số lượng theo đơn vị tồn. Giá chuẩn của
nguyên liệu là giá trên đơn vị mua và được chụp lại khi ghi hao hụt.

Migration giữ nguyên chứng từ và ledger đã ghi. Số dư cũ đủ căn cứ được quy
đổi. Nếu đơn vị số dư không khớp với lịch sử biến động, số dư được đánh dấu
`reconciliationRequired` và lệnh nhập, xuất hoặc nhận tại dòng đó trả 409.
Đối soát bằng kiểm kê và chứng từ trước khi khôi phục quyền ghi.

## Mở ca và chốt thu tiền mặt

`POST /api/v1/shifts/:shiftId/open` mở ca đã lên lịch trong khoảng giờ hiện
hành. Lệnh yêu cầu quyền `shift:write` tại chi nhánh, tạo audit khi chuyển ca
sang `OPEN` và trả trạng thái hiện tại khi gọi lại. Khi chỉ có một ca đang
mở trong khung giờ hiện tại, bill và thanh toán mới gắn ID ca đó. Chốt thu
ngân sử dụng ngày nghiệp vụ theo timezone của chi nhánh. Thu ngân chốt khi
khớp tiền thực đếm. Chênh lệch cần quản lý và lý do xử lý.
