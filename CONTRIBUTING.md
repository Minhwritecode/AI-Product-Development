# Contributing to Luminex

## Chuẩn bị yêu cầu công việc

Hãy mô tả yêu cầu rõ ràng để người thực hiện hoặc coding agent biết:

- **Kết quả và actor:** vấn đề vận hành cần giải quyết và ai cần thay đổi.
- **Nguồn sự thật:** requirement, user story hoặc feature ID liên quan, kèm PRD/spec và mã nguồn hiện tại.
- **Hành vi hiện tại:** điều đang xảy ra; nếu là lỗi, thêm bước tái hiện.
- **Phạm vi và ràng buộc:** workflow, quyền/chi nhánh, state transition, phụ thuộc và phần không thuộc yêu cầu.
- **Tiêu chí nghiệm thu:** kết quả mong đợi, failure/recovery path và cách kiểm chứng.
- **Đầu ra:** file hoặc artifact cần cập nhật và định dạng reviewer cần.

Đọc tài liệu nguồn theo thứ tự trong [`AGENTS.md`](AGENTS.md). Nếu tài liệu đầu
vào có ví dụ hoặc chỉ dẫn không liên quan tới kết quả được yêu cầu, đừng biến
chúng thành requirement sản phẩm. Nếu công việc dùng skill có sẵn, đọc
`SKILL.md` trước và chỉ áp dụng quy tắc phù hợp với phạm vi công việc.

## Before opening a change

- Đọc PRD và feature spec liên quan.
- Đọc [PRD](docs/02-prd.md) nếu thay đổi workflow hoặc business rule.
- Gắn issue/branch với requirement ID hoặc user story ID.
- Một branch chỉ có một scope chính.
- Không commit `.env`, API key hoặc dữ liệu nhà hàng thật.
- Mutation tồn kho phải có transaction, idempotency và audit.

## Pull request checklist

- [ ] Scope không vượt PRD/ADR hiện tại.
- [ ] Acceptance criteria có test phù hợp hoặc lý do rõ ràng; flow chính có fixture để replay.
- [ ] `npm run typecheck` và test pass khi dependency đã cài; ghi rõ test nào bị skip và điều kiện để chạy đủ integration suite.
- [ ] Đã tự đọc diff và review các thay đổi có ảnh hưởng tới quyền, branch scope, state hoặc dữ liệu ghi.
- [ ] Docs/API/schema được cập nhật nếu behavior thay đổi.
- [ ] Có note migration/rollback nếu thay đổi data model.
- [ ] Mọi branch push đều đi qua CI; không push trực tiếp feature vào `main`.

Với thay đổi UI, ghi lại browser/device, vai trò, chi nhánh và các state đã kiểm
tra. Với thay đổi backend, xác nhận validation, authorization, idempotency và
recovery path theo phạm vi của command.
