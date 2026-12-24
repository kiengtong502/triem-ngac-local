"""Non-repeating draw rounds; downgrade refuses to discard published progress."""
from alembic import op
import sqlalchemy as sa

revision = '0011'
down_revision = '0010'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('exams') as batch_op:
        batch_op.drop_constraint('exam_draw_mode', type_='check')
        batch_op.create_check_constraint('exam_draw_mode', "draw_mode IN ('fixed', 'per_attempt', 'non_repeating')")
    with op.batch_alter_table('attempts') as batch_op:
        batch_op.add_column(sa.Column('draw_round', sa.Integer(), nullable=True))
        batch_op.create_check_constraint('attempt_draw_round', 'draw_round IS NULL OR draw_round >= 1')
        batch_op.create_index('ix_attempts_version_user_round', ['exam_version_id', 'user_id', 'draw_round'])
        batch_op.create_index('ix_attempts_version_browser_round', ['exam_version_id', 'taker_browser_id', 'draw_round'])


def downgrade():
    exists = op.get_bind().execute(sa.text("""SELECT
        EXISTS (SELECT 1 FROM exams WHERE draw_mode = 'non_repeating') OR
        EXISTS (SELECT 1 FROM exam_versions WHERE draw_mode = 'non_repeating') OR
        EXISTS (SELECT 1 FROM attempts WHERE draw_round IS NOT NULL)""")).scalar()
    if exists:
        raise RuntimeError('Cannot downgrade: non-repeating exams, versions or rounds exist; preserve history and restore a pre-feature backup instead.')
    with op.batch_alter_table('attempts') as batch_op:
        batch_op.drop_index('ix_attempts_version_browser_round')
        batch_op.drop_index('ix_attempts_version_user_round')
        batch_op.drop_constraint('attempt_draw_round', type_='check')
        batch_op.drop_column('draw_round')
    with op.batch_alter_table('exams') as batch_op:
        batch_op.drop_constraint('exam_draw_mode', type_='check')
        batch_op.create_check_constraint('exam_draw_mode', "draw_mode IN ('fixed', 'per_attempt')")
