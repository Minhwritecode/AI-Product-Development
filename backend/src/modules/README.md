# Bản đồ module backend

Tài liệu này mô tả các module hiện có trong `backend/src`. Tên module phản ánh
ranh giới mã nguồn hiện tại; không có nghĩa mọi capability production hoặc
tích hợp ngoài đã qua nghiệm thu pilot.

| Module | Trách nhiệm hiện tại | Mã nguồn chính |
|---|---|---|
| `platform` | Xác thực, phiên đăng nhập, cấu hình nhà hàng/chi nhánh, membership, kiểm tra quyền, audit, HTTP errors và hardening request | `platform/routes.ts`, `platform/*repository.ts`, `platform/errors.ts`, `platform/http*.ts` |
| `operations` | Nhân sự, ca, phân công, task, master data, menu/recipe, mua hàng, receipt, yêu cầu kho, điều chỉnh, kiểm kê, hao hụt và tổng quan BOH | `operations/routes.ts`, `operations/*repository.ts`, `operations/types.ts` |
| `foh` | Đặt bàn, hàng chờ khách, lệnh của host, trạng thái nhận khách và cấu hình quick menu | `foh/routes.ts`, `foh/quick-menu-routes.ts`, `foh/*repository.ts` |
| `floor` | Sơ đồ bàn, giữ bàn, xếp khách/phiên phục vụ, chuyển/gộp bàn và task vệ sinh | `floor/routes.ts`, `floor/*repository.ts` |
| `order` | Availability menu theo chi nhánh, QR bàn, menu/trạng thái/yêu cầu của khách, xử lý yêu cầu và lượt gọi món | `order/routes.ts`, `order/*repository.ts` |
| `station` | Phiếu Bếp/Bar, người nhận tại trạm, lệnh phiếu và hàng chờ phục vụ | `station/routes.ts`, `station/service.ts`, `station/*repository.ts` |
| `billing` | Bill, giảm giá, chia bill, thanh toán/hoàn tiền, biên nhận, gateway callback và đối soát cuối ngày | `billing/routes.ts`, `billing/domain.ts`, `billing/postgres-repository.ts` |
| `insights` | Báo cáo/export vận hành, rà soát POS, sự cố ca và AI hỗ trợ chỉ đọc | `insights/routes.ts`, `insights/reporting.ts`, `insights/pos-review.ts`, `insights/assistant.ts` |
| `stock-day` | Xem tồn theo ngày, ghi tồn đầu ngày/cuối ngày và báo sự cố | `stock-day/routes.ts`, `stock-day/repository.ts` |
| `notifications` | Đăng ký thiết bị nhân viên và gửi thông báo trạm bất đồng bộ | `notifications/device-routes.ts`, `notifications/station-delivery.ts` |

`app.ts` ghép các route module. Các route billing, insights, stock-day,
inventory-variance, quick-menu và device dùng PostgreSQL được đăng ký khi server
có database pool; entry point production tạo pool từ `DATABASE_URL`. `buildApp()`
cũng có thể dùng memory repository cho các bài kiểm tra tập trung.

Route kiểm tra dữ liệu và quyền trước khi gọi repository hoặc hàm domain. Hiện
chưa có service file riêng cho từng module; hãy dựa theo ranh giới đang có,
không giả định một lớp service chưa được triển khai. Xem [API reference](../../../docs/architecture/api-reference.md),
[quy ước API](../../../docs/architecture/api-conventions.md) và
[đặc tả tính năng](../../../docs/05-feature-specifications.md).
