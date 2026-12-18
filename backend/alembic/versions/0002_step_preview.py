"""Store the server-resolved preview of each action step (attendee names, end time, resolved reminder time).

The approval card shows this preview so the user sees exactly what will happen before approving.
The preview is derived data and is NOT part of the approval payload hash (the hash covers the args).

Revision ID: 0002_step_preview
Revises: 0001_initial
"""

from alembic import op

revision = "0002_step_preview"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE action_steps ADD COLUMN preview jsonb")


def downgrade() -> None:
    op.execute("ALTER TABLE action_steps DROP COLUMN preview")
