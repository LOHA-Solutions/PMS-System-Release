import { tr as labelUi } from '../../../shared/i18n/useI18n.js'
import { formatDate, parseIsoDate } from '../../../shared/lib/date.js'
import { money } from '../data/model.js'

export const channelJobStatuses = {
  queued: 'Đang chờ',
  processing: 'Đang xử lý',
  succeeded: 'Thành công',
  needs_review: 'Cần xử lý',
  failed: 'Cần kiểm tra',
}

const invalidRevision =
  'Dữ liệu cập nhật đặt phòng chưa hợp lệ. Đối chiếu ngày lưu trú và thông tin đặt phòng trên Channex.'

const errors = {
  invalid_booking_revision: invalidRevision,
  invalid_dates: invalidRevision,
  invalid_amount: invalidRevision,
  invalid_booking_occupancy:
    'Số khách chưa hợp lệ hoặc vượt sức chứa. Đối chiếu số người lớn, trẻ em và sức chứa loại phòng.',
  channel_room_type_inactive:
    'Loại phòng PMS đã tạm ngưng. Kiểm tra loại phòng và ghép nối trước khi xử lý lại.',
  channel_room_inactive:
    'Loại phòng chưa có phòng vật lý đang hoạt động. Kiểm tra trạng thái phòng trước khi xử lý lại.',
  booking_rates_incomplete:
    'Thiếu giá cho một hoặc nhiều đêm. Đối chiếu giá của toàn bộ kỳ lưu trú trên Channex.',
  booking_amount_mismatch:
    'Tổng tiền chưa khớp với giá các đêm. Đối soát số tiền trên Channex trước khi xử lý lại.',
  unsupported_booking:
    'Đặt phòng có cấu trúc LOHA chưa tự nhập được. Nhập booking PMS bằng tay theo thông tin trên kênh rồi đối soát.',
  unsupported_booking_currency:
    'LOHA chưa hỗ trợ tiền tệ của đặt phòng này. Nhập booking PMS theo tiền tệ khách sạn đã quy đổi rồi đối soát.',
  revision_order_conflict:
    'Hai cập nhật OTA trùng thời điểm nên chưa rõ bản nào mới nhất. Kiểm tra trên kênh rồi đối soát với booking PMS.',
  channel_mapping_pause_pending:
    'Trạng thái đóng bán đã thay đổi. Tải lại kết nối để kiểm tra ghép nối.',
  credentials_unavailable:
    'Chưa có khóa xác thực Channex. Nhờ quản trị viên kiểm tra cấu hình kết nối.',
  credential_storage_unavailable:
    'Hệ thống chưa bật lưu khóa an toàn. Nhờ quản trị viên kiểm tra cấu hình chung.',
  channel_api_key_required: 'Chưa có khóa API. Nhập khóa tại trang kết nối Channex.',
  webhook_registration_unavailable:
    'Hệ thống chưa bật địa chỉ nhận webhook. Đặt phòng vẫn được nhận theo lịch.',
  channel_webhook_list_too_large:
    'Channex có quá nhiều webhook. Nhờ quản trị viên kiểm tra trước khi đăng ký lại.',
  channel_webhook_ambiguous:
    'Có nhiều webhook trùng địa chỉ nhận. Nhờ quản trị viên kiểm tra trước khi thử lại.',
  provider_invalid_response: 'Channex trả về dữ liệu chưa hợp lệ. Vui lòng thử lại sau.',
  channel_inactive: 'Kết nối Channex đang tắt. Bật kết nối trước khi thử lại.',
  provider_unavailable: 'Tạm thời chưa liên lạc được với Channex. Vui lòng thử lại sau.',
  provider_rate_limited: 'Channex đang giới hạn số yêu cầu. Chờ ít phút trước khi thử lại.',
  provider_rejected:
    'Channex chưa chấp nhận dữ liệu. Kiểm tra mã khách sạn và liên kết phòng, gói giá.',
  invalid_remote_id: 'Mã liên kết Channex chưa hợp lệ. Kiểm tra lại thông tin kết nối.',
  exchange_rate_required:
    'Chưa có tỷ giá cho tiền tệ đặt phòng. Khai báo tỷ giá rồi thử lại tác vụ cập nhật.',
  channel_booking_not_found:
    'Chưa tìm thấy đặt phòng gốc trong LOHA. Cần đối soát trước khi xử lý thay đổi.',
  channel_cancellation_unverified:
    'Chưa xác minh được bản hủy với đặt phòng mới nhất trên Channex. Đối soát đúng khách sạn và trạng thái hủy trước khi thử lại; PMS chưa trả phòng hoặc xác nhận bản hủy.',
  booking_requires_review:
    'Đặt phòng đã có thay đổi hoặc giao dịch cần đối soát. Kiểm tra thủ công trước khi cập nhật.',
  booking_refund_required:
    'Tổng tiền mới trên OTA thấp hơn số khách sạn đã thu. Hoàn phần chênh lệch trong booking PMS rồi thử lại.',
  booking_commission_missing:
    'OTA đổi tổng tiền nhưng không gửi hoa hồng mới. Kiểm tra hoa hồng trên kênh rồi đối soát với booking PMS.',
  booking_commission_unsupported:
    'Hoa hồng OTA gửi về không hợp lệ hoặc lớn hơn tổng tiền. Kiểm tra trên kênh rồi đối soát với booking PMS.',
  booking_mapping_ambiguous:
    'Một gói giá Channex đang ghép với nhiều loại phòng PMS. Sửa ghép nối rồi thử lại.',
  period_closed:
    'Đặt phòng có đêm thuộc ngày đã chốt sổ nên LOHA không tự cập nhật. Nhập booking PMS từ ngày đang mở, hoặc ghi nhận khách không đến, rồi đối soát.',
  booking_unmapped:
    'Chưa ghép đúng loại phòng và gói giá của cập nhật. Kiểm tra ghép nối rồi thử lại.',
  room_unavailable:
    'Không đủ tồn phòng phù hợp cho toàn bộ kỳ lưu trú. Kiểm tra tồn phòng và liên hệ kênh bán trước khi xử lý lại.',
  channel_mapping_required:
    'Chưa có liên kết phòng đang bật. Hoàn tất liên kết trước khi cập nhật giá.',
  channel_mapping_invalid: 'Liên kết phòng hoặc gói giá chưa khớp với khách sạn trên Channex.',
  channel_rate_plan_unsupported:
    'Gói giá Channex chưa phù hợp. Kiểm tra kiểu giá theo phòng và tiền tệ.',
  channel_rate_invalid:
    'Có loại phòng hoặc ngày chưa có giá lớn hơn 0 nên đang đóng bán trên OTA; giá và phòng trống còn lại đã gửi. Nhập giá cơ bản hoặc giá theo ngày, LOHA sẽ gửi lại.',
  channel_rate_rejected:
    'Channex từ chối giá của một số đêm nên OTA còn giữ giá cũ và LOHA chưa tăng phòng trống các đêm đó; phần còn lại đã gửi. Kiểm tra giá tối thiểu và tối đa của khách sạn trên Channex rồi gửi lại.',
  channel_room_count_rejected:
    'Channex từ chối số phòng mới của một loại phòng nên phòng trống tăng thêm chưa lên OTA; phần còn lại đã gửi. Kiểm tra số phòng của loại phòng đó trên Channex rồi gửi lại.',
  channel_stock_rejected:
    'Channex từ chối số phòng trống của một số đêm nên OTA còn giữ số cũ; phần còn lại đã gửi. Kiểm tra số phòng của loại phòng đó trên Channex rồi gửi lại.',
  channel_rate_unverified:
    'Channex chưa trả về đúng giá vừa gửi nên LOHA chưa tăng phòng trống. Hệ thống tự gửi lại; nếu kéo dài, kiểm tra giá trên Channex.',
  channel_snapshot_changed:
    'Giá hoặc trạng thái bán vừa được sửa trong lúc gửi. Hệ thống tự gửi lại theo số mới.',
  channel_inventory_unverified:
    'Đã gửi phòng trống nhưng Channex chưa trả về đúng số vừa gửi. Hệ thống tự gửi lại; nếu kéo dài, đối chiếu phòng trống trên Channex.',
  channel_publish_interrupted:
    'Lượt gửi trước bị gián đoạn. Hệ thống tự gửi lại đủ khoảng ngày của yêu cầu này.',
  channel_job_interrupted: 'Lượt xử lý trước bị gián đoạn. Hệ thống tự thực hiện lại yêu cầu này.',
  channel_internal_error:
    'LOHA gặp lỗi khi xử lý yêu cầu này. Đặt phòng, giá và phòng trống được tự thử lại; nếu lỗi kéo dài, nhờ quản trị viên kiểm tra nhật ký hệ thống.',
  channel_stock_settling:
    'Channex đang tự điều chỉnh phòng trống cho đặt phòng OTA vừa đến. LOHA sẽ so lại sau ít giây.',
  channel_queue_paused:
    'Tác vụ đang tạm dừng theo chính sách quản trị. Dữ liệu đang chờ vẫn được giữ lại.',
  channel_ari_pacing:
    'Chưa đến lượt gửi giá và phòng trống tiếp theo. Chờ đến thời điểm được phép rồi gửi lại.',
  channel_job_not_ready:
    'Chưa đủ điều kiện thực hiện lượt gửi này. Kiểm tra ghép nối, đối soát tồn phòng và lịch sử trước khi gửi lại.',
  channel_bookings_pending:
    'Còn đặt phòng OTA chưa tải xong hoặc chưa rõ ngày ở, nên LOHA chỉ giảm phòng trống, chưa tăng. Hệ thống tự gửi tiếp sau khi các đặt phòng đó được xử lý.',
  booking_financial_extras_unsupported:
    'Đặt phòng có thuế hoặc khoản thu chưa được hỗ trợ. Đối soát số tiền với Channex trước khi xử lý lại.',
  channel_inventory_inconsistent:
    'Số phòng trống chưa khớp với đặt phòng. Cần đối soát trước khi đồng bộ.',
  channel_inventory_unreconciled:
    'Đối chiếu đặt phòng cũ và tồn phòng, rồi xác nhận trước khi gửi giá và phòng trống.',
  channel_inventory_publishing: 'Đang gửi giá hoặc tồn phòng. Chờ lượt gửi hoàn tất rồi thử lại.',
  channel_onboarding_busy:
    'Đặt phòng đang xử lý hoặc còn cần đối soát. Kiểm tra lịch sử rồi tải lại trước khi xác nhận.',
  channel_onboarding_changed:
    'Dữ liệu đối chiếu đã thay đổi. Tải lại, kiểm tra đặt phòng và tồn phòng rồi xác nhận lại.',
  channel_load_unsupported:
    'Kênh này chưa hỗ trợ yêu cầu tải đặt phòng cũ. Nhập và đối chiếu các đặt phòng tương lai thủ công.',
  channel_load_unavailable:
    'Chưa thể yêu cầu tải đặt phòng cũ. Kiểm tra kết nối và kênh bán phòng rồi thử lại.',
  channel_load_interrupted:
    'Yêu cầu tải đặt phòng cũ bị gián đoạn và có thể đã đến OTA. Kiểm tra lịch sử và đặt phòng trên OTA trước khi thử lại thủ công.',
  channel_configuration_changed:
    'Cấu hình kết nối đã thay đổi. Tải lại, kiểm tra ghép nối và đối chiếu đặt phòng trước khi thử lại.',
  channel_actor_revoked:
    'Người tạo yêu cầu không còn quyền đồng bộ. Chủ khách sạn có thể gửi lại yêu cầu.',
  channel_queue_full:
    'Hàng đợi đồng bộ đang đầy. Hệ thống tự xử lý tiếp khi các yêu cầu trước hoàn tất.',
  channel_database_conflict:
    'Dữ liệu vừa được thao tác khác thay đổi trong lúc xử lý. Thử lại yêu cầu này.',
  channel_job_changed:
    'Yêu cầu này vừa được xử lý ở lượt khác. Tải lại lịch sử để xem kết quả mới nhất.',
  channel_commit_required:
    'LOHA chưa lưu đặt phòng này nên chưa xác nhận với Channex. Xử lý cập nhật đặt phòng trước rồi thử lại.',
  channel_catalog_too_large:
    'Khách sạn có quá nhiều loại phòng hoặc gói giá trên Channex. Nhờ quản trị viên kiểm tra.',
  provider_response_too_large:
    'Channex trả về quá nhiều dữ liệu trong một lần đọc. Nhờ quản trị viên kiểm tra.',
  feature_disabled:
    'Gói dịch vụ hiện tại chưa gồm đồng bộ OTA. Liên hệ quản trị viên để bật tính năng.',
  tenant_suspended: 'Khách sạn đang tạm ngưng. Liên hệ quản trị viên để tiếp tục đồng bộ.',
  subscription_inactive:
    'Gói dịch vụ chưa hoạt động hoặc đã hết hạn. Cần gia hạn để tiếp tục đồng bộ.',
}

