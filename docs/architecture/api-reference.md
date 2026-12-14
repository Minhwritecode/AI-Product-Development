# Tài liệu tham chiếu API

Danh mục này mô tả các route HTTP đang được backend đăng ký. Nội dung áp dụng
cho mã nguồn hiện tại; requirement trong PRD/spec không tự khẳng định endpoint
đã được triển khai. Schema request và hành vi command trong route/domain là
nguồn sự thật cuối cùng. Đây là danh mục route, không phải OpenAPI được sinh tự động.

## Hợp đồng chung

- Base path: `/api/v1`. Health route `/health` và `/ready` nằm ngoài base path.
- Response thành công: `{ data, meta: { requestId }, error: null }`. Error dùng cùng envelope, `data: null` và error object có mã ổn định.
- Route nhân viên yêu cầu `Authorization: Bearer <token>` trừ khi ghi là public. Xác thực không thay thế kiểm tra role, branch hoặc station.
- Route QR trước cửa là public. QR tại bàn còn cần `X-Table-Token` có chữ ký; tra cứu/rời hàng chờ dùng guest access token của entry đó.
- Gửi `Idempotency-Key` cho command có thể bị retry. Schema và domain của từng route quy định key có bắt buộc hay không.
- Timestamp dùng ISO-8601. Xem [quy ước API](api-conventions.md) để biết status code, chữ ký payment webhook, token và các contract vận hành chi tiết.

## Hệ thống và nền tảng

| Method | Path | Ý nghĩa |
|---|---|---|
| `GET` | `/health` | Kiểm tra process còn hoạt động. |
| `GET` | `/ready` | Kiểm tra readiness, gồm trạng thái PostgreSQL. |
| `GET` | `/api/v1` | Metadata của API. |
| `POST` | `/api/v1/auth/login` | Đăng nhập nhân viên và nhận bearer token. |
| `POST` | `/api/v1/auth/logout` | Thu hồi phiên hiện tại. |
| `GET` | `/api/v1/auth/me` | Đọc người dùng và phiên hiện tại. |
| `GET` | `/api/v1/workspace/context` | Tải workspace và danh sách chi nhánh được cấp quyền. |
| `GET` | `/api/v1/setup/overview` | Đọc tổng quan cấu hình. |
| `GET` | `/api/v1/branches/:branchId/setup` | Đọc cấu hình một chi nhánh. |
| `POST` | `/api/v1/restaurants` | Tạo nhà hàng. |
| `POST` | `/api/v1/restaurants/:restaurantId/branches` | Thêm chi nhánh. |
| `PATCH` | `/api/v1/branches/:branchId` | Cập nhật cấu hình chi nhánh. |
| `POST` | `/api/v1/branches/:branchId/areas` | Thêm khu vực bàn. |
| `POST` | `/api/v1/areas/:areaId/tables` | Thêm bàn. |
| `GET` | `/api/v1/branches/:branchId/memberships` | Liệt kê membership của chi nhánh. |
| `POST` | `/api/v1/branches/:branchId/memberships/grant` | Cấp membership. |
| `POST` | `/api/v1/branches/:branchId/memberships/:userId/revoke` | Thu hồi membership tại chi nhánh. |
| `POST` | `/api/v1/branches/:branchId/memberships/:userId/set-roles` | Thay bộ role của thành viên tại chi nhánh. |
| `POST` | `/api/v1/branches/:branchId/accounts` | Tạo tài khoản nhân viên. |
| `POST` | `/api/v1/branches/:branchId/accounts/:userId/deactivate` | Vô hiệu hóa tài khoản đăng nhập. |
| `GET` | `/api/v1/audit/logs` | Truy vấn audit trong phạm vi người gọi. |

## FOH, sơ đồ bàn và order

