# Hướng dẫn khách và nhân viên vận hành

Tài liệu này mô tả các luồng hiện có trong Luminex. Thao tác của nhân viên
phụ thuộc vào vai trò và quyền tại chi nhánh đang chọn. Hãy dùng tài khoản của
môi trường đã được cấp; tài khoản demo chỉ dành cho fixture local trong
[README gốc](../README.md#chạy-dự-án).

## Khách

### Xem tình trạng và tham gia hàng chờ

1. Quét QR trước cửa nhà hàng hoặc mở liên kết dành cho khách.
2. Chọn tiếng Việt hoặc tiếng Anh, số khách và khoảng thời gian bạn có thể chờ.
3. Xem trạng thái chi nhánh, khả năng nhận khách, khoảng thời gian chờ ước tính và thời điểm cập nhật.
4. Chỉ tham gia nếu khoảng chờ phù hợp. Lưu mã hàng chờ để xem trạng thái hoặc rời hàng.
5. Chỉ nhập số điện thoại/email khi bạn chọn nhận thông báo. Không có thông tin liên hệ vẫn có thể dùng mã hàng chờ hoặc hỏi nhân viên.

Thời gian chờ là ước tính, không phải cam kết giờ được xếp bàn. Nếu chi nhánh
tạm dừng, đã đầy, đóng cửa hoặc dữ liệu cũ, hãy làm theo hướng dẫn khôi phục
trên màn hình hoặc hỏi lễ tân.

### Dùng QR tại bàn

1. Quét QR gắn tại bàn và xác nhận đúng số bàn trên màn hình.
2. Xem thực đơn và trạng thái phục vụ của bàn hiện tại.
3. Gửi yêu cầu gọi thêm món hoặc cần hỗ trợ. Yêu cầu ở trạng thái chờ cho đến khi nhân viên xác nhận, từ chối hoặc hoàn tất.
4. Nếu QR hết hạn, đã bị thu hồi, hiện sai bàn hoặc không tải được, đừng gửi yêu cầu; nhờ nhân viên kiểm tra bàn và cấp QR mới nếu cần.

Yêu cầu từ khách không tự đóng bill, thu tiền hoặc thay đổi tồn kho. Nhân viên
xác nhận lượt gọi món sau khi kiểm tra phiên phục vụ và thực đơn.

## Lễ tân và FOH Lead

1. Đăng nhập và chọn chi nhánh được cấp quyền.
2. Kiểm tra hàng chờ và đặt bàn của chi nhánh trước khi xếp khách.
3. Dùng lệnh phù hợp để gọi, xếp bàn, xác nhận, ghi nhận khách đến, hủy hoặc đánh dấu không đến. Nhập lý do khi lệnh yêu cầu.
4. Kiểm tra sơ đồ bàn trước khi mở phiên phục vụ. Chỉ xếp khách vào bàn đã sẵn sàng và còn trống.
5. Theo dõi yêu cầu QR đã gửi; xác nhận, từ chối hoặc hoàn tất để khách thấy trạng thái mới.
6. Chỉ tạm dừng hoặc đóng nhận khách khi được cấp quyền; ghi rõ lý do vận hành.

Lệnh hàng chờ, đặt bàn, bàn và yêu cầu QR nằm trong phạm vi chi nhánh đã chọn.
Nếu không thấy thao tác, kiểm tra quyền chi nhánh và hỏi quản lý thay vì đăng
nhập tài khoản khác để thử lại.

## Nhân viên phục vụ

1. Chọn chi nhánh và bàn/phiên đang hoạt động trong phạm vi được giao.
2. Tạo lượt gọi món gồm món, lựa chọn thêm và ghi chú; sau đó gửi tới trạm được định tuyến.
3. Theo dõi phiếu sẵn sàng trong hàng phục vụ và ghi nhận nhận món/đã phục vụ bằng thao tác có sẵn.
4. Xác nhận yêu cầu QR tại bàn trước khi chuyển thành lượt gọi món.
5. Khi khách cần thanh toán, gửi yêu cầu thu ngân. Việc sửa bill, giảm giá hoặc điều chỉnh thanh toán cần cashier/manager có quyền.

## Bếp và Bar

1. Mở trạm được phân công và chọn chi nhánh đang làm việc.
2. Chỉ nhận và chuẩn bị phiếu của trạm mình.
3. Đánh dấu sẵn sàng khi món hoàn tất. Nếu có sự cố, dùng lệnh báo trễ, thiếu hàng hoặc từ chối kèm lý do.
4. Bàn giao phiếu cho người nhận đủ điều kiện khi đổi người phụ trách.

Mỗi lần đổi trạng thái phiếu đều được ghi nhận cùng actor và thời điểm. Nếu
phiếu vào sai trạm, nhờ quản lý sửa phân công; không tự đổi tuyến bằng cách sửa
phiếu.

## Thu ngân

1. Mở khu vực thu ngân của chi nhánh và chọn bill chưa thanh toán của phiên đang phục vụ.
2. Kiểm tra món, tổng tiền và chính sách thuế/phí phục vụ đã cấu hình cho chi nhánh.
3. Chỉ áp dụng mức giảm giá được cấp quyền. Nếu vượt hạn mức, dùng luồng xin duyệt.
4. Chia bill khi khách yêu cầu, sau đó ghi nhận phương thức và số tiền thanh toán.
5. Gửi biên nhận và đối soát ngày/ca với số liệu thực nhận.

Xác nhận thẻ, chuyển khoản và ví điện tử cần gateway đã được cấu hình. Giao dịch
đang chờ hoặc thất bại không có nghĩa bill đã thanh toán. Khi giao dịch gốc chưa
được giải quyết, đừng gửi lại với mã tham chiếu mới; kiểm tra trạng thái và dùng
luồng đối soát gateway.

## Mua hàng, kho và quản lý chi nhánh

- **Mua hàng:** quản lý nhà cung cấp và đơn mua; gửi hoặc hủy PO theo quyền được cấp.
- **Kho:** xác nhận nhận hàng trước khi tồn tăng. Xem yêu cầu chuyển kho, duyệt hoặc từ chối kèm lý do, rồi ghi nhận gửi và xác nhận nhận như các bước riêng.
- **Quản lý chi nhánh:** ghi kiểm kê và hao hụt cùng đơn vị, số lượng và lý do; xem chênh lệch và gửi chứng từ qua bước duyệt nếu được cấu hình.
- **Owner/Operations:** xem báo cáo trong phạm vi được cấp và mở chứng từ nguồn. Dùng lệnh correction cho sự kiện tồn đã ghi; không sửa trực tiếp ledger.

## Admin và quản lý ca

Dùng khu vực setup/operations để cấu hình chi nhánh, bàn, membership, ca, phân
công trạm và bàn giao task. Chỉ cấp các vai trò cần thiết tại chi nhánh đã chọn.
Việc xoay/thu hồi QR bàn và thay đổi quyền đều có audit. Xem [ma trận vai trò](06-foh-boh-pain-points.md#6-ma-trận-vai-trò-và-tính-năng)
trước khi đổi quyền.

## Khi màn hình cũ hoặc thao tác thất bại

- Kiểm tra kết nối rồi làm mới dữ liệu hoặc dùng nút thử lại trên màn hình.
- Timeout không khẳng định lệnh đã thất bại. Với lệnh có idempotency, dùng lại key ban đầu và kiểm tra chứng từ kết quả trước khi tạo lệnh mới.
- `403` nghĩa là tài khoản hiện tại không có quyền; `404` có thể là tài nguyên nằm ngoài phạm vi chi nhánh; `409` báo state đã đổi hoặc lệnh đã được áp dụng.
- Lỗi QR của khách cần giữ thông tin chung. Nhờ nhân viên xác minh bàn; không chia sẻ token hoặc thử link của bàn khác.
- Với chênh lệch bill, receipt hoặc tồn chưa giải quyết, lưu ID chứng từ nguồn và liên hệ quản lý chi nhánh; dùng quy trình correction/reconciliation tương ứng.

## Tài liệu liên quan

- [Phạm vi sản phẩm và trạng thái phát hành](07-scope-and-roadmap.md)
- [State machine và tiêu chí nghiệm thu](05-feature-specifications.md)
- [Danh mục API](architecture/api-reference.md)
- [Cài đặt môi trường phát triển và demo](setup/local-development.md)
- [Nghiệm thu pilot và thiết bị](architecture/release-operations.md)
