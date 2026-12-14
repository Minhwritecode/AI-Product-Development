<p align="center">
  <img src="docs/assets/luminex-logo.svg" alt="Luminex" width="270" />
</p>

<h1 align="center">Luminex · Vận hành nhà hàng</h1>
<p align="center">Một không gian làm việc cho lễ tân, phục vụ, bếp, bar, thu ngân và kho.</p>

<p align="center">
  <a href="https://github.com/Minhwritecode/AI-Product-Development/actions/workflows/ci.yml"><img src="https://github.com/Minhwritecode/AI-Product-Development/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI trên main" /></a>
  <a href="https://github.com/Minhwritecode/AI-Product-Development/releases"><img src="https://img.shields.io/badge/GitHub-Releases-24292f" alt="GitHub Releases" /></a>
  <a href="https://github.com/Minhwritecode?tab=packages"><img src="https://img.shields.io/badge/GHCR-Container%20Packages-24292f" alt="GitHub Container Registry" /></a>
</p>

[Làm quen](#luminex-dùng-để-làm-gì) · [Chạy dự án](#chạy-dự-án) · [Kiến trúc](#kiến-trúc) · [Phân quyền](#đăng-nhập-và-phân-quyền) · [Kiểm thử](#kiểm-thử-và-ci) · [Phát hành](#phát-hành-và-vận-hành) · [Tài liệu](#tài-liệu)

## Luminex dùng để làm gì

Luminex kết nối luồng phục vụ khách tại Front of House (FOH) với mua hàng, thực đơn và tồn kho tại Back of House (BOH). Nhà hàng có thể truy một lượt món từ bàn đến phiếu Bếp/Bar, món đã phục vụ, hóa đơn và báo cáo cuối ca. Kho truy số liệu về chứng từ và sổ biến động tồn.

| Khu vực | Luồng đã có trong mã nguồn |
| --- | --- |
| Khách và lễ tân | QR xem tình trạng, tham gia hoặc rời hàng chờ, xác nhận bàn, gửi yêu cầu và xem tình trạng phục vụ. Nhân viên điều phối đặt bàn, walk-in, xếp bàn và vệ sinh. |
| Phục vụ, Bếp và Bar | Gửi món theo lượt và trạm, nhận và bàn giao phiếu, báo thiếu hoặc trễ, phục vụ ngay hoặc theo nhóm. |
| Thu ngân | Thuế/phí cấu hình theo chi nhánh, giảm giá theo quyền, chia bill, tiền mặt, biên nhận, đóng ca/ngày và luồng webhook kiểm thử. |
| Kho và mua hàng | Danh mục nguyên liệu, nhà cung cấp, đơn mua, nhận hàng, yêu cầu và chuyển kho, kiểm kê, hao hụt, đối soát cơ bản. |
| Quản lý | Nhân sự, ca, công việc, báo cáo theo chi nhánh, truy chứng từ và export. Tiêu hao lý thuyết lấy phiên bản công thức của dòng order và có ngoại lệ khi thiếu mapping. |
| POS, trợ lý và mobile | POS vào hàng chờ rà soát. Trợ lý nội bộ đọc dữ liệu theo quyền. Android/iOS dùng cùng web UI qua Capacitor, có xử lý QR/deep link và trạng thái mất mạng. |

**Trạng thái phát hành.** Roadmap Tuần 1–16 đã có bản triển khai để tiếp tục nghiệm thu. Môi trường kiểm thử dùng dữ liệu mẫu. Phần còn trước pilot gồm phân quyền kho và đa chi nhánh theo vai trò thực tế, UAT staging, chính sách tài chính và kiểm tra mobile trên thiết bị. Gateway thanh toán, POS ngoài và push APNs/FCM cần cấu hình nhà cung cấp và nghiệm thu riêng. [Roadmap](docs/07-scope-and-roadmap.md) · [Checklist pilot](docs/architecture/release-operations.md#nghiệm-thu-trước-khi-mở-pilot)

### Hai luồng vận hành

```mermaid
flowchart LR
    Q["Đặt bàn / walk-in / QR"] --> T["Xếp bàn"]
    T --> O["Gửi món"]
    O --> K["Bếp / Bar"]
    K --> S["Phục vụ"]
    S --> B["Bill · Thu tiền · Chốt ca"]
    P["Đơn mua"] --> I["Xác nhận nhập"]
    I --> W["Kho và chuyển chi nhánh"]
    W --> C["Kiểm kê · Hao hụt · Đối soát"]
    S -. "Đối chiếu theo phiên bản công thức" .-> C
```

### Giao diện chạy từ Docker

| Đăng nhập nhân viên trên mobile | Không gian thu ngân theo vai trò |
| --- | --- |
| <img src="docs/assets/runtime/staff-login.png" width="320" alt="Màn hình đăng nhập nhân viên có email, mật khẩu và nút hiện mật khẩu" /> | <img src="docs/assets/runtime/cashier-workspace.png" width="640" alt="Không gian thu ngân hiển thị nhân viên, vai trò, chi nhánh và các nhóm thao tác thanh toán" /> |

Ảnh chụp từ bản Docker với PostgreSQL tạm và dữ liệu thử nghiệm. Tài liệu thương hiệu và prototype nằm tại [UI/UX](docs/uiux/README.md).

## Chạy dự án

### Yêu cầu

- Node.js 22.12+ và npm 10+ để chạy workspace và các kiểm tra.
- Docker Engine hoặc Docker Desktop với Compose v2 trở lên.
- PostgreSQL development/staging qua `DATABASE_URL` khi chạy cấu hình thông thường. PostgreSQL tạm được cung cấp trong cấu hình smoke test.
- Git và OpenSSL để clone và tạo secret môi trường.

### Cách 1 · Docker với PostgreSQL development/staging

```bash
git clone https://github.com/Minhwritecode/AI-Product-Development.git
cd AI-Product-Development
cp .env.example .env
openssl rand -hex 32
```

Điền giá trị vừa tạo vào `JWT_SECRET`, điền DSN có TLS vào `DATABASE_URL` và lưu `.env`. Mật khẩu chứa ký tự đặc biệt cần mã hóa theo cú pháp URL. Hướng dẫn dùng managed PostgreSQL và TLS ở [Cloud database](docs/setup/cloud-database.md).

```bash
make cloud-config-check
docker compose build --pull
docker compose up -d --wait
docker compose ps
curl -fsS http://localhost:3000/health
curl -fsS http://localhost:5000/ready
```

| Điểm vào mặc định | Mục đích |
| --- | --- |
| `http://localhost:3000/` | Không gian làm việc của nhân viên |
| `http://localhost:3000/guest?branchId=branch_central` | QR cửa ra vào với chi nhánh mẫu |
| `/guest/table?token=…` trên cùng origin | Mã QR được phát cho bàn có phiên phục vụ |
| `http://localhost:3000/api/v1` | API qua Nginx |
| `http://localhost:5000/health` và `/ready` | Backend liveness và PostgreSQL readiness, publish trên loopback |

Backend áp dụng migration khi khởi động. Với database demo riêng, đặt `NODE_ENV=development` và `LUMINEX_SEED_ON_START=true` để tạo fixture. Tài khoản demo là `admin@luminex.local` với mật khẩu `luminex-demo`. Seed production bị chặn. Dùng `make logs` để xem log và `make app-down` để dừng stack.

### Cách 2 · Kiểm tra Docker với database tạm

```bash
docker build -f backend/Dockerfile -t luminex-backend:local .
docker build -f frontend/Dockerfile -t luminex-frontend:local .
bash scripts/smoke-compose.sh
```

Script mở Compose project riêng, chạy PostgreSQL 18, migration và seed, rồi kiểm tra Nginx, route SPA, readiness, login, quyền chi nhánh, logout, mở ca, thu tiền mặt, chốt ca và phục hồi sau lỗi PostgreSQL. Kết thúc script sẽ xóa container và volume của project kiểm thử. Có thể đổi cổng bằng `SMOKE_FRONTEND_PORT` và `SMOKE_BACKEND_PORT`.

### Cách 3 · Phát triển với npm

```bash
npm ci
set -a
. ./.env
set +a
npm run db:migrate --workspace backend
npm run db:seed --workspace backend  # Chỉ chạy với database demo
npm run dev
```

Vite mặc định dùng `localhost:3000`, Fastify dùng `localhost:5000`. Nạp `.env` từ root giúp cả hai workspace nhận cùng cấu hình. [Hướng dẫn phát triển](docs/setup/local-development.md)

### Cấu hình chính

| Biến | Sử dụng |
| --- | --- |
| `DATABASE_URL`, `DATABASE_SSL`, `DATABASE_SSL_REJECT_UNAUTHORIZED` | Kết nối và xác minh TLS PostgreSQL. Giữ xác minh chứng chỉ khi dùng cloud. |
| `NODE_ENV`, `JWT_SECRET` | Chế độ runtime và khóa ký phiên. Production cần secret riêng tối thiểu 32 ký tự. |
| `FRONTEND_PORT`, `FRONTEND_BIND_ADDRESS`, `BACKEND_PORT` | Cổng publish Compose. Backend chỉ bind loopback trên máy host. |
| `LUMINEX_SEED_ON_START` | Nạp fixture khi khởi động Docker. Mặc định `false` và bị chặn ở production. |
| `VITE_API_BASE_URL`, `DOCKER_VITE_API_BASE_URL` | URL API lúc build. Vite dev mặc định gọi backend trực tiếp. Image web mặc định dùng `/api` qua Nginx. |
| `VITE_PUBLIC_WEB_ORIGIN`, `CORS_ALLOWED_ORIGINS` | Origin công khai tạo mã QR và danh sách origin được phép gọi API production từ origin khác. |
| `BACKEND_IMAGE`, `FRONTEND_IMAGE` | Chọn image có sẵn cho từng service. Tham chiếu theo digest để lặp lại đúng bản build. |
| `STATION_NOTIFICATION_URL`, `STATION_NOTIFICATION_TOKEN`, `STATION_NOTIFICATION_INCLUDE_DEVICES` | Relay thông báo từ outbox. Thiết bị chỉ được đưa vào payload khi relay push đã được cấu hình. |
| `PAYMENT_GATEWAY_SECRET` | Khóa xác minh webhook thanh toán. Luồng thu tiền mặt hoạt động độc lập. |
| `REDIS_URL` | Dành cho tích hợp hỗ trợ cache, session hoặc rate limit. Readiness hiện xác minh PostgreSQL. |

Xem [.env.example](.env.example) để chuẩn bị cấu hình. Đặt secret backend qua môi trường chạy. Biến `VITE_*` được đưa vào frontend lúc build và chỉ dùng cho giá trị công khai.

## Kiến trúc

```mermaid
flowchart LR
    G["Khách · Web QR"] --> N["Nginx · Compose"]
    S["Nhân viên · React / Vite"] --> N
    M["Capacitor · Android / iOS"] -->|HTTPS| A
    N -->|"/api/v1"| A["Fastify API"]
    A --> P[("PostgreSQL · Nghiệp vụ, ledger, audit")]
    A --> Q["POS quarantine · Chờ duyệt"]
    A --> R["Trợ lý · Đọc và gợi ý theo quyền"]
    P --> O["Outbox · Relay nếu được bật"]
```

- **Client** hiển thị trạng thái và thao tác theo quyền. API xác thực lại người dùng và kiểm tra chi nhánh cho request được bảo vệ. QR khách dùng phạm vi riêng.
- **API** dùng `/api/v1`, định dạng `{ data, meta: { requestId }, error }` và named commands như `/send` hoặc `/confirm`. Request có tác dụng phụ dùng khóa idempotency theo hợp đồng từng endpoint.
- **PostgreSQL** sở hữu dữ liệu nghiệp vụ. Transaction ghi chứng từ cùng audit, và ghi ledger trong các luồng tồn kho tương ứng. Khi notification lỗi sau commit, kiểm tra outbox và thử lại theo runbook.
- **POS và trợ lý** chạy qua biên riêng. POS thiếu mapping chờ xử lý. Trợ lý hiện dùng dữ liệu được cấp quyền, đưa gợi ý để nhân viên xem xét.

```text
backend/src/          API, domain, adapters, PostgreSQL migrations và seed
frontend/src/         React UI, guest QR, staff workspace, API client
frontend/android/     Capacitor Android
frontend/ios/         Capacitor iOS
ai-service/           Tài liệu về ranh giới adapter AI
docs/                 PRD, acceptance, ADR, kiến trúc, runbook, tài liệu UI
scripts/              Smoke test và hướng dẫn script
.github/workflows/    CI, kiểm tra Docker và phát hành theo tag
```

[Kiến trúc hệ thống](docs/architecture/overview.md) · [Hợp đồng API](docs/architecture/api-conventions.md) · [Mô hình dữ liệu](docs/architecture/data-model.md) · [Architecture viewer](docs/architecture/luminex-architecture.html)

### Các API để kiểm tra nhanh

| Request | Vai trò và kết quả |
| --- | --- |
| `GET /api/v1` | Metadata API, không cần đăng nhập |
| `GET /api/v1/guest/front-door/status?branchId=branch_central` | Tình trạng hàng chờ theo chi nhánh, có thể thử với fixture |
| `POST /api/v1/auth/login`, `GET /api/v1/auth/me` | Đăng nhập và xem quyền hiện tại của phiên staff |
| `GET /api/v1/branches/:branchId/floor` | Sơ đồ và phiên bàn cho tài khoản được cấp quyền tại chi nhánh |
| `GET /api/v1/branches/:branchId/operational-report` | Báo cáo theo phạm vi quản lý |
| `POST /api/v1/auth/logout` | Thu hồi phiên bearer hiện tại |

```bash
curl -fsS 'http://localhost:3000/api/v1/guest/front-door/status?branchId=branch_central'
```

## Đăng nhập và phân quyền

| Đối tượng | Màn hình và phạm vi |
| --- | --- |
| Khách | Vào từ QR công khai hoặc QR bàn. Status bàn phụ thuộc token và phiên phục vụ. |
| Lễ tân | Đặt bàn, hàng chờ và sơ đồ bàn khi được cấp các quyền queue/reservation tương ứng. |
| Phục vụ | Màn phục vụ món. Sơ đồ và thao tác bàn cần quyền queue riêng. |
| Bếp / Bar | Phiếu tại trạm được cấp, trong chi nhánh của tài khoản. |
| Thu ngân | Không gian hóa đơn, thu tiền và đối soát. Một số lệnh như sửa chính sách, hủy hoặc hoàn cần vai trò quản lý ở backend. |
| Chủ nhà hàng / Quản trị / Quản lý | Báo cáo và tác vụ quản lý trong phạm vi được cấp. Màn cấu hình bàn, ca, kho và hàng chờ dựa vào quyền cụ thể. |

Đăng nhập nhận JWT có hạn tối đa 12 giờ. Khi khôi phục phiên, client gọi `/workspace/context` để đọc quyền và danh sách chi nhánh. Màn cấu hình tải khu vực và bàn theo chi nhánh khi người dùng mở màn hình. API từ chối token đã thu hồi hoặc hết hạn. Nếu mất mạng lúc đăng xuất, UI khóa màn hình và giữ bước thử lại việc thu hồi. Hồ sơ nhân viên và tài khoản đăng nhập là hai thực thể riêng.

**Phạm vi chi nhánh.** Owner hoặc Admin có thể gán vai trò riêng cho thành viên đã có chi nhánh qua API. Người dùng cũ giữ quyền kế thừa đến khi được gán quyền cụ thể. Mua hàng tạo và gửi PO, kho nhận hàng và xuất transfer, quản lý chi nhánh yêu cầu và nhận transfer. Kiểm tra quyền trên môi trường pilot trước khi giao ca. [Ma trận vai trò](docs/06-foh-boh-pain-points.md#6-ma-trận-vai-trò-và-tính-năng)

## Kiểm thử và CI

```bash
npm run lint
npm run typecheck
npm test
npm run build
git diff --check
```

[GitHub Actions](https://github.com/Minhwritecode/AI-Product-Development/actions/workflows/ci.yml) kiểm tra workspace, migrate và seed các database rỗng, chạy test station/billing trên PostgreSQL, đối chiếu dữ liệu sau backup/restore và boot thử hai Docker image qua Compose. Test PostgreSQL tùy chọn tại local nhận `STATION_TEST_DATABASE_URL`, `BILLING_TEST_DATABASE_URL` và `ACCESS_TEST_DATABASE_URL`, mỗi biến trỏ tới một database kiểm thử đã migrate/seed. [Chiến lược kiểm thử](docs/setup/testing-strategy.md)

## Phát hành và vận hành

Tag `vMAJOR.MINOR.PATCH` hoặc `vMAJOR.MINOR.PATCH-beta.N` kích hoạt CI. Sau khi các job kiểm tra và smoke của image phát hành thành công, workflow đẩy `luminex-backend` và `luminex-frontend` lên GHCR rồi tạo GitHub Release kèm digest. Tag alpha, beta và rc được đánh dấu prerelease. Workflow dùng token của GitHub Actions có quyền ghi Packages và Releases.

```mermaid
flowchart LR
    A["PR hoặc nhánh"] --> B["Lint · Typecheck · Build · Test PostgreSQL"]
    A --> C["Docker build · Compose smoke"]
    T["Tag phiên bản"] --> B
    T --> C
    B --> D["Job phát hành theo tag"]
    C --> D
    D --> E["GHCR · Backend + Frontend"]
    E --> F["GitHub Release · ghi digest"]
```

Image hiện được phát hành cho Linux amd64. Nếu package yêu cầu xác thực, đăng nhập GHCR bằng tài khoản có quyền đọc. Cấu hình `BACKEND_IMAGE` và `FRONTEND_IMAGE` theo digest ghi trong Release để triển khai:

```bash
docker compose pull
docker compose up -d --no-build --wait
```

Dùng bản prerelease trên staging. Trước khi chuyển traffic, sao lưu PostgreSQL và kiểm tra khả năng phục hồi, migration, `/ready`, quyền qua môi trường HTTPS và luồng thu tiền mặt. Khi rollback app, quay về hai digest cũ và đánh giá khả năng tương thích schema. [Runbook web, backup và mobile](docs/architecture/release-operations.md)

### Thứ tự tối ưu trước pilot

| Mức | Hạng mục | Tiêu chí chốt |
| --- | --- | --- |
| P0 | Bàn giao cấu hình quyền chi nhánh và kho | Kiểm chứng quyền trên tài khoản pilot và gán chủ sở hữu cho kho cũ chưa rõ nhà hàng. Vai trò theo chi nhánh và kiểm thử phân tách quyền mua, thu ngân, trạm, nhận hàng đã có. |
| P0 | Đối soát dữ liệu tồn lịch sử | Nhập, chuyển, kiểm kê và hao hụt mới đã quy đổi đơn vị tồn. Dòng tồn cũ lẫn đơn vị được đánh dấu và khóa ghi cho đến khi đối soát bằng chứng từ và kiểm kê thực tế. |
| P0 | Nghiệm thu thu tiền mặt và phục hồi staging | Đóng được ca theo timezone và vai trò đúng. Kiểm chứng snapshot, một luồng rollback đã diễn tập và cảnh báo có người tiếp nhận. |
| P1 | Giảm dữ liệu nạp đầu phiên và thêm test UI | Phiên nạp quyền và danh sách chi nhánh qua một request. Màn hình tải riêng theo luồng. Chrome kiểm tra bàn phím, workspace tablet/desktop, quản lý tài khoản, khóa kỳ, đăng xuất khi mất mạng và QR 320px. |
| P1 | Hoàn thiện FOH và quản trị tài khoản | Đổi lịch, đổi hoặc thu hồi QR và gộp bàn đã xử lý xong món và thanh toán. Cấu hình chi nhánh hỗ trợ tạo tài khoản, gán vai trò, thu hồi quyền và vô hiệu hóa tài khoản có audit. |
| P1 | Bàn giao kho và mobile | Điều chỉnh và đảo bút toán có duyệt độc lập. Kiểm kê và hao hụt có duyệt, từ chối, khóa theo ngày chi nhánh và mở lại theo quyền. Có [kịch bản nghiệm thu trên thiết bị](docs/architecture/release-operations.md#nghiệm-thu-thiết-bị). |

## Tài liệu

| Bạn cần | Bắt đầu từ |
| --- | --- |
| Phạm vi và mục tiêu | [PRD](docs/02-prd.md), [Roadmap](docs/07-scope-and-roadmap.md) |
| Kịch bản kiểm chứng | [Phân tích yêu cầu](docs/03-requirements-analysis.md), [User stories](docs/04-user-stories-acceptance.md) |
| State machine và API | [Feature specs](docs/05-feature-specifications.md), [API reference](docs/architecture/api-reference.md), [API conventions](docs/architecture/api-conventions.md) |
| Dùng sản phẩm theo vai trò | [Hướng dẫn khách và nhân viên vận hành](docs/11-user-and-operator-guide.md) |
| QR và trải nghiệm khách | [FOH QR](docs/10-foh-qr-guest-experience.md), [UI/UX](docs/uiux/README.md) |
| Phát triển và vận hành | [Development](docs/setup/local-development.md), [Release runbook](docs/architecture/release-operations.md), [Cấu hình chi nhánh pilot](docs/architecture/pilot-branch-profiles.md) |
| Hướng dẫn đóng góp | [CONTRIBUTING.md](CONTRIBUTING.md), [Danh mục tài liệu](docs/README.md) |

## Đóng góp và giấy phép

Mở PR từ nhánh riêng, liên kết thay đổi với requirement hoặc acceptance criteria, nêu kết quả kiểm tra và cập nhật tài liệu khi API, dữ liệu hoặc hành vi đổi. Dữ liệu nhà hàng, token và DSN thực tế lưu ngoài repository. [Quy trình đóng góp](CONTRIBUTING.md)

Repository hiện chưa có giấy phép phát hành.