// Why Channex did not answer; the two texts are translated separately.
export function channelErrorMessage(code, failure) {
  const message = Object.hasOwn(errors, code)
    ? errors[code]
    : 'Yêu cầu chưa hoàn tất. Nhờ quản trị viên kiểm tra kết nối và dữ liệu tại Channex.'
  const cause = {
    timeout: `Channex không phản hồi trong ${failure?.timeoutSeconds} giây.`,
    dns: 'Không phân giải được tên miền Channex.',
    tls: 'Không thiết lập được kết nối TLS với Channex.',
    connection: 'Kết nối tới Channex bị ngắt hoặc bị từ chối.',
    transport: 'Không nhận được phản hồi hợp lệ qua kết nối mạng.',
  }[failure?.type]
  return cause ? `${labelUi(message)} ${labelUi(cause)}` : message
}

const incidentEvents = {
  sync_error: 'Lỗi đồng bộ lên kênh',
  sync_warning: 'Cảnh báo từ kênh',
  rate_error: 'Kênh từ chối giá',
}

const incidentTypes = {
  general_error:
    'Kênh báo lỗi chung khi nhận dữ liệu. Mở nhật ký kênh trên Channex để xem chi tiết.',
  disconnect_channel:
    'Kênh đã ngắt khỏi Channex: giá, phòng trống và đặt phòng không còn trao đổi. Kết nối lại rồi đối chiếu các đặt phòng mới.',
  disconnect_listing:
    'Một chỗ nghỉ trên Airbnb đã ngắt khỏi kênh. Kết nối lại chỗ nghỉ để tiếp tục đồng bộ.',
  deactivate_channel:
    'Kênh vừa bị tắt nên không còn nhận giá và phòng trống từ LOHA. Bật lại kênh khi muốn tiếp tục bán.',
  channel_removal_warning:
    'Channex sắp tự xóa kênh này vì đang tắt. Bật lại kênh trước ngày xóa nếu vẫn dùng.',
  property_removal_warning:
    'Channex sắp tự xóa khách sạn này vì không còn kênh nào đang bật. Bật một kênh hoặc báo quản trị viên trước ngày xóa.',
  local_cancelled_requires_provider_confirmation:
    'Booking OTA đã hủy trong PMS nhưng OTA chưa biết. Hủy cả trên trang quản trị của OTA; LOHA không tự báo cho kênh.',
  local_no_show_requires_provider_confirmation:
    'Booking OTA đã ghi khách không đến trong PMS nhưng OTA chưa biết. Báo khách không đến trên trang quản trị của OTA trong thời hạn của kênh.',
  local_stay_change_requires_provider_confirmation:
    'Booking OTA đã đổi ngày hoặc phòng trong PMS nhưng OTA chưa biết. Cập nhật thay đổi trên trang quản trị của OTA nếu cần.',
  inventory_waits_for_reconciliation:
    'Chưa xác nhận đối chiếu nên giá mới, ngày mở bán lại và phòng tăng thêm chưa lên OTA; LOHA chỉ giảm phòng trống. Quản trị viên đối chiếu rồi xác nhận tại mục Kiểm tra mở bán, việc này tự đóng.',
  reviewed_booking_imported_check_duplicate:
    'OTA gửi bản cập nhật mới nên LOHA đã tự nhập booking này và đóng mục chờ đối soát. Nếu khách sạn đã nhập tay booking đó trước, hãy hủy một trong hai để không giữ trùng phòng.',
}

