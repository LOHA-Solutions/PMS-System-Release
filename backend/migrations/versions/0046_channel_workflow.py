"""Persist resumable Booking.com onboarding checkpoints on the tenant connection."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0046_channel_workflow"
down_revision = "0045_room_type_details"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "channel_connections",
        sa.Column("onboarding_state", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
    )
    op.add_column("channel_connections", sa.Column("booking_hotel_id", sa.String(120)))
    op.create_unique_constraint(
        "uq_channel_connections_environment_booking_hotel_id",
        "channel_connections",
        ["environment", "booking_hotel_id"],
    )


def downgrade():
    op.execute("SELECT set_config('app.is_system','true',true)")
    op.execute("""DO $$ BEGIN IF EXISTS (
        SELECT 1 FROM channel_connections WHERE onboarding_state <> '{}'::jsonb
    ) THEN RAISE EXCEPTION 'Onboarding history exists; downgrade refused'; END IF; END $$""")
    op.drop_column("channel_connections", "onboarding_state")
    op.drop_constraint(
        "uq_channel_connections_environment_booking_hotel_id", "channel_connections", type_="unique"
    )
    op.drop_column("channel_connections", "booking_hotel_id")
