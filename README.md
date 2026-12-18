# LOHA PMS

Hệ thống quản lý khách sạn SaaS, gồm ba ứng dụng triển khai riêng:

| Thư mục        | Chức năng                                                 | Local                   |
| -------------- | --------------------------------------------------------- | ----------------------- |
| `landingpage/` | Trang chủ, bảng giá, liên hệ, blog, đăng nhập `/id/login` | `http://127.0.0.1:5174` |
| `frontend/`    | PMS `/id/*`, đăng nhập `/id/login`, quản trị `/manager/*` | `http://127.0.0.1:5173` |
| `backend/`     | API Flask/PostgreSQL, migration và worker                 | `http://127.0.0.1:5000` |

## Chạy local

Cần Python 3.14, PostgreSQL 18 và Node.js từ 22.12 trở lên. Dùng phiên bản npm
đã khai báo trong `packageManager` của từng ứng dụng web.

Mỗi ứng dụng dùng file `.env` riêng, được Git ignore. Nếu chưa có, sao chép
`.env.example` thành `.env` trong `backend/`, `frontend/` và `landingpage/`.
Backend cần `DATABASE_URL` và `DATABASE_MIGRATION_URL`; công cụ PostgreSQL local
bên dưới sẽ điền hai biến này khi cả hai còn trống trong cấu hình development.
Chỉ điền SMTP/Channex khi sử dụng; giữ nguyên khóa mã hóa Channex nếu đã có.
Backend production nhận biến từ môi trường runtime và không đọc file `.env`.

Khi chạy hai ứng dụng web trên hai cổng local, đặt
`VITE_LANDINGPAGE_URL=http://127.0.0.1:5174` trong `frontend/.env` và
`VITE_PMS_URL=http://127.0.0.1:5173` trong `landingpage/.env`. Để trống
`VITE_API_BASE_URL` để dùng proxy `/api` tới backend. Các biến `VITE_*` là công
khai và được đọc khi khởi động Vite hoặc build; khởi động lại sau khi đổi `.env`.

```powershell
cd backend
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --require-hashes --only-binary=:all: -r requirements-installer.txt
.\.venv\Scripts\python.exe -m pip install --require-hashes --only-binary=:all: -r requirements-dev.txt
.\.venv\Scripts\python.exe scripts/local_postgres.py start
.\.venv\Scripts\python.exe manage.py db upgrade
.\.venv\Scripts\python.exe manage.py db-check
.\.venv\Scripts\python.exe manage.py seed-local
.\.venv\Scripts\python.exe manage.py run --host 127.0.0.1 --port 5000
```

`local_postgres.py` tạo cluster riêng, mật khẩu ngẫu nhiên và `backend/.env` nếu
chưa có; khi file đã có, chỉ điền hai URL database nếu cả hai còn trống và
`APP_ENV` là development hoặc chưa đặt. Giá trị đã cấu hình được giữ nguyên.
Dữ liệu nằm trong `backend/.local-postgres/` và được Git ignore.
`seed-local` chỉ dùng lần đầu trên database local trống. Nếu dùng PostgreSQL
riêng, điền cấu hình theo [backend/.env.example](backend/.env.example) và bỏ qua
lệnh khởi tạo cluster. File mẫu để trống các giá trị nhạy cảm.

Mở thêm hai terminal, chạy lần lượt trong `frontend/` và `landingpage/`:

```sh
npm ci --ignore-scripts
npm run dev
```

Sau khi cài đặt, có thể dùng `start_backend.bat`, `start_frontend.bat` và
`start_landingpage.bat` từ Windows. Hai ứng dụng web proxy `/api` tới backend khi
chạy local.

## Triển khai

Backend dùng build context `backend/`, Dockerfile `backend/Dockerfile`, port
`8000`. Image chạy Gunicorn bằng tài khoản không có quyền root. Cấp biến môi
trường runtime bằng secret manager của hệ thống triển khai:

| Biến                                                                    | Yêu cầu                                                                                |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `APP_ENV`                                                               | `production`; backend không đọc `.env` trong chế độ này                                |
| `DATABASE_URL`                                                          | PostgreSQL runtime, tài khoản không superuser/BYPASSRLS và không sở hữu bảng           |
| `DATABASE_MIGRATION_URL`                                                | Cùng database, tài khoản riêng có quyền thay đổi schema                                |
| `CORS_ORIGINS`                                                          | Origin HTTPS chính xác của các ứng dụng web được phép truy cập API, phân cách dấu phẩy |
| `PORT`                                                                  | `8000` trong container                                                                 |
| `CHANNEX_ENCRYPTION_KEY`                                                | Khóa Fernet ổn định, dùng chung cho API và worker khi sử dụng OTA                      |
| `CHANNEX_WEBHOOK_BASE_URL`                                              | Origin HTTPS công khai của API nếu sử dụng webhook                                     |
| `CHANNEX_MANAGER_API_KEY_STAGING`, `CHANNEX_MANAGER_API_KEY_PRODUCTION` | Chỉ cấu hình khi cần chức năng Channex cấp hệ thống                                    |

