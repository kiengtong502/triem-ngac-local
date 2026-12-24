"""Ownership and taker identity, preserving legacy local content."""
from uuid import uuid4

from alembic import op
import sqlalchemy as sa

revision = '0009'
down_revision = '0008'
branch_labels = None
depends_on = None


def upgrade():
    for table in ('banks', 'exams'):
        with op.batch_alter_table(table) as batch_op:
            batch_op.add_column(sa.Column('owner_id', sa.Uuid(), nullable=True))
            batch_op.create_foreign_key(f'fk_{table}_owner_id', 'users', ['owner_id'], ['id'])
            batch_op.create_index(f'ix_{table}_owner_id', ['owner_id'])
    bind = op.get_bind()
    if bind.scalar(sa.text('SELECT EXISTS (SELECT 1 FROM banks) OR EXISTS (SELECT 1 FROM exams)')):
        owner_id = uuid4()
        insert_owner_returning = sa.text("""
            INSERT INTO users (id,email,display_name,password_hash)
            VALUES (:id,:email,'Local owner','!disabled')
            ON CONFLICT (email) DO NOTHING RETURNING id
        """).bindparams(sa.bindparam('id', type_=sa.Uuid()))
        insert_owner_plain = sa.text("""
            INSERT INTO users (id,email,display_name,password_hash)
            VALUES (:id,:email,'Local owner','!disabled')
        """).bindparams(sa.bindparam('id', type_=sa.Uuid()))
        created_owner = bind.scalar(insert_owner_returning, {'id': owner_id, 'email': 'local@triemngac.local'})
        if created_owner is None:
            # The canonical email may belong to a login-capable account created at 0008.
            bind.execute(insert_owner_plain, {'id': owner_id, 'email': f'local-{owner_id}@triemngac.local'})
        for table in ('banks', 'exams'):
            bind.execute(
                sa.text(f'UPDATE {table} SET owner_id=:id').bindparams(sa.bindparam('id', type_=sa.Uuid())),
                {'id': owner_id},
            )
    for table in ('banks', 'exams'):
        with op.batch_alter_table(table) as batch_op:
            batch_op.alter_column('owner_id', existing_type=sa.Uuid(), nullable=False)
    with op.batch_alter_table('exams') as batch_op:
        batch_op.add_column(sa.Column('access_mode', sa.Text(), nullable=False, server_default='login_required'))
        batch_op.create_check_constraint('exam_access_mode', "access_mode IN ('login_required', 'name_required', 'anonymous')")
    with op.batch_alter_table('attempts') as batch_op:
        batch_op.add_column(sa.Column('user_id', sa.Uuid(), nullable=True))
        batch_op.create_foreign_key('fk_attempts_user_id', 'users', ['user_id'], ['id'])
        batch_op.create_index('ix_attempts_user_id', ['user_id'])
        batch_op.add_column(sa.Column('taker_display_name', sa.Text(), nullable=True))
        batch_op.add_column(sa.Column('taker_browser_id', sa.Uuid(), nullable=True))
        batch_op.create_index('ix_attempts_taker_browser_id', ['taker_browser_id'])


def downgrade():
    with op.batch_alter_table('attempts') as batch_op:
        batch_op.drop_index('ix_attempts_taker_browser_id')
        batch_op.drop_column('taker_browser_id')
        batch_op.drop_column('taker_display_name')
        batch_op.drop_index('ix_attempts_user_id')
        batch_op.drop_constraint('fk_attempts_user_id', type_='foreignkey')
        batch_op.drop_column('user_id')
    with op.batch_alter_table('exams') as batch_op:
        batch_op.drop_constraint('exam_access_mode', type_='check')
        batch_op.drop_column('access_mode')
    for table in ('exams', 'banks'):
        with op.batch_alter_table(table) as batch_op:
            batch_op.drop_index(f'ix_{table}_owner_id')
            batch_op.drop_constraint(f'fk_{table}_owner_id', type_='foreignkey')
            batch_op.drop_column('owner_id')