export function channelIncidentEvent(row) {
  return Object.hasOwn(incidentEvents, row.eventCode)
    ? incidentEvents[row.eventCode]
    : row.eventCode
}

// Channex may add new error types; show an unknown one as received.
export function channelIncidentMessage(row) {
  return Object.hasOwn(incidentTypes, row.errorType)
    ? incidentTypes[row.errorType]
    : row.errorType || 'Kiểm tra thông báo trên Channex/OTA'
}

export function bookingReviewStay(details) {
  const dates = [details.arrivalDate, details.departureDate].map(parseIsoDate)
  return dates.every(Number.isFinite) && dates[1] > dates[0]
    ? [details.arrivalDate, details.departureDate].map((date) => formatDate(date)).join(' → ')
    : 'Ngày lưu trú chưa hợp lệ'
}

export function bookingReviewAmount(details) {
  return /^\d+(?:\.\d{1,4})?$/.test(details.amount ?? '') &&
    /^[A-Z]{3}$/.test(details.currency || '')
    ? money(details.amount, details.currency)
    : 'Giá trị đặt phòng chưa hợp lệ'
}

const channelJobLabels = {
  push_ari: 'Cập nhật giá & phòng trống',
  load_bookings: 'Yêu cầu tải đặt phòng cũ',
  ack_revision: 'Xác nhận đã nhận đặt phòng',
  setup_webhook: 'Thiết lập webhook',
  pause_mapping: 'Đóng bán & tạm dừng ghép nối',
}

