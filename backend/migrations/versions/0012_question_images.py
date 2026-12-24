"""Immutable bank image assets and ordered snapshot references."""
from alembic import op
import sqlalchemy as sa

revision = '0012'
down_revision = '0011'
branch_labels = None
depends_on = None


def upgrade():
    for table, column in [('questions', 'stem_images'), ('choices', 'images'), ('attempt_items', 'stem_images')]:
        op.add_column(table, sa.Column(column, sa.JSON(), nullable=False, server_default='[]'))
    op.create_table('image_assets',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('bank_id', sa.Uuid(), sa.ForeignKey('banks.id', ondelete='CASCADE'), nullable=False),
        sa.Column('storage_relpath', sa.Text(), nullable=False, unique=True),
        sa.Column('media_type', sa.Text(), nullable=False),
        sa.Column('width', sa.Integer(), nullable=False),
        sa.Column('height', sa.Integer(), nullable=False),
        sa.Column('size_bytes', sa.Integer(), nullable=False),
        sa.Column('sha256', sa.Text(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()))
    op.create_index('ix_image_assets_bank_id', 'image_assets', ['bank_id'])


def downgrade():
    if op.get_bind().execute(sa.text('SELECT EXISTS (SELECT 1 FROM image_assets)')).scalar():
        raise RuntimeError('Cannot discard image assets; restore a pre-feature backup instead.')
    op.drop_table('image_assets')
    for table, column in [('attempt_items', 'stem_images'), ('choices', 'images'), ('questions', 'stem_images')]:
        with op.batch_alter_table(table) as batch_op:
            batch_op.drop_column(column)
