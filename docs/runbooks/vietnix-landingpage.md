# Hướng dẫn deploy landingpage lên shared hosting Vietnix

Hướng dẫn này dành cho deploy thủ công, không cần thiết lập CI/CD. Website là
ứng dụng Vite/React trong `landingpage/`, phục vụ ở gốc domain. Backend Flask,
PostgreSQL và worker triển khai riêng theo
[runbook vận hành](operations-and-restore.md).

Chọn một trong hai cách:

| Cách | Thực hiện | Yêu cầu trên hosting |
| --- | --- | --- |
| A — Build local, upload file tĩnh | Build trên máy cá nhân, upload bằng File Manager | Phục vụ static và SPA fallback; không cần Node/npm |
| B — Git Version Control | Hosting kéo `main` từ GitHub, chạy `.cpanel.yml` khi bấm deploy | Shell, Node/npm phù hợp và cấu hình Document Root |

Nếu gói hosting chưa xác nhận có Node/npm, dùng cách A. Không cần cung cấp tài
khoản hoặc đường dẫn hosting cho agent để làm theo hướng dẫn; tự xem Document
Root tại **cPanel → Domains**. Ví dụ URL trong tài liệu là placeholder, cần
thay bằng domain thực tế.

## Chuẩn bị URL PMS và API

Landingpage là file tĩnh; API không chạy trên File Manager. Xác định URL PMS và
backend đã triển khai. Khi khác domain, ví dụ website `https://www.example.com`,
PMS `https://pms.example.com`, API `https://api.example.com`, cần đặt:

```dotenv
VITE_PMS_URL=https://pms.example.com
VITE_API_BASE_URL=https://api.example.com
```

Đặt trước khi build vì Vite nhúng giá trị vào JavaScript. Không điền key, token,
mật khẩu hoặc URL database vào `VITE_*`. Để trống API base chỉ khi `/api` trên
domain website thật sự được reverse proxy về backend; Vite dev proxy không tồn
tại trong bản static. Backend cần cho phép đúng origin HTTPS của website và
được nghiệm thu API công khai, không dùng CORS wildcard để xử lý lỗi tạm thời.

## Cách A — Build trên máy cá nhân rồi upload bằng File Manager

### 1. Build landingpage

Từ thư mục repo trên Windows, mở PowerShell. Cần Node >=22.12.0; phiên bản CI
đang dùng là 24.18.0. Các lệnh dưới dùng npm 11.16.0 đúng khai báo dự án, không
cài npm toàn cục:

```powershell
cd landingpage
node --version
if (-not (Test-Path -LiteralPath .env.production.local)) {
  Copy-Item -LiteralPath .env.example -Destination .env.production.local
}
```

Sửa `.env.production.local` bằng các URL công khai đã xác định ở trên. File
được Git ignore. Tiếp tục tại `landingpage/`:

```powershell
npx.cmd --yes --package npm@11.16.0 npm ci --ignore-scripts
npx.cmd --yes --package npm@11.16.0 npm audit --package-lock-only --audit-level=high
npx.cmd --yes --package npm@11.16.0 npm run format:check
npx.cmd --yes --package npm@11.16.0 npm run lint
npx.cmd --yes --package npm@11.16.0 npm run build
```

Chỉ upload khi các kiểm tra bắt buộc và build thành công. Nếu format lỗi, chạy
`npx.cmd --yes --package npm@11.16.0 npm run format`, xem diff rồi kiểm tra lại.
Nếu build lỗi import, sửa source/import còn thiếu; không upload `dist/` cũ từ
lần build trước. Tác vụ này chỉ build `landingpage/`, không build `frontend/`.

Kết quả ở `landingpage/dist/`, có `index.html`, `landing-assets/`, favicon,
trang lỗi và `.htaccess` được Vite copy từ `public/`.

### 2. Nén nội dung dist

Có thể nén bằng công cụ ZIP của máy, nhưng phải bao gồm `.htaccess` và lấy
**nội dung bên trong** `dist/`, tránh tạo thêm tầng `dist` trong Document Root.
Hoặc chạy tiếp trong PowerShell tại `landingpage/`:

```powershell
Add-Type -AssemblyName System.IO.Compression.FileSystem
$webBuild = (Resolve-Path -LiteralPath .\dist).Path
$webOutput = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path '..\output'))
New-Item -ItemType Directory -Path $webOutput -Force | Out-Null
$webArchive = Join-Path $webOutput 'landingpage-upload.zip'
if (Test-Path -LiteralPath $webArchive) {
  Remove-Item -LiteralPath $webArchive
}
[System.IO.Compression.ZipFile]::CreateFromDirectory($webBuild, $webArchive)
```

