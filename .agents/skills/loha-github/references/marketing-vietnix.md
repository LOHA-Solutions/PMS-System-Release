# Đồng bộ marketing và triển khai Vietnix

Đọc tài liệu này khi thay đổi marketing nguồn, đồng bộ landingpage hoặc cấu hình
build/deploy website sau push GitHub. Phạm vi website công khai là `landingpage/`;
API Flask, PostgreSQL và worker vẫn theo
[runbook vận hành](../../../../docs/runbooks/operations-and-restore.md).

## Quy ước nguồn và đích

| Vai trò | Đường dẫn |
| --- | --- |
| Nguồn chính để sửa marketing | `frontend/src/apps/marketing/` |
| Bản marketing được cập nhật theo nguồn | `landingpage/src/apps/marketing/` |
| App để build website | `landingpage/` |
| Kết quả build để đưa lên hosting | `landingpage/dist/` |
| Đích triển khai | Shared hosting Vietnix, Git Version Control trên cPanel |
| Nhánh hosting sử dụng | `main` |
| Cách hosting nhận cập nhật | Kéo từ GitHub bằng Git Version Control |

Luồng yêu cầu là push có thay đổi marketing → đồng bộ landingpage → kiểm tra →
build landingpage → chuyển bản build qua Git Version Control → deploy → kiểm tra
website. Giữ cập nhật một chiều từ frontend sang landingpage; không lấy bản đích
ghi ngược lên nguồn. Nếu agent chuẩn bị cả hai trước push thì đưa chúng vào cùng
commit để giảm độ trễ, nhưng vẫn kiểm tra tính đồng bộ của phiên bản sau push.

Đây là hướng dẫn cho agent. Chỉ xác nhận luồng tự động đã hoạt động khi có workflow
và cấu hình hosting thật cùng bằng chứng run/deploy; việc sửa tài liệu không tự
tạo scheduler, hook hoặc kết nối với Vietnix.

## Phát hiện và đồng bộ thay đổi

Xem các commit thực tế của push so với commit trước push, gồm add/modify/rename/
delete; không chỉ so với `HEAD^` vì một push có thể chứa nhiều commit. Với PR,
dùng merge-base của base/head. Đọc thêm staged/unstaged/untracked thuộc tác vụ
khi chuẩn bị commit, tránh bỏ sót file mới hoặc thay đổi của người dùng.

Đồng bộ cả JSX, CSS, layout và asset liên quan. Với rename/delete, cập nhật file
đích tương ứng, import và route; chỉ xóa file đích do quy trình đồng bộ quản lý.
Giữ thay đổi riêng của landingpage phục vụ hosting, router, URL công khai và API
adapter. Nếu hai phía cùng sửa chức năng, đọc diff và hợp nhất theo nguồn chính,
không ghi đè hàng loạt rồi bỏ mất cấu hình hoạt động của landingpage.

Tính cả dependency công khai mà marketing dùng: component dùng chung, i18n,
pricing config, validation, phone, plan pricing và API công khai. Khi các phần
này đổi, xem lại đồng bộ/build dù JSX trong thư mục marketing không đổi. Chỉ
chuyển phần cần cho website; không sao chép toàn bộ PMS, màn hình quản trị,
session, credential hoặc database sang landingpage.

Hai bản không bắt buộc giống từng byte: Prettier của frontend không dùng dấu
chấm phẩy và có `printWidth: 100`, còn landingpage dùng cấu hình riêng. Giữ nội
dung/hành vi marketing tương ứng rồi format theo app đích. Nếu viết helper tự
động, ghi rõ mapping/adaptation được quản lý, xử lý thêm/sửa/xóa/đổi tên, cung
cấp chế độ check chỉ đọc và chạy lại không tạo diff mới.

Các điểm đã thấy khi thiết lập quy ước, cần kiểm tra lại trên source hiện tại:

- `Contact.jsx` và `Pricing.jsx` nhập `../pms/data/api`; bản landingpage cần API
  adapter công khai có thật hoặc import được chuyển đúng, không giữ đường dẫn
  tới phần PMS không tồn tại.
- Một số import validation/phone/plan pricing của landingpage chưa có file đích.
  Xác minh toàn bộ import graph; không coi copy JSX thành công là build đã đạt.
