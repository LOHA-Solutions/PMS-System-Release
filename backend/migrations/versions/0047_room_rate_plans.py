"""Independent channel rate plans share room inventory, not daily prices."""

import sqlalchemy as sa
from alembic import op

from pms_api.rls import pms_scope, unprotect_table

revision = "0047_room_rate_plans"
down_revision = "0046_channel_workflow"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "room_rate_plans",
        sa.Column("id", sa.String(40), primary_key=True),
        sa.Column("tenant_id", sa.String(40), sa.ForeignKey("tenants.id"), nullable=False),
        sa.Column("room_type_id", sa.String(40), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("channel", sa.String(40), nullable=False),
        sa.Column("base_price", sa.Numeric(19, 4), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("remote_rate_plan_id", sa.String(36)),
        sa.Column("environment", sa.String(12)),
        sa.Column("property_id", sa.String(36)),
        sa.UniqueConstraint("tenant_id", "id"),
        sa.UniqueConstraint("tenant_id", "room_type_id", "name"),
        sa.UniqueConstraint("tenant_id", "environment", "property_id", "remote_rate_plan_id"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "room_type_id"], ["room_types.tenant_id", "room_types.id"]
        ),
        sa.CheckConstraint("base_price > 0", name="positive_price"),
    )
    op.create_table(
        "daily_plan_rates",
        sa.Column("id", sa.String(40), primary_key=True),
        sa.Column("tenant_id", sa.String(40), sa.ForeignKey("tenants.id"), nullable=False),
        sa.Column("rate_plan_id", sa.String(40), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("price", sa.Numeric(19, 4), nullable=False),
        sa.Column("stop_sell", sa.Boolean(), nullable=False),
        sa.UniqueConstraint("tenant_id", "rate_plan_id", "date"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "rate_plan_id"], ["room_rate_plans.tenant_id", "room_rate_plans.id"]
        ),
        sa.CheckConstraint("price > 0", name="positive_price"),
    )
    for table in ("room_rate_plans", "daily_plan_rates"):
        op.execute(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY')
        op.execute(f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY')
        support = """(tenant_id=nullif(current_setting('app.tenant_id',true),'')
            AND coalesce(current_setting('app.channel_support',true),'')='true'
            AND EXISTS (SELECT 1 FROM users actor WHERE actor.id=nullif(current_setting('app.user_id',true),'')
                AND actor.active AND actor.global_role IN ('SUPER_ADMIN','SYSTEM_MANAGER')))"""
        scope = f"({pms_scope(table)} OR {support})"
        op.execute(f'CREATE POLICY tenant_scope ON "{table}" USING ({scope}) WITH CHECK ({scope})')


def downgrade():
    op.execute("SELECT set_config('app.is_service','true',true)")
    op.execute(
        "DO $$ BEGIN IF EXISTS (SELECT 1 FROM room_rate_plans) THEN RAISE EXCEPTION 'Rate plan data exists; export before downgrade'; END IF; END $$"
    )
    for table in ("daily_plan_rates", "room_rate_plans"):
        unprotect_table(table)
        op.drop_table(table)
