# Cấu hình chi nhánh trước pilot

Áp dụng cho FR-OP-01, FR-OP-02 và luồng thu ngân F-22–F-23. Chọn mô hình theo
số điểm phục vụ, số quầy thu ngân và cách tổ chức kho. Số chỗ bên dưới giúp
chọn cấu hình thử nghiệm cho Luminex.

| Mô hình | Quy mô tham khảo | Phí phục vụ thử nghiệm | Hạn mức thu ngân thử nghiệm | Phân công và kho |
| --- | --- | ---: | ---: | --- |
| Gọn | Một địa điểm, đến 30 chỗ, một quầy | 0% | 0 ₫ | Thu ngân thu và chốt ca khớp. Quản lý duyệt giảm giá và chênh lệch. Dùng vị trí tồn của chi nhánh. |
| Phục vụ tại bàn | Một địa điểm, 31–100 chỗ, có bếp và bar | 5% | 5.000 ₫ mỗi bill | Tách Host, Server, Kitchen, Bar và Cashier. Quản lý duyệt giảm vượt hạn mức và chênh lệch. Kho nhận hàng, chi nhánh xác nhận chuyển kho. |
| Nhiều điểm hoặc nhiều quầy | Từ hai chi nhánh hoặc trên 100 chỗ | 0% | 0 ₫ | Gán quyền theo chi nhánh, chốt từng quầy/ca. Purchasing phát hành PO, Warehouse nhận và xuất, Branch Manager xác nhận hàng đến và kiểm kê. Owner đối soát đa chi nhánh. |