API key của từng khách sạn được nhập qua ứng dụng và mã hóa trong database.
Sao lưu khóa mã hóa riêng với database; không sinh khóa mới mỗi lần deploy.
Không đưa secret vào biến frontend có tiền tố `VITE_`, vì các biến này được
đóng gói công khai trong JavaScript.

Khi tạo database **mới**, quản trị PostgreSQL cần tạo role runtime và migrator
riêng; nhập mật khẩu qua prompt `\password`, không ghi vào SQL/Git:

```sql
CREATE ROLE pms_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE pms_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
\password pms_migrator
\password pms_app
CREATE DATABASE pms_prod OWNER pms_migrator;
\connect pms_prod
SET ROLE pms_migrator;
GRANT CONNECT ON DATABASE pms_prod TO pms_app;
GRANT USAGE ON SCHEMA public TO pms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO pms_app;
RESET ROLE;
```

Migrator cần quyền cài extension `btree_gist`. Database đang có dữ liệu cần đối
chiếu owner và quyền hiện tại trước khi cấp quyền; không tạo lại database.

Build hai ứng dụng web tại thư mục riêng bằng `npm ci --ignore-scripts` và
`npm run build`; phục vụ mỗi thư mục `dist/` bằng static hosting có SPA fallback
về `index.html`. Cấu hình URL công khai theo `.env.example` của từng ứng dụng
**trước khi build**. Cấu hình production mặc định hiện tại:

| Ứng dụng               | URL                                                   | Biến ghi đè khi build                 |
| ---------------------- | ----------------------------------------------------- | ------------------------------------- |
| Marketing và đăng nhập | `https://example.com`, `https://example.com/id/login` | `VITE_LANDINGPAGE_URL` trong frontend |
| PMS/Manager            | `https://id.example.com`                              | `VITE_PMS_URL` trong landingpage      |
| API của cả hai web app | `https://api.example.com`                             | `VITE_API_BASE_URL` trong cả hai app  |

`VITE_API_BASE_URL` là origin API, không có hậu tố `/api`. Khi chạy local,
để trống biến này để dùng Vite proxy; production dùng domain API ở bảng trên,
không gửi request tới domain marketing. Các biến ghi đè phải được đặt trước build.

Landingpage tự phục vụ `/id/login`, kiểm tra phiên và đăng nhập qua API với
`credentials: include`. Sau đăng nhập, trang chuyển tới `/id` trên domain PMS,
hoặc `/manager/dashboard` cho tài khoản hệ thống; `next` chỉ nhận đường dẫn
PMS/Manager hợp lệ. Không chuyển mật khẩu, session hay CSRF token qua URL.
PMS lấy lại phiên và CSRF token từ cùng API. Backend production cần
`CORS_ORIGINS=https://example.com,https://id.example.com`; cookie HttpOnly
`SameSite=Lax` hiện tại dùng được với ba domain HTTPS cùng site này.

Các luồng hết phiên, đăng xuất và yêu cầu đăng nhập trong PMS đi qua `/id/login`
rồi chuyển về trang đăng nhập trên marketing, giữ lại `next`. Nếu cấu hình hai
app cùng origin, frontend giữ trang đăng nhập hiện có để tránh vòng lặp.

Mỗi ứng dụng cần SPA fallback riêng. Landingpage có `public/.htaccess` để
truy cập trực tiếp hoặc tải lại `/id/login`; không rewrite `/api` hay asset.
Trước khi triển khai, xác nhận CORS/cookie và luồng đăng nhập trên môi trường thật.

Thực hiện migration một lần bằng code phiên bản mới, trước khi mở traffic:

```sh
python manage.py db upgrade
python manage.py db-check
```

Không chạy migration lúc build image hoặc mỗi lần Gunicorn khởi động. Sau
migration, `/api/ready` phải trả `200`; `/api/health` chỉ xác nhận tiến trình còn
chạy. Chỉ lần đầu, dùng `python manage.py init-admin` để tạo quản trị qua prompt.
Worker OTA và buồng phòng là các tiến trình riêng, xem
[hướng dẫn vận hành và phục hồi](docs/runbooks/operations-and-restore.md).

