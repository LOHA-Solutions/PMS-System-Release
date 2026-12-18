"""Split existing total room capacity into adult and child capacity."""

import sqlalchemy as sa
from alembic import op

revision = "0048_room_type_guest_capacity"
down_revision = "0047_room_rate_plans"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "room_types", sa.Column("child_capacity", sa.Integer(), nullable=False, server_default="0")
    )
    op.create_check_constraint(
        "valid_child_capacity", "room_types", "child_capacity >= 0 AND child_capacity < capacity"
    )


def downgrade():
    op.execute("SELECT set_config('app.is_system','true',true)")
    op.execute("""DO $$ BEGIN IF EXISTS (SELECT 1 FROM room_types WHERE child_capacity <> 0)
        THEN RAISE EXCEPTION 'Child capacities exist; downgrade refused'; END IF; END $$""")
    op.drop_constraint("valid_child_capacity", "room_types", type_="check")
    op.drop_column("room_types", "child_capacity")
