"""Let existing OTA support roles edit only mapped-room daily prices."""

from alembic import op

revision = "0049_channel_support_prices"
down_revision = "0048_room_type_guest_capacity"
branch_labels = None
depends_on = None

SUPPORT = """(tenant_id=nullif(current_setting('app.tenant_id',true),'')
    AND coalesce(current_setting('app.channel_support',true),'')='true'
    AND EXISTS (SELECT 1 FROM users actor WHERE actor.id=nullif(current_setting('app.user_id',true),'')
        AND actor.active AND actor.global_role IN ('SUPER_ADMIN','SYSTEM_MANAGER'))
    AND EXISTS (SELECT 1 FROM channel_mappings mapping
        WHERE mapping.tenant_id=daily_rates.tenant_id AND mapping.room_type_id=daily_rates.room_type_id
        AND mapping.active AND NOT mapping.pause_requested))"""


def upgrade():
    op.execute(f"CREATE POLICY channel_price_read ON daily_rates FOR SELECT USING ({SUPPORT})")
    op.execute(
        f"CREATE POLICY channel_price_insert ON daily_rates FOR INSERT WITH CHECK ({SUPPORT})"
    )
    op.execute(
        f"CREATE POLICY channel_price_update ON daily_rates FOR UPDATE USING ({SUPPORT}) WITH CHECK ({SUPPORT})"
    )


def downgrade():
    for name in ("channel_price_update", "channel_price_insert", "channel_price_read"):
        op.execute(f"DROP POLICY {name} ON daily_rates")