| Method | Path | Ý nghĩa |
|---|---|---|
| `GET` | `/api/v1/guest/front-door/status?branchId=…` | Đọc trạng thái nhận khách và hàng chờ. |
| `GET` | `/api/v1/guest/front-door/quick-menu?branchId=…` | Đọc quick menu công khai. |
| `POST` | `/api/v1/guest/queues` | Khách tham gia hàng chờ. |
| `GET` | `/api/v1/guest/queues/:queueId` | Đọc entry bằng guest access token. |
| `POST` | `/api/v1/guest/queues/:queueId/leave` | Rời hàng chờ bằng guest access token. |
| `GET` | `/api/v1/foh/queues?branchId=…` | Nhân viên xem hàng chờ. |
| `POST` | `/api/v1/foh/queues/:queueId/:command` | Lệnh host: `call`, `seat`, `cancel`, `expire`. |
| `PATCH` | `/api/v1/branches/:branchId/operating-state` | Đặt `OPEN`, `PAUSED`, `FULL` hoặc `CLOSED`, kèm lý do. |
| `GET`, `POST` | `/api/v1/reservations` | Liệt kê hoặc tạo đặt bàn. |
| `POST` | `/api/v1/reservations/:reservationId/reschedule` | Đổi lịch, kèm lý do. |
| `POST` | `/api/v1/reservations/:reservationId/:command` | Lệnh đặt bàn: `confirm`, `arrive`, `cancel`, `no-show`. |
| `GET` | `/api/v1/branches/:branchId/floor` | Đọc sơ đồ bàn của chi nhánh. |
| `POST` | `/api/v1/table-holds` | Giữ bàn trong lúc xếp khách. |
| `POST` | `/api/v1/service-sessions` | Xếp khách và mở phiên phục vụ. |
| `POST` | `/api/v1/service-sessions/:sessionId/vacate` | Kết thúc việc sử dụng bàn và chuyển sang bước tiếp theo. |
| `POST` | `/api/v1/service-sessions/:sessionId/transfer` | Chuyển phiên sang bàn khác. |
| `POST` | `/api/v1/service-sessions/:sessionId/merge` | Gộp phiên, kèm lý do. |
| `POST` | `/api/v1/cleaning-tasks/:taskId/claim` | Nhận xử lý task vệ sinh. |
| `POST` | `/api/v1/cleaning-tasks/:taskId/complete` | Hoàn tất task vệ sinh. |
| `GET` | `/api/v1/branches/:branchId/menu-availability` | Đọc tình trạng món tại chi nhánh. |
| `POST` | `/api/v1/branches/:branchId/menu-availability/:menuItemId/:command` | Lệnh availability: `suspend`, `resume`, `dismiss`. |
| `POST` | `/api/v1/tables/:tableId/qr-token` | Cấp token QR cho bàn. |
| `POST` | `/api/v1/tables/:tableId/token/:action` | Xoay hoặc thu hồi token (`rotate` hoặc `revoke`). |
| `GET` | `/api/v1/guest/table-status` | Đọc trạng thái phục vụ với `X-Table-Token`. |
| `GET` | `/api/v1/guest/table-menu` | Đọc thực đơn của phiên hiện tại tại bàn. |
| `POST` | `/api/v1/guest/table-requests` | Gửi yêu cầu gọi thêm món; nhân viên xác nhận trước khi xử lý tiếp. |
| `GET` | `/api/v1/foh/requests?branchId=…` | Nhân viên xem yêu cầu từ bàn. |
| `POST` | `/api/v1/foh/requests/:requestId/:command` | Xác nhận, từ chối hoặc hoàn tất yêu cầu. |
| `POST` | `/api/v1/service-sessions/:sessionId/orders` | Tạo lượt order của nhân viên. |
| `GET` | `/api/v1/orders/:orderId` | Đọc order. |
| `POST` | `/api/v1/orders/:orderId/send` | Gửi lượt order nháp tới station đã định tuyến. |
| `GET` | `/api/v1/branches/:branchId/quick-menu` | Đọc cấu hình quick menu. |
| `POST` | `/api/v1/branches/:branchId/quick-menu/:menuItemId/save` | Lưu một món quick menu cùng version và idempotency key. |

## Bếp, Bar và phục vụ món

| Method | Path | Ý nghĩa |
|---|---|---|
| `GET` | `/api/v1/stations/:station/tickets?branchId=…` | Đọc phiếu của `KITCHEN` hoặc `BAR`, có thể lọc theo status. |
| `GET` | `/api/v1/stations/:station/recipients?branchId=…` | Liệt kê người nhận đủ điều kiện tại station. |
| `GET` | `/api/v1/branches/:branchId/serving-queue` | Đọc các phiếu sẵn sàng để phục vụ. |
| `POST` | `/api/v1/tickets/:ticketId/:command` | Lệnh phiếu: `accept`, `start`, `ready`, `complete`, `pick-up`, `serve`, `delay`, `reject`, `shortage`, `handover`. |