export function channelJobLabel(job) {
  if (job.kind === 'pull_bookings')
    return job.revisionId ? 'Xử lý cập nhật đặt phòng' : 'Kiểm tra cập nhật đặt phòng'
  if (job.stockOnly) return 'Chỉ giảm phòng trống'
  return channelJobLabels[job.kind] || 'Đồng bộ kênh phân phối'
}

export function channelJobSuccessMessage(job) {
  if (job.kind === 'pull_bookings')
    return job.revisionId
      ? 'Đã xử lý cập nhật đặt phòng. Xem tác vụ xác nhận riêng.'
      : 'Đã lấy danh sách cập nhật. Việc xử lý và xác nhận đặt phòng có tác vụ riêng.'
  if (job.kind === 'ack_revision') return 'Đã xác nhận cập nhật với Channex.'
  if (job.kind === 'load_bookings')
    return 'Đã yêu cầu OTA gửi đặt phòng cũ. Nhận cập nhật và đối chiếu đặt phòng, tồn phòng trước khi xác nhận.'
  if (job.stockOnly)
    return 'Đã giảm phòng trống nơi cần giảm. Giá mới, ngày mở bán lại và phòng tăng thêm chờ xác nhận đối chiếu.'
  if (job.kind === 'push_ari') return 'Channex đã chấp nhận ARI. Chưa xác minh giao nhận tại OTA.'
  return 'Đồng bộ hoàn tất'
}

