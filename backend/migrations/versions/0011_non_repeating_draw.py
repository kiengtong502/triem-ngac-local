"""Non-repeating draw rounds; downgrade refuses to discard published progress."""
from alembic import op
import sqlalchemy as sa

revision = '0011'
down_revision = '0010'
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint('exam_draw_mode', 'exams', type_='check')
    op.create_check_constraint('exam_draw_mode', 'exams', "draw_mode IN ('fixed', 'per_attempt', 'non_repeating')")
    op.add_column('attempts', sa.Column('draw_round', sa.Integer(), nullable=True))
    op.create_check_constraint('attempt_draw_round', 'attempts', 'draw_round IS NULL OR draw_round >= 1')
    op.create_index('ix_attempts_version_user_round', 'attempts', ['exam_version_id', 'user_id', 'draw_round'])
    op.create_index('ix_attempts_version_browser_round', 'attempts', ['exam_version_id', 'taker_browser_id', 'draw_round'])


def downgrade():
    exists = op.get_bind().execute(sa.text("""SELECT
        EXISTS (SELECT 1 FROM exams WHERE draw_mode = 'non_repeating') OR
        EXISTS (SELECT 1 FROM exam_versions WHERE draw_mode = 'non_repeating') OR
        EXISTS (SELECT 1 FROM attempts WHERE draw_round IS NOT NULL)""")).scalar()
    if exists:
        raise RuntimeError('Cannot downgrade: non-repeating exams, versions or rounds exist; preserve history and restore a pre-feature backup instead.')
    op.drop_index('ix_attempts_version_browser_round', table_name='attempts')
    op.drop_index('ix_attempts_version_user_round', table_name='attempts')
    op.drop_constraint('attempt_draw_round', 'attempts', type_='check')
    op.drop_column('attempts', 'draw_round')
    op.drop_constraint('exam_draw_mode', 'exams', type_='check')
    op.create_check_constraint('exam_draw_mode', 'exams', "draw_mode IN ('fixed', 'per_attempt')")