## Nhân sự, master data và BOH

| Method | Path | Ý nghĩa |
|---|---|---|
| `GET` | `/api/v1/operations/workspace?branchId=…` | Đọc workspace nhân sự và ca. |
| `POST` | `/api/v1/staff` | Tạo hồ sơ nhân viên. |
| `POST` | `/api/v1/shifts` | Tạo ca. |
| `POST` | `/api/v1/shifts/:shiftId/open` | Mở ca. |
| `POST` | `/api/v1/shifts/:shiftId/assignments` | Phân công nhân viên vào ca. |
| `POST` | `/api/v1/staff/:staffId/station-assignments` | Phân công vai trò tại station. |
| `POST` | `/api/v1/operational-tasks` | Tạo task vận hành. |
| `POST` | `/api/v1/operational-tasks/:taskId/:command` | Lệnh task: `claim`, `route`, `resolve`, `escalate`, `handover`. |
| `GET` | `/api/v1/master-data/overview?branchId=…` | Đọc tổng quan master data. |
| `POST` | `/api/v1/ingredients`, `/api/v1/suppliers` | Tạo nguyên liệu hoặc nhà cung cấp. |
| `POST` | `/api/v1/menu/categories`, `/api/v1/menu/items` | Tạo nhóm hoặc món trong menu. |
| `POST` | `/api/v1/menu/items/:menuItemId/publish` | Công bố món. |
| `POST` | `/api/v1/menu/versions`, `/api/v1/menu/modifier-groups` | Tạo version giá hoặc nhóm modifier. |
| `POST` | `/api/v1/menu/items/:menuItemId/allergens` | Cập nhật allergen của món. |
| `POST` | `/api/v1/menu/items/:menuItemId/availability` | Đặt availability của món. |
| `POST` | `/api/v1/recipes` | Tạo recipe version. |
| `POST` | `/api/v1/recipes/:recipeId/publish` | Công bố recipe. |
| `GET` | `/api/v1/boh/workspace?branchId=…` | Đọc workspace BOH của chi nhánh. |
| `GET` | `/api/v1/dashboard/summary`, `/api/v1/dashboard/wastage-breakdown`, `/api/v1/dashboard/low-stock` | Đọc dashboard BOH trong phạm vi quyền. |
| `GET` | `/api/v1/reconciliation/inventory` | Đọc tổng quan đối soát tồn. |
| `POST` | `/api/v1/purchase-orders` | Tạo đơn mua hàng. |
| `POST` | `/api/v1/purchase-orders/:purchaseOrderId/:command` | Gửi hoặc hủy PO. |
| `POST` | `/api/v1/goods-receipts/confirm` | Xác nhận nhận hàng. |
| `POST` | `/api/v1/stock-requests` | Tạo yêu cầu chuyển kho. |
| `POST` | `/api/v1/stock-requests/:requestId/:command` | Duyệt, từ chối, gửi hàng hoặc xác nhận nhận. |
| `GET`, `POST` | `/api/v1/stock-adjustments` | Liệt kê hoặc tạo nháp correction. |
| `POST` | `/api/v1/stock-adjustments/:adjustmentId/:command` | Gửi, duyệt, từ chối hoặc ghi adjustment/reversal. |
| `GET` | `/api/v1/branches/:branchId/inventory-periods/:businessDate` | Đọc kỳ tồn kho theo ngày của chi nhánh. |
| `POST` | `/api/v1/branches/:branchId/inventory-periods/:businessDate/:action` | Khóa hoặc mở lại kỳ tồn kho. |
| `POST` | `/api/v1/daily-counts` | Tạo kiểm kê cuối ngày. |
| `POST` | `/api/v1/daily-counts/:countId/submit` | Gửi kiểm kê. |
| `POST` | `/api/v1/daily-counts/:id/:action` | Duyệt hoặc từ chối kiểm kê. |
| `POST` | `/api/v1/wastage` | Ghi nhận hao hụt. |
| `POST` | `/api/v1/wastage/:wastageId/submit` | Gửi chứng từ hao hụt. |
| `POST` | `/api/v1/wastage/:id/:action` | Duyệt hoặc từ chối hao hụt. |
| `GET` | `/api/v1/branches/:branchId/stock-day` | Đọc tổng quan tồn đầu ngày, cuối ngày và sự cố. |
| `GET` | `/api/v1/branches/:branchId/stock-day/incident-form` | Đọc lựa chọn cho form báo sự cố. |
| `POST` | `/api/v1/branches/:branchId/stock-day/:action` | Ghi tồn đầu ngày, cuối ngày hoặc báo sự cố. |
| `GET` | `/api/v1/branches/:branchId/inventory-variance` | Đọc chênh lệch tồn theo ngày. |
| `GET` | `/api/v1/branches/:branchId/inventory-variance/:ingredientId` | Đọc chi tiết chênh lệch của một nguyên liệu. |