ZIP nằm ở `output/landingpage-upload.zip` từ gốc repo, là output được Git ignore.
Không upload `.env.production.local`, source backend, `node_modules`, toàn repo
hoặc `.git`. File tĩnh đã build là phần cần cho website.

### 3. Upload lên Vietnix

1. Trong **cPanel → Domains**, xem Document Root của đúng domain landingpage.
2. Vào **File Manager**, bật **Settings → Show Hidden Files** để thấy `.htaccess`.
3. Sao lưu website và `.htaccess` hiện tại nếu domain đang phục vụ nội dung.
4. Với domain mới/trống, upload ZIP vào Document Root và chọn **Extract** tại
   chính thư mục đó. Website phải có cấu trúc như bên dưới, không có tầng `dist`.
5. Với website đang chạy, giải nén ở thư mục tạm ngoài Document Root trước.
   Copy `landing-assets/` và các file tĩnh khác, hợp nhất `.htaccess` nếu cần,
   rồi thay `index.html` sau cùng. Giữ asset cũ trong lúc kiểm tra bản mới.
6. Gỡ ZIP khỏi thư mục web sau khi giải nén xong. Giữ bản sao phục hồi ngoài web.

```text
Document Root/
├── index.html
├── .htaccess
├── favicon.svg
├── 404.html
├── 50x.html
└── landing-assets/
    ├── ...js
    ├── ...css
    └── ...font files
```

### 4. SPA fallback và kiểm tra

File `landingpage/public/.htaccess` được đưa vào build để Apache/LiteSpeed trả
`index.html` cho route SPA như `/pricing`. Không ghi đè `.htaccess` có quy tắc
riêng của hosting mà chưa hợp nhất. File/thư mục tồn tại, `/api` và
`/landing-assets` phải được giữ ngoài rule fallback.

Mở domain bằng HTTPS, thử tải mới và refresh trực tiếp `/`, `/pricing`,
`/contact`, `/blog`; kiểm tra CSS/font, mobile, chuyển ngôn ngữ và link PMS.
Kiểm tra tab Network của trình duyệt khi tải bảng giá/gửi liên hệ. Nếu API
trả HTML hoặc 404, kiểm tra URL API/proxy; không sửa fallback để trả HTML cho API.
Nếu link đăng nhập trỏ sai domain, sửa `VITE_PMS_URL`, build và upload lại.

Cách A không dùng nút **Deploy HEAD Commit**, nên không phụ thuộc trạng thái
working tree của repo cPanel. Nếu muốn dùng Git Version Control, làm cách B;
việc upload ZIP không tự cấu hình luồng Git.

## Cách B — Git Version Control kéo main từ GitHub

Vietnix kéo nhánh `main` từ GitHub. `.cpanel.yml` ở gốc repo gọi
`scripts/deploy-landingpage.sh`, rồi script Node kiểm tra checkout, cài dependency
đã khóa, audit, format/lint, build và đưa file tĩnh vào Document Root.

### 1. Cấu hình hosting một lần

Trong cPanel, xác minh Document Root của domain tại mục Domains và đường dẫn
checkout tại Git Version Control. Hai thư mục phải tách nhau; Document Root
không chứa checkout và không nằm trong checkout. Xác minh Node >=22.12.0 và
npm đúng `packageManager` trong `landingpage/package.json` (hiện là 11.16.0).
Nếu hosting không có runtime/shell phù hợp, recipe build tại hosting chưa dùng
được; cần thống nhất cách nhận artifact build từ CI, không copy source Vite
trực tiếp ra website.

Từ Terminal hosting, tại gốc checkout, sao chép cấu hình mẫu ra ngoài Git:

```sh
mkdir -p "$HOME/.config/pms-release"
cp -n deploy/vietnix/landingpage.env.example "$HOME/.config/pms-release/landingpage.env"
chmod 600 "$HOME/.config/pms-release/landingpage.env"
```

Điền `LANDINGPAGE_DOCUMENT_ROOT` bằng đường dẫn thật, đặt trong dấu nháy nếu có
khoảng trắng. Nếu PATH của cPanel thiếu Node/npm, điền đường dẫn tuyệt đối vào
`LANDINGPAGE_NODE_BIN` và `LANDINGPAGE_NPM_BIN`; biến npm cũng chấp nhận đường
dẫn tới `npm-cli.js` của bản npm đã khóa. Không sửa file mẫu đã commit trên
hosting để điền cấu hình riêng.

