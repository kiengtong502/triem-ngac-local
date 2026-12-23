"""Exam drafts and immutable published versions."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = '0006'
down_revision = '0005'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('exams',
        sa.Column('id', UUID(), primary_key=True),
        sa.Column('bank_id', UUID(), sa.ForeignKey('banks.id', ondelete='CASCADE'), nullable=False),
        sa.Column('title', sa.Text(), nullable=False),
        sa.Column('status', sa.Text(), nullable=False, server_default='draft'),
        sa.Column('scope_kind', sa.Text(), nullable=False),
        sa.Column('scope_chapter_id', UUID(), sa.ForeignKey('chapters.id', ondelete='SET NULL')),
        sa.Column('draw_mode', sa.Text(), nullable=False),
        sa.Column('total_questions', sa.Integer()),
        sa.Column('allocations', JSONB(), nullable=False, server_default='[]'),
        sa.Column('settings', JSONB(), nullable=False),
        sa.Column('published_version', sa.Integer()),
        sa.Column('revision', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("status IN ('draft', 'published')", name='exam_status'),
        sa.CheckConstraint("scope_kind IN ('chapter', 'whole_bank', 'mixed')", name='exam_scope_kind'),
        sa.CheckConstraint("draw_mode IN ('fixed', 'per_attempt')", name='exam_draw_mode'))
    op.create_index('ix_exams_bank_id', 'exams', ['bank_id'])
    op.create_table('exam_versions',
        sa.Column('id', UUID(), primary_key=True),
        sa.Column('exam_id', UUID(), sa.ForeignKey('exams.id', ondelete='CASCADE'), nullable=False),
        sa.Column('version_number', sa.Integer(), nullable=False),
        sa.Column('title', sa.Text(), nullable=False),
        sa.Column('scope_kind', sa.Text(), nullable=False),
        sa.Column('draw_mode', sa.Text(), nullable=False),
        sa.Column('settings', JSONB(), nullable=False),
        sa.Column('selection_rules', JSONB(), nullable=False),
        sa.Column('question_pool_snapshot', JSONB(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('exam_id', 'version_number', name='uq_exam_version'))
    op.create_index('ix_exam_versions_exam_id', 'exam_versions', ['exam_id'])


def downgrade():
    op.drop_table('exam_versions')
    op.drop_table('exams')
