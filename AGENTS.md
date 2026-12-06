# LOHA PMS release — hướng dẫn agent

Repository: `LOHA-Solutions/PMS-System-Release` (`pms-release`). Đọc
[README](README.md) để biết cách cài đặt và triển khai ba ứng dụng độc lập:
`backend/` (Flask/PostgreSQL), `frontend/` (PMS/Manager), `landingpage/` (website).

## Chọn skill

- Với GitHub Actions, workflow, CI/CD, push, pull request hoặc issue, đọc và dùng
  [loha-github](.agents/skills/loha-github/SKILL.md).
- Với kiểm tra trước phát hành, migration, staging, backup/restore, worker và
  rollback, đọc và dùng [loha-release](.agents/skills/loha-release/SKILL.md).
  Dùng cả hai khi tác vụ GitHub liên quan đến phát hành hoặc triển khai.

## Quy ước dự án

- Đối chiếu remote, nhánh, diff và thay đổi có sẵn của người dùng trước khi sửa
  hoặc push. Lấy default branch từ GitHub khi tạo PR; không suy ra từ tên thư mục.
- Giữ CI trong [.github/workflows/](.github/workflows/ci.yml), dùng lệnh và
  phiên bản từ workflow, manifest và lockfile hiện có. Giữ các kiểm tra format,
  lint, build, dependency audit và source release khi thay đổi workflow.
- Backend dùng Python 3.14; lấy phiên bản Node/npm từ cấu hình CI và
  `package.json` của từng ứng dụng. Cài npm bằng `npm ci --ignore-scripts`; cài
  Python theo requirements có hash trong README. Không tự đổi lockfile để vượt CI.
- Chạy kiểm tra phù hợp với thay đổi. Với hướng dẫn agent hoặc mẫu GitHub, kiểm
  tra cấu trúc skill/YAML, liên kết và release checker; không cần build lại ứng
  dụng nếu source, dependency và quy trình build không đổi.
- Không commit `.env`, credential, backup, database local, cache hay build output.
  Khi báo lỗi CI, chỉ trích log đã loại bỏ secret và dữ liệu khách hàng.
- Chuẩn bị nội dung và kiểm tra local trước các thao tác công bố. Thực hiện push,
  tạo/cập nhật PR hoặc issue khi nằm trong yêu cầu đã được giao; không hỏi lại
  quyền đã có. Việc sửa hướng dẫn agent không tự cho phép push hoặc tạo đối tượng
  trên GitHub. Merge, phát hành và deploy cần nằm trong phạm vi được giao riêng.
- Báo cáo bằng tiếng Việt: file đã đổi, kiểm tra + kết quả, commit/nhánh và URL
  PR/issue/workflow nếu đã thực thi; ghi rõ phần chưa chạy hoặc còn bị chặn.
