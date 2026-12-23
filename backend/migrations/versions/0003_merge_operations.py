"""Persist answer merge previews and field-level undo history."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('merge_operations',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('bank_id', sa.Uuid(), sa.ForeignKey('banks.id', ondelete='CASCADE'), nullable=False),
        sa.Column('import_job_id', sa.Uuid(), sa.ForeignKey('import_jobs.id', ondelete='CASCADE'), nullable=False),
        sa.Column('scope_chapter_id', sa.Uuid(), sa.ForeignKey('chapters.id', ondelete='SET NULL'), nullable=True),
        sa.Column('state', sa.Text(), nullable=False),
        sa.Column('preview_bank_revision', sa.Integer(), nullable=False),
        sa.Column('preview_rows', JSONB(), nullable=False),
        sa.Column('resolutions', JSONB(), nullable=True),
        sa.Column('changes', JSONB(), nullable=True),
        sa.Column('applied_revision', sa.Integer(), nullable=True),
        sa.Column('undone_revision', sa.Integer(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("state IN ('preview', 'applied', 'undone')", name='ck_merge_state'))
    op.create_index('ix_merge_operations_bank_id', 'merge_operations', ['bank_id'])
    op.create_index('ix_merge_operations_import_job_id', 'merge_operations', ['import_job_id'])


def downgrade() -> None:
    op.drop_table('merge_operations')