- Landingpage dùng [pmsUrl](../../../../landingpage/src/shared/config/urls.js)
  và `VITE_PMS_URL` để sang ứng dụng PMS khi khác domain. Link `/id/login` qua
  router landingpage có thể thành 404; dùng điều hướng sang PMS đúng origin,
  giữ điều hướng nội bộ cho `/`, `/pricing`, `/contact`, `/blog`.

Khi triển khai tự đồng bộ sau push, giới hạn ref được phép ghi và file được sửa.
Nếu dùng bot commit/PR, tránh vòng lặp bằng cách chỉ phản ứng với thay đổi nguồn;
không bỏ qua branch protection hoặc tự force-push. Commit do `GITHUB_TOKEN` tạo
thường không kích hoạt workflow push tiếp theo: phải kiểm tra/build tree đã đồng
bộ trong cùng luồng, hoặc dùng cơ chế trigger được cấu hình rõ. Không giả định sẽ
có CI lần hai. Nhánh PR/fork chỉ kiểm tra, không được nhận secret hoặc deploy.

## Kiểm tra và build

Sau đồng bộ, chạy format check, lint và build trong cả `frontend/` và
`landingpage/` bằng runtime và npm đã khai báo trong CI/manifest. Dùng
`npm ci --ignore-scripts` với lockfile; format bản đích trước khi kiểm tra.
Chạy release checker từ gốc repo, nhưng không dùng kết quả checker làm bằng
chứng hai bản đã đồng bộ hoặc import/runtime đã đúng.

Build trong GitHub Actions để kiểm tra đúng phiên bản sau đồng bộ. Người dùng
đã chọn Vietnix kéo source nhánh `main` từ GitHub: recipe triển khai trên hosting
cần cài dependency theo lockfile và build trong `landingpage/` trước khi đưa
`dist/` ra Document Root. Xác minh shell, đường dẫn và phiên bản Node/npm cùng
tài nguyên gói hosting trước khi viết lệnh có thể chạy thật; cPanel không tự
build Vite chỉ vì có Git Version Control.

Nếu hosting không có runtime phù hợp, báo phần build/deploy bị chặn và đề xuất
cách cấp artifact để thống nhất, chẳng hạn repo deploy riêng có nhánh `main`
chứa file đã build. Không tự chuyển nhánh hosting đã chọn, commit `dist/` vào
source `main` hoặc đổi `.gitignore` toàn repo. Chưa có phương án nhận artifact
được cấu hình thì không tuyên bố build trên CI đã đủ để hosting cập nhật website.

Đặt các URL công khai `VITE_API_BASE_URL` và `VITE_PMS_URL` trước build theo
[env mẫu](../../../../landingpage/.env.example). Chúng đi vào JavaScript công khai.
Vite dev proxy không tồn tại khi phục vụ file tĩnh: cần API khác origin đã cấu
hình CORS/cookie phù hợp hoặc reverse proxy thật được hosting hỗ trợ.

Ghi source SHA, commit chứa bản đồng bộ nếu có và mã bản build. Chỉ publish sau
khi các check yêu cầu của đúng phiên bản đó đạt; không dùng artifact cũ hoặc
build của PR/fork vào deploy production. Tuần tự hóa publish/deploy và kiểm tra
ref mới nhất để run cũ không ghi đè bản mới.

## Git Version Control của Vietnix

Repo có [.cpanel.yml](../../../../.cpanel.yml) gọi recipe build/deploy landingpage.
Đọc [runbook Vietnix](../../../../docs/runbooks/vietnix-landingpage.md) khi cấu hình
hosting hoặc gặp “The system cannot deploy”. File recipe phải đã commit ở gốc
checkout `main` của hosting và tree trên hosting phải sạch, không chỉ tree local.
Cấu hình đích/runtime nằm ngoài checkout; không sửa file tracked trên hosting
để điền Document Root. Không tự reset/clean hoặc bỏ thay đổi chưa commit.

