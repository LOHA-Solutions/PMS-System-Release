---
name: loha-github
description: Create or repair GitHub Actions and CI/CD, push changes, manage pull requests and issues, synchronize frontend marketing into landingpage, and prepare Vietnix shared-hosting deployment through Git Version Control for LOHA PMS release. Use loha-release for release readiness and operational evidence.
---

# LOHA PMS — GitHub delivery

Áp dụng cho `LOHA-Solutions/PMS-System-Release` (`pms-release`). Đọc
[AGENTS.md](../../../AGENTS.md), [README](../../../README.md),
[CI hiện có](../../../.github/workflows/ci.yml) và
[Dependabot](../../../.github/dependabot.yml) trước khi thay đổi quy trình.

Với thay đổi `frontend/src/apps/marketing/`, đồng bộ landingpage, hoặc build/deploy
website lên shared hosting Vietnix, đọc
[marketing và Vietnix](references/marketing-vietnix.md). Đây là quy ước nguồn
marketing và đích triển khai đã được người dùng chọn; không đề xuất chuyển sang
nền tảng deploy khác khi chưa được yêu cầu.

## Xác định tác vụ và quyền truy cập

Phân biệt chỉnh workflow/CI/CD, chuẩn bị push, tạo/cập nhật PR và tạo/cập nhật
issue. Thực hiện các bước liên quan trong phạm vi người dùng đã giao; cập nhật
agent hoặc chuẩn bị cấu hình local không tự cho phép công bố lên GitHub. Nếu
được giao cả chuỗi push → PR → theo dõi CI thì hoàn thành chuỗi đó, không hỏi
lại từng bước. Push marketing thuộc luồng Vietnix đã giao thì tiếp tục đồng bộ,
build và deploy theo cấu hình đích đã xác nhận; không xin lại quyền từng bước.
Với push/PR khác, không tự mở rộng sang deploy production. Không tự merge hoặc
tạo tag/release từ yêu cầu push/PR. Chỉ tạo issue khi được yêu cầu, kể cả issue
theo dõi lỗi CI.

Kiểm tra `git status --short`, `git remote -v`, nhánh hiện tại và diff. Giữ
thay đổi có sẵn của người dùng, chỉ stage file thuộc tác vụ. Xác minh remote
đích thay vì suy ra repo từ tên thư mục; hỏi khi remote khác repo dự kiến mà
chưa có chỉ dẫn giải thích.

Khám phá connector GitHub nếu có và dùng khi đủ chức năng. Nếu không có, dùng
Git/GitHub CLI đã cài; kiểm tra `gh auth status` trước thao tác remote. Không
in token hoặc đọc credential từ `.env`. Thiếu tool, mạng hoặc quyền thì tiếp
tục hoàn thiện file/nội dung/kiểm tra local và báo chính xác thao tác còn chặn.
Không giả định quyền quản trị Actions, environments, rulesets hoặc deploy.

## Tạo hoặc sửa workflow và CI

Mở rộng workflow hiện có khi cùng mục đích. Chỉ tạo file workflow mới khi có
trách nhiệm riêng. Trước khi sửa, đọc manifest/lockfile và xác định event, nhánh,
job phụ thuộc, runner, phiên bản runtime và quyền token cần thiết.

CI hiện tại là `Release checks`:

| Job | Kiểm tra |
| --- | --- |
| `release-static` | Checker source, env mẫu, secret heuristic, migration graph, packaging và liên kết |
| `backend` | Cài requirements có hash, `pip check`, Ruff lint/format, audit dependency ứng dụng và công cụ audit |
| `web` × `frontend`, `landingpage` | Kiểm tra npm đã khóa, `npm ci --ignore-scripts`, audit dependency/signature, format, lint, build |

Workflow hiện chạy trên `pull_request`, push vào `main/master` và
`workflow_dispatch`. Push feature branch chưa có PR không tự kích hoạt CI này.
Nếu yêu cầu thay đổi trigger, sửa rõ phạm vi nhánh/tag và nêu hành vi mới;
không thêm deploy hoặc tạo PR/issue trên mọi push chỉ vì sửa CI.

Khi viết workflow:

- Giữ tên job/check ổn định nếu được branch protection tham chiếu. Không bỏ
  kiểm tra hoặc dùng `continue-on-error` để che lỗi bắt buộc. Không thêm path
  filter làm check bắt buộc bị treo mà chưa có thiết kế check tổng hợp phù hợp.
