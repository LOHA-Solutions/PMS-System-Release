"""Persist rooms withheld from OTA sales without changing physical inventory."""

import sqlalchemy as sa
from alembic import op

revision = "0050_room_to_sell"
down_revision = "0049_channel_support_prices"
branch_labels = None
depends_on = None

SUPPORT_READ = """(tenant_id=nullif(current_setting('app.tenant_id',true),'')
    AND coalesce(current_setting('app.channel_support',true),'')='true'
    AND EXISTS (SELECT 1 FROM users actor
        WHERE actor.id=nullif(current_setting('app.user_id',true),'') AND actor.active
        AND actor.global_role IN ('SUPER_ADMIN','SYSTEM_MANAGER'))
    AND EXISTS (SELECT 1 FROM channel_mappings mapping
        WHERE mapping.tenant_id=room_type_availability.tenant_id
        AND mapping.room_type_id=room_type_availability.room_type_id AND mapping.active))"""


def upgrade():
    op.add_column(
        "room_type_availability",
        sa.Column("withheld_rooms", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_check_constraint(
        "valid_withheld_rooms", "room_type_availability", "withheld_rooms >= 0"
    )
    op.execute(
        "CREATE POLICY channel_allotment_read ON room_type_availability FOR SELECT "
        f"USING ({SUPPORT_READ})"
    )


def downgrade():
    op.execute("SELECT set_config('app.is_service','true',true)")
    if op.get_bind().scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM room_type_availability WHERE withheld_rooms > 0)")
    ):
        raise RuntimeError("Reset Room to Sell before removing its inventory limits.")
    op.execute("DROP POLICY channel_allotment_read ON room_type_availability")
    op.drop_constraint("valid_withheld_rooms", "room_type_availability", type_="check")
    op.drop_column("room_type_availability", "withheld_rooms")
