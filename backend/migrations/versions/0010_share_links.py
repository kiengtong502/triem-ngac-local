"""Exam share links and attempt provenance."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = '0010'
down_revision = '0009'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('exam_share_links',
        sa.Column('id', UUID(), primary_key=True),
        sa.Column('exam_id', UUID(), sa.ForeignKey('exams.id', ondelete='CASCADE'), nullable=False),
        sa.Column('token', sa.Text(), nullable=False, unique=True),
        sa.Column('is_active', sa.Boolean(), nullable=False, server_default='true'),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('revoked_at', sa.DateTime(timezone=True)))
    op.create_index('ix_exam_share_links_exam_id', 'exam_share_links', ['exam_id'])
    op.create_index('uq_exam_share_links_current', 'exam_share_links', ['exam_id'], unique=True,
                    postgresql_where=sa.text('revoked_at IS NULL'))
    op.add_column('attempts', sa.Column('share_link_id', UUID(), sa.ForeignKey('exam_share_links.id', ondelete='SET NULL')))
    op.create_index('ix_attempts_share_link_id', 'attempts', ['share_link_id'])


def downgrade():
    op.drop_column('attempts', 'share_link_id')
    op.drop_table('exam_share_links')