export function syncBlockReason(connection, mappings, kind) {
  if (!connection) return 'Thiết lập kết nối Channex để bắt đầu đồng bộ.'
  if (!connection.active)
    return 'Kết nối đang tạm dừng. Bật kết nối trong phần cấu hình để tiếp tục.'
  if (!connection.credentialsConfigured)
    return 'Chưa có khóa API. Mở Chỉnh sửa kết nối để nhập và kiểm tra khóa.'
  if (kind === 'push_ari' && !mappings.some((row) => row.active && !row.pauseRequested))
    return 'Ghép ít nhất một loại phòng đang bật trước khi gửi giá và phòng trống.'
  if (kind === 'push_ari' && !connection.inventoryReconciledAt)
    return errors.channel_inventory_unreconciled
  return ''
}

export function onboardingConfirmReason(onboarding) {
  if (!onboarding?.revision) return 'Tải lại trạng thái trước khi xác nhận đối chiếu.'
  if (
    onboarding.pendingBookings > 0 ||
    onboarding.loads?.some((job) => ['queued', 'processing'].includes(job.status))
  )
    return 'Đặt phòng đang xử lý. Chờ xử lý xong rồi tải lại để đối chiếu.'
  if (onboarding.reviewCount > 0)
    return 'Còn đặt phòng cần đối soát. Xử lý trong Lịch sử đồng bộ trước khi xác nhận.'
  return ''
}