Khi được yêu cầu file Markdown hướng dẫn deploy thủ công, dùng runbook này:
cách A build local và upload qua File Manager, cách B Git Version Control với
runtime hosting phù hợp. Viết hướng dẫn có chỗ điền domain/Document Root để
người vận hành tự cấu hình; không chặn việc tạo tài liệu vì thiếu quyền truy cập
hosting. Phân biệt hướng dẫn thủ công với việc đã nối CI/CD hoặc đã deploy.

Nhánh `main` và cách kéo từ GitHub đã được xác nhận, không hỏi lại hoặc tự thay
đổi. Trước khi viết cấu hình có thể triển khai, xác định domain, Document Root
thực, đường dẫn repo cPanel, URL PMS/API và runtime build trên hosting. Hỏi đúng
phần còn thiếu; tiếp tục các việc local độc lập. Không tự chọn
`/home/user/public_html`, tên tài khoản, endpoint hoặc secret để deploy thật.

Giữ source `main` có lịch sử fast-forward để cPanel pull được; không ghi đè
nhánh bằng orphan commit/force-push ở mỗi lần build. `.cpanel.yml` nằm ở gốc repo
được Git Version Control quản lý và được commit cùng cấu hình triển khai khi
đích/runtime đã xác minh. Recipe phải dừng ngay nếu cài dependency hoặc build
lỗi, tránh copy artifact cũ trong `dist/` ra website.

Đặt repo cPanel ngoài Document Root. `.cpanel.yml` chỉ đưa nội dung `landingpage/dist/`
vừa build thành công vào Document Root xác minh được; không copy cả repository hoặc đưa
`.git`, source backend, recipe triển khai hay secret lên website. Kiểm tra
thư mục đích trước khi thao tác, giữ `.well-known` và nội dung khác của hosting.
Nếu có website đang chạy, tránh xóa asset cũ trước khi bản mới sẵn sàng; ghi
phiên bản để đối chiếu và giữ bản trước cho rollback.

Thực hiện cách kết nối đã chọn: cấu hình Git Version Control kéo `main` từ
GitHub, `Update from Remote`, đối chiếu HEAD với phiên bản đã đồng bộ và đạt CI,
rồi `Deploy HEAD Commit` chạy recipe build/copy. Hai nút là hai bước riêng.
Để tự chạy sau push, cần cơ chế cập nhật/deploy qua API, hook hoặc tác vụ đã
xác minh trên hosting; có `.cpanel.yml` và push GitHub chưa đủ làm chúng tự chạy.
Không thay luồng này bằng push SSH hay FTP khi người dùng chưa đổi lựa chọn.
Với repo private, xác minh quyền đọc GitHub của hosting và host key, giữ
credential trong secret store thay vì clone URL hoặc source công khai.

Thiếu khả năng tự động thì báo rõ bước nào đang thủ công. Thiếu cấu hình hay
quyền truy cập hosting không được báo đã deploy. Khi đã được giao build/deploy
và có đủ cấu hình, thực hiện trong phạm vi đó, không hỏi lại quyền từng bước.

## Xác nhận kết quả

Đối chiếu source/build/deployed SHA, trạng thái Git Version Control và website
HTTPS thực tế. Mở trực tiếp và refresh `/`, `/pricing`, `/contact`, `/blog`;
kiểm tra asset trong `landing-assets`, mobile, ngôn ngữ, form liên hệ/bảng giá
qua API và link sang PMS. Với Apache/LiteSpeed, xác minh SPA fallback thực tế;
không rewrite API, file hoặc thư mục tồn tại thành `index.html`.

Nếu smoke lỗi, dừng rollout tiếp và phục hồi bản static đã biết hoạt động theo
cấu hình đã giao. Không rollback backend/database từ lỗi deploy landingpage.
Báo phần đồng bộ, lệnh build/check + kết quả, nhánh/SHA, URL run, bằng chứng
deploy và phần còn thủ công/chưa được xác minh.

Tra cứu khi nối workflow/hosting thật:
[Vietnix Git Version Control](https://vietnix.vn/git-version-control-tren-cpanel/),
[cPanel Git Version Control](https://docs.cpanel.net/cpanel/files/git-version-control/),
[trigger từ GITHUB_TOKEN](https://docs.github.com/en/actions/how-tos/writing-workflows/choosing-when-your-workflow-runs/triggering-a-workflow).
