"""Attempts and immutable presentation snapshots."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = '0007'
down_revision = '0006'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('attempts',
        sa.Column('id', UUID(), primary_key=True),
        sa.Column('exam_id', UUID(), sa.ForeignKey('exams.id', ondelete='CASCADE'), nullable=False),
        sa.Column('exam_version_id', UUID(), sa.ForeignKey('exam_versions.id', ondelete='CASCADE'), nullable=False),
        sa.Column('state', sa.Text(), nullable=False),
        sa.Column('is_creator_attempt', sa.Boolean(), nullable=False, server_default='true'),
        sa.Column('started_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True)),
        sa.Column('submitted_at', sa.DateTime(timezone=True)),
        sa.Column('score', sa.Float()),
        sa.Column('correct_count', sa.Integer()),
        sa.Column('wrong_count', sa.Integer()),
        sa.Column('unanswered_count', sa.Integer()),
        sa.Column('total_questions', sa.Integer(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("state IN ('in_progress', 'submitted', 'expired_submitted')", name='attempt_state'))
    for column in ('exam_id', 'exam_version_id', 'state'):
        op.create_index(f'ix_attempts_{column}', 'attempts', [column])
    op.create_table('attempt_items',
        sa.Column('id', UUID(), primary_key=True),
        sa.Column('attempt_id', UUID(), sa.ForeignKey('attempts.id', ondelete='CASCADE'), nullable=False),
        sa.Column('question_id', UUID(), nullable=False),
        sa.Column('order', sa.Integer(), nullable=False),
        sa.Column('stem', JSONB(), nullable=False),
        sa.Column('choices', JSONB(), nullable=False),
        sa.Column('displayed_choice_ids', JSONB(), nullable=False),
        sa.Column('correct_choice_id', UUID(), nullable=False),
        sa.Column('explanation', JSONB(), nullable=False),
        sa.Column('shuffle_locked', sa.Boolean(), nullable=False),
        sa.Column('selected_choice_id', UUID()),
        sa.Column('checked_at', sa.DateTime(timezone=True)),
        sa.Column('is_correct', sa.Boolean()))
    op.create_index('ix_attempt_items_attempt_id', 'attempt_items', ['attempt_id'])


def downgrade():
    op.drop_table('attempt_items')
    op.drop_table('attempts')