- Mặc định `permissions: contents: read`; cấp quyền ghi ở job thực sự cần.
  Pin action bằng SHA đầy đủ đã xác minh từ upstream và giữ chú thích phiên bản.
  Checkout cho CI dùng `persist-credentials: false`; cache theo lockfile.
- Dùng `pull_request` cho kiểm tra code PR. Không checkout/chạy code PR không
  tin cậy dưới `pull_request_target` hoặc workflow có quyền ghi/production secret.
  Truyền title/body/branch do bên ngoài cung cấp qua biến môi trường hoặc input
  có xử lý phù hợp, không nội suy trực tiếp vào shell.
- Đặt timeout cho job. Với CI tốn tài nguyên, cân nhắc concurrency theo workflow
  và PR/ref để hủy run cũ; không hủy ngang migration/deploy đang chạy.
- Tránh cài dependency không khóa hoặc `audit fix`. Không tải `.env`, backup,
  database, credential hoặc toàn workspace lên artifact.
- Kiểm tra YAML và `actionlint` nếu có; nếu thiếu thì ghi rõ giới hạn xác minh.
  Chạy lệnh CI bị ảnh hưởng trong môi trường local phù hợp; lint workflow không
  chứng minh workflow đã chạy thành công trên GitHub.

## CD và triển khai

Đích triển khai landingpage là shared hosting Vietnix qua Git Version Control;
thực hiện theo [quy trình riêng](references/marketing-vietnix.md). Repo hiện có
CI source/build; hướng dẫn agent chưa phải workflow đồng bộ hoặc deploy đang chạy.
Khi được giao nối CD thực tế, kiểm tra cấu hình workflow/hosting hiện có trước.
Với backend/PMS, đọc [loha-release](../loha-release/SKILL.md) và
[runbook](../../../docs/runbooks/operations-and-restore.md), xác minh nền tảng,
registry, môi trường, branch/tag và cơ chế xác thực. Không suy ra backend Flask,
PostgreSQL hoặc worker cũng được chạy trên shared hosting của landingpage.

Build/kiểm tra đúng commit, định danh artifact bằng commit SHA hoặc image digest,
và chỉ deploy khi toàn bộ check yêu cầu của phiên bản đó đạt. Với
`workflow_run`, ràng buộc workflow nguồn, conclusion, event, repo, nhánh và SHA;
không lấy artifact PR không tin cậy vào job có secret. Staging/production dùng
GitHub environment riêng, secret runtime và concurrency theo môi trường; xác
minh protection rules thực tế, không coi khai báo `environment` là đã bật duyệt.

Thiếu nền tảng hoặc cấu hình quan trọng thì hoàn thiện thiết kế và phần CI/build
độc lập, hỏi thông tin còn thiếu; không tạo job deploy giả báo thành công. Với
backend, dùng context `backend/`, runtime không root và migration một lần bằng
migrator riêng, ngoài Docker build/Gunicorn startup. Sau deploy kiểm tra readiness,
worker và smoke theo skill release. Chuẩn bị rollback theo tương thích schema;
không tự downgrade hoặc restore production.

## Chuẩn bị và thực hiện push

1. Nếu cần PR và đang ở default branch, tạo nhánh có tên theo tác vụ, ví dụ
   `ci/…`, `fix/…`, `feat/…` hoặc `docs/…`; tái sử dụng nhánh phù hợp đã có.
   Fetch remote khi có quyền truy cập, xem diff/commit so với base mới nhất.
2. Kiểm tra diff, file định stage, `git diff --check` và chạy từ gốc repo:
   `python .agents/skills/loha-release/scripts/release_check.py`.
   Nếu marketing nguồn hoặc dependency công khai của nó thay đổi, áp dụng
   [quy trình đồng bộ](references/marketing-vietnix.md); kiểm tra cả hai app,
   xác định commit đã đồng bộ và không deploy bản landingpage cũ từ cùng push.
   Chạy thêm kiểm tra bị ảnh hưởng theo CI/README. Checker có `SKIP` về staging
   không phải đã nghiệm thu release; không gắn nhãn CI xanh từ kết quả local.
3. Khi được giao commit/push, stage file cụ thể và kiểm tra staged diff trước
   commit. Không dùng `git add .` khi có thay đổi ngoài tác vụ. Ghi commit SHA
   và push nhánh đích rõ ràng với upstream nếu cần. Không force-push, sửa lịch
   sử hoặc push thẳng default branch nếu chưa nằm trong yêu cầu.
