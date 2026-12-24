"""Persist document question order independently of UUIDs."""
import sqlalchemy as sa
from alembic import op

revision = '0005'
down_revision = '0004'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('questions', sa.Column('order', sa.Integer(), nullable=False, server_default='0'))


def downgrade():
    with op.batch_alter_table('questions') as batch_op:
        batch_op.drop_column('order')
