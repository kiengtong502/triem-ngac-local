"""Source image discovery, occurrences and resolution idempotency."""
from alembic import op
import sqlalchemy as sa

revision = '0013'
down_revision = '0012'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('source_documents', sa.Column('image_discovery', sa.JSON(), nullable=False,
                                               server_default='{"state":"not_processed"}'))
    op.create_table('import_image_candidates',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('bank_id', sa.Uuid(), sa.ForeignKey('banks.id', ondelete='CASCADE'), nullable=False),
        sa.Column('document_id', sa.Uuid(), sa.ForeignKey('source_documents.id', ondelete='CASCADE'), nullable=False),
        sa.Column('source_key', sa.Text(), nullable=False),
        sa.Column('source_order', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('extractor_version', sa.Integer(), nullable=False),
        sa.Column('asset_id', sa.Uuid(), sa.ForeignKey('image_assets.id', ondelete='CASCADE')),
        sa.Column('locator', sa.JSON(), nullable=False),
        sa.Column('suggestions', sa.JSON(), nullable=False, server_default='[]'),
        sa.Column('state', sa.Text(), nullable=False, server_default='pending'),
        sa.Column('revision', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('error_code', sa.Text()),
        sa.Column('applied_targets', sa.JSON(), nullable=False, server_default='[]'),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('document_id', 'extractor_version', 'source_key', name='uq_import_image_occurrence'),
        sa.CheckConstraint("state IN ('pending','applied','ignored','blocked')", name='ck_import_image_state'))
    for column in ('bank_id', 'document_id'):
        op.create_index(f'ix_import_image_candidates_{column}', 'import_image_candidates', [column])
    op.create_table('import_image_operations',
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('bank_id', sa.Uuid(), sa.ForeignKey('banks.id', ondelete='CASCADE'), nullable=False),
        sa.Column('request_id', sa.Text(), nullable=False),
        sa.Column('payload_fingerprint', sa.Text(), nullable=False),
        sa.Column('result', sa.JSON(), nullable=False),
        sa.UniqueConstraint('bank_id', 'request_id', name='uq_import_image_request'))
    op.create_index('ix_import_image_operations_bank_id', 'import_image_operations', ['bank_id'])


def downgrade():
    if op.get_bind().execute(sa.text('SELECT EXISTS (SELECT 1 FROM import_image_candidates)')).scalar():
        raise RuntimeError('Cannot discard image review history; restore a backup instead.')
    op.drop_table('import_image_operations')
    op.drop_table('import_image_candidates')
    with op.batch_alter_table('source_documents') as batch_op:
        batch_op.drop_column('image_discovery')
