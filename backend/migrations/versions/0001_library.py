"""Persist editable question banks."""
from alembic import op
import sqlalchemy as sa

revision = '0001_library'
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('banks',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('title', sa.Text(), nullable=False),
        sa.Column('revision', sa.Integer(), nullable=False, server_default='1'))
    op.create_table('chapters',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('bank_id', sa.Uuid(), sa.ForeignKey('banks.id', ondelete='CASCADE'), nullable=False),
        sa.Column('title', sa.Text(), nullable=False),
        sa.Column('order', sa.Integer(), nullable=False),
        sa.Column('revision', sa.Integer(), nullable=False, server_default='1'))
    op.create_index('ix_chapters_bank_id', 'chapters', ['bank_id'])
    op.create_table('questions',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('bank_id', sa.Uuid(), sa.ForeignKey('banks.id', ondelete='CASCADE'), nullable=False),
        sa.Column('chapter_id', sa.Uuid(), sa.ForeignKey('chapters.id'), nullable=False),
        sa.Column('source_number', sa.Text(), nullable=True),
        sa.Column('stem', sa.JSON(), nullable=False),
        sa.Column('explanation', sa.JSON(), nullable=False),
        sa.Column('source_refs', sa.JSON(), nullable=False),
        sa.Column('answer_evidence', sa.JSON(), nullable=False),
        sa.Column('issues', sa.JSON(), nullable=False),
        sa.Column('correct_choice_id', sa.Uuid(), nullable=True),
        sa.Column('revision', sa.Integer(), nullable=False, server_default='1'))
    op.create_index('ix_questions_bank_id', 'questions', ['bank_id'])
    op.create_index('ix_questions_chapter_id', 'questions', ['chapter_id'])
    op.create_table('choices',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('question_id', sa.Uuid(), sa.ForeignKey('questions.id', ondelete='CASCADE'), nullable=False),
        sa.Column('order', sa.Integer(), nullable=False),
        sa.Column('content', sa.JSON(), nullable=False),
        sa.Column('source_refs', sa.JSON(), nullable=False),
        sa.Column('revision', sa.Integer(), nullable=False, server_default='1'))
    op.create_index('ix_choices_question_id', 'choices', ['question_id'])


def downgrade():
    op.drop_table('choices')
    op.drop_table('questions')
    op.drop_table('chapters')
    op.drop_table('banks')