## Kiểm tra trước release

```sh
python .agents/skills/loha-release/scripts/release_check.py
```

Chạy `npm run format:check`, `npm run lint`, `npm run build` trong **cả hai** ứng
dụng web; chạy `python -m ruff check .`, `python -m ruff format --check .` và
`python -m pip check` trong môi trường backend. Định dạng lại bằng `npm run
format` hoặc `python -m ruff format .`.

Skill dự án [loha-release](.agents/skills/loha-release/SKILL.md) hướng dẫn kiểm tra
cấu trúc source, secret, migration, dependency, build, staging, backup/restore,
worker và rollback. Có thể yêu cầu Codex dùng `$loha-release` để kiểm tra release.
CI chạy các kiểm tra source/build; nghiệm thu database, OTA và backup thực tế
phải có bằng chứng trên môi trường phù hợp trước khi phát hành.

## Agent và quy trình GitHub

[AGENTS.md](AGENTS.md) hướng dẫn agent chọn skill và kiểm tra theo phạm vi thay đổi.
Skill [loha-github](.agents/skills/loha-github/SKILL.md) hỗ trợ tạo/sửa workflow,
CI/CD, chuẩn bị push, tạo/cập nhật pull request và issue. Có thể yêu cầu Codex dùng
`$loha-github` cho các tác vụ này; dùng cùng `$loha-release` khi chuẩn bị phát hành.

CI [Release checks](.github/workflows/ci.yml) chạy khi có pull request, push lên
`main/master` hoặc chạy thủ công. Push nhánh khác chưa có PR không tự chạy workflow
này. Đích deploy landingpage là shared hosting Vietnix qua Git Version Control.
Repo hiện chưa có workflow tự đồng bộ/deploy; cần cấu hình nhánh, hosting và
cơ chế kết nối cụ thể trước khi bật luồng đó.

[Mẫu PR](.github/PULL_REQUEST_TEMPLATE.md) và
[mẫu issue](.github/ISSUE_TEMPLATE) chuẩn hóa nội dung thay đổi, kết quả kiểm tra,
lỗi có thể tái hiện, đề xuất tính năng và lỗi CI/CD. Đây là hướng dẫn agent và
mẫu GitHub; chúng không tự tạo PR/issue hoặc deploy sau mỗi lần push.

### Marketing và Vietnix

`frontend/src/apps/marketing/` là nguồn chính; khi thư mục này hoặc dependency
công khai của nó thay đổi, agent phải cập nhật một chiều sang
`landingpage/src/apps/marketing/`, gồm thêm/sửa/đổi tên/xóa file có liên quan.
Giữ cấu hình riêng của landingpage, sửa import và URL sang PMS/API cho đúng;
kiểm tra/build cả hai ứng dụng trước khi xuất bản.

Luồng sau push cần thực hiện đồng bộ → kiểm tra → build `landingpage/dist/` →
Git Version Control Vietnix → deploy → smoke website. Vietnix được chọn kéo
source nhánh `main` từ GitHub. CI kiểm tra build; recipe `.cpanel.yml` trên hosting
cần build landingpage bằng Node/npm phù hợp rồi chỉ đưa file tĩnh ra Document Root.
Nếu hosting thiếu runtime, cần thống nhất cách nhận artifact đã build trước.
`Update from Remote` và `Deploy HEAD Commit` là hai bước riêng; cần kết nối tự
động bổ sung nếu muốn chạy chúng sau mỗi push hợp lệ.

Xem [hướng dẫn agent cho marketing/Vietnix](.agents/skills/loha-github/references/marketing-vietnix.md)
về đồng bộ dependency, nhánh triển khai, `.cpanel.yml`, SPA fallback và bằng chứng
deploy. Cấu hình hosting cần domain, Document Root, repo/nhánh, URL PMS/API và
cách xác thực; không đưa source toàn hệ thống hoặc secret vào thư mục web.

Xem [hướng dẫn deploy thủ công lên Vietnix](docs/runbooks/vietnix-landingpage.md):
cách A build trên máy cá nhân rồi upload file tĩnh qua File Manager, không cần
Node/npm trên hosting; cách B dùng [.cpanel.yml](.cpanel.yml) với Git Version
Control kéo `main`. Cách B cần cấu hình Document Root/runtime thật, recipe đã
commit và checkout hosting sạch. Hướng dẫn bao gồm lỗi “The system cannot
deploy”, SPA fallback và kiểm tra website sau triển khai.
