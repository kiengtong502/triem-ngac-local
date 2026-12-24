"""Exam share links and attempt provenance."""
from alembic import op
import sqlalchemy as sa

revision = '0010'
down_revision = '0009'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('exam_share_links',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('exam_id', sa.Uuid(), sa.ForeignKey('exams.id', ondelete='CASCADE'), nullable=False),
        sa.Column('token', sa.Text(), nullable=False, unique=True),
        sa.Column('is_active', sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('revoked_at', sa.DateTime(timezone=True)))
    op.create_index('ix_exam_share_links_exam_id', 'exam_share_links', ['exam_id'])
    op.create_index('uq_exam_share_links_current', 'exam_share_links', ['exam_id'], unique=True,
                    postgresql_where=sa.text('revoked_at IS NULL'),
                    sqlite_where=sa.text('revoked_at IS NULL'))
    with op.batch_alter_table('attempts') as batch_op:
        batch_op.add_column(sa.Column('share_link_id', sa.Uuid(), nullable=True))
        batch_op.create_foreign_key('fk_attempts_share_link_id', 'exam_share_links', ['share_link_id'], ['id'], ondelete='SET NULL')
        batch_op.create_index('ix_attempts_share_link_id', ['share_link_id'])


def downgrade():
    with op.batch_alter_table('attempts') as batch_op:
        batch_op.drop_index('ix_attempts_share_link_id')
        batch_op.drop_constraint('fk_attempts_share_link_id', type_='foreignkey')
        batch_op.drop_column('share_link_id')
    op.drop_table('exam_share_links')