4. Sau push, xác minh remote ref trùng SHA dự kiến. Chọn đúng workflow run
   bằng repo, event, branch và commit, không lấy run xanh gần nhất bất kỳ.
   Nếu trigger không khớp hoặc chưa có run, báo nguyên nhân/trạng thái chờ.
   Không tự dispatch workflow có khả năng deploy khi chỉ được giao kiểm tra CI.
   Khi tác vụ gồm deploy marketing/Vietnix, theo dõi tiếp đồng bộ → build →
   cập nhật Git Version Control → deploy → kiểm tra website, trong phạm vi đã giao.

## Pull request

Xác định default/base branch từ repo và tìm PR hiện có theo head/base trước khi
tạo để tránh trùng. Dùng [mẫu PR](../../../.github/PULL_REQUEST_TEMPLATE.md):
mô tả vấn đề và hành vi sau sửa, phạm vi, kiểm tra thực tế, ảnh hưởng migration/
triển khai khi có và issue liên quan. Chỉ dùng `Closes #…` khi PR giải quyết
đầy đủ issue; nếu chỉ liên quan thì ghi `Refs #…`.

Hoàn thiện title/body trước khi công bố. Khi tạo bằng CLI, chỉ định `--repo`,
`--base`, `--head`, `--title`, `--body-file`; dùng file UTF-8 tạm để giữ đúng
newline và tránh shell thực thi nội dung. Với connector, dùng trường body có
cấu trúc. Không dùng `--fill` thay nội dung review; `gh pr create --dry-run` có
thể push nên không dùng như kiểm tra chỉ đọc. Dùng draft khi còn thiếu kiểm tra
bắt buộc hoặc người dùng yêu cầu; PR sẵn sàng review khi bằng chứng đã đủ.

Sau khi tạo/cập nhật, xác minh URL, base/head và `headRefOid`. Theo dõi check
của head hiện tại; CI `pull_request` mặc định checkout merge ref nên ghi rõ
SHA head và SHA checkout của run khi khác nhau. Nếu head đổi trong lúc chờ,
đánh giá lại check cho head mới. Đọc log job thất bại, sửa lỗi thuộc tác vụ và
kiểm tra lại; chỉ rerun lỗi hạ tầng tạm thời có căn cứ, không lặp vô hạn hoặc
tắt check để vượt lỗi. Khi bị chặn bởi lỗi độc lập, báo bằng chứng và phần cần
xử lý. Không merge hoặc bật auto-merge từ yêu cầu tạo PR.

## Issue

Tìm issue/PR liên quan, kể cả issue đã đóng, trước khi tạo; đọc kết quả để phân
biệt lỗi mới với việc đã xử lý. Dùng mẫu trong
[ISSUE_TEMPLATE](../../../.github/ISSUE_TEMPLATE): bug report, feature request
hoặc CI/CD failure. Issue CLI/API cần tự điền nội dung tương đương form.

- Bug: bước tái hiện, mong đợi/thực tế, app/môi trường/phiên bản và bằng chứng
  đã loại bỏ dữ liệu khách hàng.
- Feature: vấn đề người dùng, phạm vi, tiêu chí nghiệm thu và ảnh hưởng release.
- CI/CD: workflow/job/step, event/branch/SHA, URL run, lỗi và cách tái hiện,
  tác động và điều kiện hoàn tất. Phân biệt lỗi code, audit, hạ tầng và quyền.

Dùng `--body-file` khi tạo/cập nhật bằng CLI. Chỉ gắn label, assignee hoặc
milestone đã tồn tại và phù hợp yêu cầu; không tự tạo taxonomy hoặc tag người
khác. Nếu lệnh ghi lỗi sau khi gửi request, kiểm tra trạng thái GitHub trước
khi thử lại để tránh tạo trùng. Không đóng issue từ kết quả local đơn thuần.

## Kết quả và tài liệu tra cứu

Báo file thay đổi, nhánh/SHA, lệnh kiểm tra và kết quả, URL PR/issue/run đã tạo
hoặc cập nhật, trạng thái CI của phiên bản tương ứng và việc còn chặn. Phân biệt
chuẩn bị local, đã push, CI đã đạt và đã deploy bằng bằng chứng tương ứng.

Khi cần kiểm tra cú pháp hoặc hành vi GitHub hiện hành, tra tài liệu chính thức:
[workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows),
[Actions security](https://docs.github.com/en/actions/reference/security/secure-use),
[deployments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/control-deployments),
[PR CLI](https://cli.github.com/manual/gh_pr_create),
[run CLI](https://cli.github.com/manual/gh_run_list) và
[issue forms](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/syntax-for-issue-forms).