Các ngưỡng và mức tiền là giả định để diễn tập, cần duyệt theo nhà hàng.
Toast và Square mô tả cấu hình phí theo địa điểm, phạm vi giao dịch và quyền
thao tác. Phí thực tế cần công bố với khách và hiển thị riêng khi thanh toán.
Tham khảo vai trò nhà hàng quick service và full service khi bố trí ca. [Toast về phí](https://doc.toasttab.com/doc/platformguide/adminServiceChargeCreate.html) · [Toast về duyệt giảm giá](https://doc.toasttab.com/doc/platformguide/adminDiscountsRequireManager.html) · [Square về phí](https://squareup.com/help/us/en/article/7625-get-started-with-service-charges) · [National Restaurant Association về vai trò](https://restaurant.org/education-and-resources/learning-center/workforce-engagement/restaurant-industry-job-descriptions/)

## Thuế và hiệu lực

- Quy mô phục vụ không quyết định thuế. Xác nhận phương pháp tính thuế, nhóm
  món, đồ uống, giá đã gồm hay chưa gồm thuế, cách tính phí và ngày hiệu lực với
  người phụ trách thuế trước khi nhập cấu hình.
- Nghị quyết 204/2025/QH15 và Nghị định 174/2025/NĐ-CP quy định mức 8% cho hàng
  hóa, dịch vụ đủ điều kiện của cơ sở áp dụng phương pháp khấu trừ trong
  khoảng 01/07/2025 đến hết 31/12/2026. Hàng hóa, dịch vụ chịu thuế tiêu thụ
  đặc biệt thuộc nhóm loại trừ, trừ xăng. Cơ sở tính trực tiếp theo tỷ lệ
  doanh thu có cơ chế giảm riêng. Xác minh văn bản áp dụng vào ngày phát hành
  hóa đơn, nhất là khi pilot qua 31/12/2026. [Nghị quyết 204](https://chinhphu.vn/default.aspx?classid=1&docid=214209&orggroupid=1&pageid=27160) · [Nghị định 174](https://datafiles.chinhphu.vn/cpp/files/vbpq/2025/7/174nd.signed.pdf)
- Luminex hiện có một `taxBps` và một `serviceBps` trên mỗi bill, tính phí
  sau giảm giá và tính thuế trên phần còn lại cộng phí. Nếu thực đơn có các
  mức thuế khác nhau, giá đã gồm thuế hoặc quy tắc phí khác, khoanh phạm vi
  menu pilot phù hợp đã được xác nhận hoặc bổ sung nghiệp vụ tính theo dòng.
  Luồng thanh toán lưu snapshot chính sách trên bill.

## Dữ liệu phải duyệt trên staging

| Hạng mục | Cần ghi lại |
| --- | --- |
| Chi nhánh | ID, quy mô, `Asia/Ho_Chi_Minh` nếu vận hành tại Việt Nam, giờ mở/đóng, ca qua nửa đêm và ngày đối soát |
| Cấu hình bill | Bản duyệt thuế, phí, hạn mức VND từng bill, thông báo cho khách, ngày hiệu lực và ID hóa đơn kiểm chứng |
| Quyền | Danh sách tài khoản theo chi nhánh, người duyệt giảm giá/chênh lệch, thu ngân được chốt ca và quản lý xử lý ngoại lệ |
| Kho cũ | Chủ sở hữu kho, chứng từ nhận/xuất, đơn vị gốc và chuẩn, số dư kiểm kê và lý do đối soát |
| Bàn giao | Người trực, mã snapshot, digest phần mềm, kết quả thử và người xác nhận |

## Hồ sơ pilot Central trên staging

Áp dụng cho `branch_central`, mô hình phục vụ tại bàn với một quầy thu ngân.
Dùng tài khoản kiểm thử và giao dịch tiền mặt mô phỏng trong đợt nghiệm thu.

| Hạng mục | Giá trị pilot |
| --- | --- |
| Ca và ngày đối soát | `Asia/Ho_Chi_Minh`. Ca từ 11:00 đến 23:00, kiểm đếm lúc 23:00 theo ngày địa phương. Xử lý bill còn mở trước khi chốt. |
| Thuế, phí và giảm giá | Thuế mô phỏng 8%, phí phục vụ 5%, thu ngân tự duyệt tối đa 5.000 ₫ mỗi bill. Dùng menu kiểm thử có một mức thuế và giá chưa gồm thuế. |
| Quyền | `CASHIER` thuộc Central thu tiền, phát hành biên nhận và chốt khi số đếm khớp. `MANAGER` cùng chi nhánh mở ca, duyệt giảm giá vượt hạn mức và xử lý chênh lệch. `OWNER` là người phụ trách dự phòng. |
| Cảnh báo | `MANAGER` nhận sự cố kho tại **Xử lý sự cố trong ca**, mở nguồn và bấm nhận xử lý. `OWNER` tiếp nhận khi quản lý ca vắng mặt. Cảnh báo hạ tầng của staging gửi tới người trực vận hành được gán trên hệ thống giám sát. |
| Tồn cũ | `MANAGER` đối chiếu hàng tại Central. `WAREHOUSE` cung cấp chứng từ kho trung tâm. Xác nhận chủ kho, đơn vị gốc, đơn vị chuẩn, chứng từ và số kiểm đếm trước khi đưa dòng tồn đang bị đánh dấu vào pilot. |

Khung 11:00–23:00 dùng để lập lịch ca. Luminex ghi nhận chốt theo lệnh của nhân
viên và quyền trên ca, do đó quản lý xác nhận ca kết thúc khi đã đối soát.
Các mức trên phục vụ staging. Trước khi xuất hóa đơn thật, người phụ trách
thuế xác nhận lại phạm vi món, phương pháp và hiệu lực.

CI áp dụng ba hồ sơ trong [dữ liệu kiểm thử](../../scripts/fixtures/pilot-branch-profiles.json)
trên PostgreSQL tạm. Luồng thu và đối soát dùng mức phí của hồ sơ phục vụ tại
bàn. Múi giờ thử nghiệm được chọn để kiểm tra ngày đối soát khác ngày UTC.
Ghi ca và chứng từ thử nghiệm khi áp dụng hồ sơ Central theo [runbook](release-operations.md).