export function connectionStatus(connection) {
  if (!connection) return { label: 'Chưa thiết lập', tone: 'neutral' }
  if (!connection.active) return { label: 'Tạm dừng', tone: 'neutral' }
  if (!connection.credentialsConfigured) return { label: 'Thiếu khóa API', tone: 'warning' }
  if (!connection.verifiedAt) return { label: 'Chưa kiểm tra', tone: 'warning' }
  return { label: 'Đang bật', tone: 'succeeded' }
}

export function mappingStatus(mapping) {
  if (mapping.pauseRequested) return { label: 'Đang đóng bán', tone: 'processing' }
  return mapping.active
    ? { label: 'Đang bật', tone: 'succeeded' }
    : { label: 'Đã tạm dừng', tone: 'neutral' }
}

export function connectionFormState(config, connection, storageAvailable) {
  if (!config) return { keyRequired: false, canSave: false }
  const targetChanged =
    connection &&
    (config.environment !== connection.environment || config.propertyId !== connection.propertyId)
  const keyRequired =
    !connection || Boolean(targetChanged) || (!connection.credentialsConfigured && config.active)
  const hasKey = Boolean(config.apiKey.trim())
  return { keyRequired, canSave: hasKey ? storageAvailable : !keyRequired }
}

export function webhookStatus(connection, registrationAvailable, jobs = []) {
  if (connection && !connection.active)
    return {
      label: 'Tạm dừng',
      tone: 'neutral',
      hint: 'Bật kết nối để nhận và xử lý cập nhật đặt phòng.',
    }
  if (connection?.webhookRegistered)
    return {
      label: 'Đã đăng ký',
      tone: 'succeeded',
      hint: 'Channex gửi cập nhật đặt phòng qua webhook.',
    }
  if (!registrationAvailable)
    return {
      label: 'Chưa bật webhook',
      tone: 'neutral',
      hint: 'Hệ thống vẫn nhận đặt phòng theo lịch. Quản trị viên có thể bật webhook để nhận cập nhật sớm hơn.',
    }
  if (connection?.credentialSource === 'environment')
    return {
      label: 'Cấu hình cũ',
      tone: 'neutral',
      hint: 'Kết nối vẫn nhận đặt phòng theo lịch. Nhập và lưu khóa API trong LOHA để tự động thiết lập webhook.',
    }
  if (!connection?.webhookConfigured)
    return {
      label: 'Chưa sẵn sàng',
      tone: 'warning',
      hint: 'Nhập và lưu khóa API để LOHA tạo xác thực webhook.',
    }
  const latest = jobs.find((row) => row.kind === 'setup_webhook')
  if (latest?.status === 'failed')
    return {
      label: 'Cần kiểm tra',
      tone: 'warning',
      hint: 'Mở Lịch sử đồng bộ để xem và thử lại yêu cầu thiết lập webhook.',
    }
  if (latest?.status === 'processing')
    return {
      label: 'Đang đăng ký',
      tone: 'processing',
      hint: 'Đang thiết lập thông báo đặt phòng từ Channex.',
    }
  return {
    label: 'Chờ đăng ký',
    tone: 'queued',
    hint: 'Yêu cầu thiết lập webhook sẽ được xử lý trong hàng đợi.',
  }
}
