"""Ownership and taker identity, preserving legacy local content."""
from uuid import uuid4

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = '0009'
down_revision = '0008'
branch_labels = None
depends_on = None


def upgrade():
    for table in ('banks', 'exams'):
        op.add_column(table, sa.Column('owner_id', UUID(), nullable=True))
        op.create_foreign_key(f'fk_{table}_owner_id', table, 'users', ['owner_id'], ['id'])
        op.create_index(f'ix_{table}_owner_id', table, ['owner_id'])
    bind = op.get_bind()
    if bind.scalar(sa.text('SELECT EXISTS (SELECT 1 FROM banks) OR EXISTS (SELECT 1 FROM exams)')):
        owner_id = uuid4()
        insert_owner = """
            INSERT INTO users (id,email,display_name,password_hash)
            VALUES (:id,:email,'Local owner','!disabled')
        """
        created_owner = bind.scalar(sa.text(insert_owner + ' ON CONFLICT (email) DO NOTHING RETURNING id'),
                                    {'id': owner_id, 'email': 'local@triemngac.local'})
        if created_owner is None:
            # The canonical email may belong to a login-capable account created at 0008.
            bind.execute(sa.text(insert_owner), {'id': owner_id, 'email': f'local-{owner_id}@triemngac.local'})
        for table in ('banks', 'exams'):
            bind.execute(sa.text(f'UPDATE {table} SET owner_id=:id'), {'id': owner_id})
    for table in ('banks', 'exams'):
        op.alter_column(table, 'owner_id', nullable=False)
    op.add_column('exams', sa.Column('access_mode', sa.Text(), nullable=False, server_default='login_required'))
    op.create_check_constraint('exam_access_mode', 'exams', "access_mode IN ('login_required', 'name_required', 'anonymous')")
    op.add_column('attempts', sa.Column('user_id', UUID(), nullable=True))
    op.create_foreign_key('fk_attempts_user_id', 'attempts', 'users', ['user_id'], ['id'])
    op.create_index('ix_attempts_user_id', 'attempts', ['user_id'])
    op.add_column('attempts', sa.Column('taker_display_name', sa.Text(), nullable=True))
    op.add_column('attempts', sa.Column('taker_browser_id', UUID(), nullable=True))
    op.create_index('ix_attempts_taker_browser_id', 'attempts', ['taker_browser_id'])


def downgrade():
    op.drop_index('ix_attempts_taker_browser_id', 'attempts')
    op.drop_column('attempts', 'taker_browser_id')
    op.drop_column('attempts', 'taker_display_name')
    op.drop_index('ix_attempts_user_id', 'attempts')
    op.drop_constraint('fk_attempts_user_id', 'attempts', type_='foreignkey')
    op.drop_column('attempts', 'user_id')
    op.drop_constraint('exam_access_mode', 'exams', type_='check')
    op.drop_column('exams', 'access_mode')
    for table in ('exams', 'banks'):
        op.drop_index(f'ix_{table}_owner_id', table)
        op.drop_constraint(f'fk_{table}_owner_id', table, type_='foreignkey')
        op.drop_column(table, 'owner_id')
