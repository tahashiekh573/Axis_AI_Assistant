"""Allow sign-in with Google / Microsoft (OpenID Connect).

Accounts created through an identity provider have no local password, so password_hash becomes nullable.
The identity is the provider's stable subject id; accounts are never linked by e-mail address, so a
different provider (or a changed e-mail) can never take over an existing account.

Revision ID: 0003_oauth_identities
Revises: 0002_step_preview
"""

from alembic import op

revision = "0003_oauth_identities"
down_revision = "0002_step_preview"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL")
    op.execute("ALTER TABLE users ADD COLUMN email text")
    op.execute("ALTER TABLE users ADD COLUMN oauth_provider text")
    op.execute("ALTER TABLE users ADD COLUMN oauth_subject text")
    op.execute(
        "ALTER TABLE users ADD CONSTRAINT ck_users_oauth_pair CHECK "
        "((oauth_provider IS NULL) = (oauth_subject IS NULL))"
    )
    op.execute(
        "ALTER TABLE users ADD CONSTRAINT ck_users_has_credential CHECK "
        "(password_hash IS NOT NULL OR oauth_provider IS NOT NULL)"
    )
    op.execute("CREATE UNIQUE INDEX ux_users_oauth_identity ON users (oauth_provider, oauth_subject) "
               "WHERE oauth_provider IS NOT NULL")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ux_users_oauth_identity")
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS ck_users_has_credential")
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS ck_users_oauth_pair")
    op.execute("ALTER TABLE users DROP COLUMN oauth_subject")
    op.execute("ALTER TABLE users DROP COLUMN oauth_provider")
    op.execute("ALTER TABLE users DROP COLUMN email")
    op.execute("DELETE FROM users WHERE password_hash IS NULL")
    op.execute("ALTER TABLE users ALTER COLUMN password_hash SET NOT NULL")
