"""Report local save versus outbound ARI intent without making provider requests."""

from sqlalchemy import select

from ..extensions import db
from ..subscriptions import feature_enabled
from .models import ChannelConnection, ChannelMapping
from .queue_policy import blocked


def ari_save_status(tenant_id, *, eligible=True):
    def result(status, message):
        return {"status": status, "message": message}

    if not eligible:
        return result("local_only", "Gói giá này chưa liên kết Channex; thay đổi chỉ lưu tại PMS.")
    connection = db.session.scalar(
        select(ChannelConnection).where(ChannelConnection.tenant_id == tenant_id)
    )
    if not connection or not connection.active or not feature_enabled("OTA_SYNC", for_write=True):
        return result("inactive", "Đồng bộ Channex chưa bật; thay đổi chỉ lưu tại PMS.")
    if not db.session.scalar(
        select(ChannelMapping.id)
        .where(
            ChannelMapping.tenant_id == tenant_id,
            ChannelMapping.active.is_(True),
        )
        .limit(1)
    ):
        return result(
            "mapping_required", "Chưa gửi Channex: quản trị viên cần ghép phòng và gói giá."
        )
    if connection.inventory_reconciled_at is None:
        return result(
            "reconciliation_required",
            "Chưa gửi đủ lên Channex: quản trị viên cần xác nhận đối soát tồn phòng. Trong lúc chờ, LOHA chỉ giảm phòng trống trên OTA; giá mới và phòng tăng thêm được gửi sau khi đối soát.",
        )
    reason = blocked(connection, "push_ari")
    if reason:
        return result("paused", "Chưa gửi Channex: " + reason)
    return result(
        "pending",
        "Đã xếp hàng gửi Channex. Hệ thống sẽ thông báo khi Channex tiếp nhận; nếu chờ lâu, quản trị viên cần kiểm tra worker đồng bộ.",
    )