Đặt `VITE_PMS_URL` và `VITE_API_BASE_URL` theo domain thật trước build. API cùng
origin cần reverse proxy thật; Vite dev proxy không chạy trên static hosting.
Cấu hình này được Bash đọc như file shell của tài khoản hosting; chỉ chứa các
giá trị do người vận hành quản lý. Không đưa credential vào `VITE_*`.

### 2. Xử lý “The system cannot deploy”

cPanel cần `.cpanel.yml` hợp lệ **đã được commit** ở gốc nhánh đang checkout,
nhánh Git và working tree sạch. Việc chỉ tạo file trên hosting chưa thỏa điều
kiện checked-in. Kiểm tra trong đúng checkout trên hosting:

```sh
git branch --show-current
git status --short --untracked-files=normal
git ls-files --error-unmatch .cpanel.yml
git log -1 --oneline
```

Nhánh phải là `main`; lệnh status không có output. Nếu có thay đổi, xem
`git diff` và `git diff --cached`, phân biệt sửa source cần giữ với file cấu
hình hoặc output tạo trên hosting. Lưu bản sao ra ngoài checkout trước khi xử
lý. Thay đổi source cần giữ phải được hợp nhất qua quy trình Git đã giao; cấu
hình hosting đặt ngoài repo. Chỉ bỏ thay đổi cụ thể sau khi đã xác nhận nội
dung có thể bỏ; không dùng `git reset --hard`, `git clean -fd` hay xóa cả repo
để làm sạch lỗi này. Không stash rồi quên phục hồi source cần giữ.

Commit/push recipe và script từ máy phát triển theo phạm vi đã được giao, rồi
trong cPanel chọn **Update from Remote** để kéo vào checkout `main`. Không tạo
commit riêng trên hosting làm lịch sử phân kỳ. Kiểm tra lại status và file
tracked; trạng thái sạch ở máy phát triển không chứng minh hosting cũng sạch.

### 3. Preflight và triển khai

```sh
/bin/bash scripts/deploy-landingpage.sh --check
```

Preflight chỉ kiểm tra cấu hình, nhánh, working tree, quyền thư mục và phiên
bản runtime; không cài dependency, build hoặc ghi vào website. Nó yêu cầu các
file recipe/script đã tracked và tree sạch, nên hãy chạy trên checkout đã có
commit hoàn chỉnh.

Sau khi check CI cần thiết của đúng phiên bản đã đạt, chọn **Deploy HEAD Commit**.
Recipe dừng khi install/audit/format/lint/build lỗi. Chỉ build output từ
`landingpage/dist/` được copy; không có lệnh xóa Document Root. File hosting
khác và asset cũ được giữ, `index.html` được thay sau khi copy xong asset.

Recipe tạo SPA fallback từ `landingpage/public/.htaccess`. Nếu hosting đã có
`.htaccess` riêng, recipe dừng để người vận hành hợp nhất rule hiện có với
fallback; không ghi đè cấu hình hosting. Giữ dòng nhận diện LOHA ở đầu sau khi
đã review các rule. API và asset không bị rewrite sang HTML của SPA. Nếu đã
quản lý `.htaccess` trên hosting, thay đổi sau này cần được hợp nhất riêng.

Hai thao tác **Update from Remote** và **Deploy HEAD Commit** là riêng biệt.
Luồng pull đã chọn không tự chạy chỉ vì có push GitHub hoặc có `.cpanel.yml`;
tự động hóa cần hook/API/cron được xác minh riêng.

Đối chiếu **Last Deployed SHA** với source commit trong log recipe. Kiểm tra
HTTPS, tải mới và refresh `/`, `/pricing`, `/contact`, `/blog`, file trong
`landing-assets`, link PMS và API công khai. Chưa có bằng chứng từ hosting thì
không báo deploy đã thành công. Giữ bản static trước để phục hồi khi cần;
không rollback database/backend từ tác vụ landingpage.

Tài liệu chính thức:
[cPanel deployment requirements](https://docs.cpanel.net/knowledge-base/web-services/guide-to-git-deployment/),
[pull deployment](https://docs.cpanel.net/knowledge-base/web-services/guide-to-git-set-up-deployment/),
[Git Version Control](https://docs.cpanel.net/cpanel/files/git-version-control/),
[File Manager](https://docs.cpanel.net/cpanel/files/file-manager/) và
[Domains](https://docs.cpanel.net/cpanel/domains/domains/).
