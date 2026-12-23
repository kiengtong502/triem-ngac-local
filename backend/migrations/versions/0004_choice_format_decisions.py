"""Persist creator decisions about choice formatting."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = '0004'
down_revision = '0003'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('questions', sa.Column('choice_format_decisions', postgresql.JSONB(),
                                       nullable=False, server_default=sa.text("'{}'::jsonb")))


def downgrade():
    op.drop_column('questions', 'choice_format_decisions')