## Billing, báo cáo và tích hợp

| Method | Path | Ý nghĩa |
|---|---|---|
| `GET` | `/api/v1/branches/:id/billing` | Đọc workspace thu ngân. |
| `GET` | `/api/v1/bills/:id`, `/api/v1/bills/:id/receipt` | Đọc bill hoặc biên nhận. |
| `GET` | `/api/v1/branches/:id/end-of-day/reconciliation?day=…` | Đọc đối soát thanh toán. |
| `POST` | `/api/v1/branches/:id/billing-policy` | Đặt chính sách thuế, phí phục vụ và hạn mức giảm giá. |
| `POST` | `/api/v1/service-sessions/:id/bills`, `/api/v1/service-sessions/:id/payment-request` | Tạo bill hoặc yêu cầu thanh toán cho phiên. |
| `POST` | `/api/v1/bills/:id/review`, `/api/v1/bills/:id/approve-discount`, `/api/v1/bills/:id/apply-discount` | Kiểm tra và áp dụng giảm giá theo quyền. |
| `POST` | `/api/v1/bills/:id/void`, `/api/v1/bills/:id/split` | Hủy bill kèm lý do hoặc chia bill. |
| `POST` | `/api/v1/bills/:id/payments` | Ghi nhận thanh toán. |
| `POST` | `/api/v1/payments/:id/cancel`, `/api/v1/payments/:id/refund` | Hủy hoặc hoàn thanh toán. |
| `POST` | `/api/v1/branches/:id/end-of-day/close` | Đóng ngày/ca và so sánh với số tiền thực nhận. |
| `POST` | `/api/v1/payments/webhooks/gateway` | Nhận sự kiện payment/refund có chữ ký khi đã cấu hình gateway. |
| `GET` | `/api/v1/branches/:branchId/operational-report` | Đọc báo cáo vận hành. |
| `GET` | `/api/v1/branches/:branchId/operational-report/export` | Export báo cáo JSON trong phạm vi quyền. |
| `GET`, `POST` | `/api/v1/branches/:branchId/integrations/pos/review` | Xem hoặc đưa POS event vào vùng rà soát; việc stage không tự ghi tồn. |
| `POST` | `/api/v1/branches/:branchId/integrations/pos/review/:id/replay` | Replay event đã rà soát với recipe version. |
| `GET` | `/api/v1/branches/:branchId/shift-incidents` | Đọc sự cố trong ca tại chi nhánh. |
| `POST` | `/api/v1/branches/:branchId/shift-incidents/:incidentId/acknowledge` | Xác nhận đã nhận xử lý sự cố. |
| `POST` | `/api/v1/ai/copilot/query` | Đọc tóm tắt theo quyền bằng local rules hiện tại. |
| `POST` | `/api/v1/ai/recipes/suggest` | Trả gợi ý recipe; không tự lưu recipe. |
| `GET`, `PUT`, `DELETE` | `/api/v1/branches/:branchId/notification-device` | Đọc, đăng ký hoặc xóa thiết bị push của phiên nhân viên hiện tại. |

Route billing chỉ được mount khi có billing repository. Báo cáo, POS review, AI,
stock-day, inventory-variance, quick-menu và device cần PostgreSQL pool do
production server cấp. Push còn phụ thuộc gateway thông báo đã bật; đăng ký
thiết bị chưa chứng minh push đã được giao.

## Mã nguồn tham chiếu

Schema route, kiểm tra quyền và đăng ký command nằm trong
[`backend/src`](../../backend/src). Quy ước request/response cùng contract
webhook, membership, QR và tồn kho chi tiết nằm trong
[quy ước API](api-conventions.md). Tiêu chí sản phẩm nằm trong
[user stories](../04-user-stories-acceptance.md) và
[đặc tả tính năng](../05-feature-specifications.md).
