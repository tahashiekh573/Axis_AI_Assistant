-- Read-only integrity checks against the real PostgreSQL database. Every row should report 0 problems
-- (except the informational counts). Run:
--   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -' < evaluation/scripts/db_integrity.sql
\pset footer off
SELECT 'alembic head' AS check, version_num AS value FROM alembic_version;
SELECT 'extension vector installed' AS check, count(*) AS value FROM pg_extension WHERE extname = 'vector';
SELECT 'overlap exclusion constraint present' AS check, count(*) AS value FROM pg_constraint WHERE conname = 'ex_meetings_no_overlap';
SELECT 'foreign keys not validated (expect 0)' AS check, count(*) AS value FROM pg_constraint WHERE contype = 'f' AND NOT convalidated;
SELECT 'meetings overlapping for same user (expect 0)' AS check, count(*) AS value
  FROM meetings a JOIN meetings b ON a.owner_id = b.owner_id AND a.id < b.id AND a.status <> 'cancelled' AND b.status <> 'cancelled'
  AND tstzrange(a.start_at, a.end_at) && tstzrange(b.start_at, b.end_at);
SELECT 'attendee contact owned by another user (expect 0)' AS check, count(*) AS value
  FROM meeting_attendees ma JOIN meetings m ON m.id = ma.meeting_id JOIN contacts c ON c.id = ma.contact_id WHERE c.owner_id <> m.owner_id OR ma.owner_id <> m.owner_id;
SELECT 'steps whose plan belongs to another user (expect 0)' AS check, count(*) AS value
  FROM action_steps s JOIN action_plans p ON p.id = s.plan_id WHERE s.owner_id <> p.owner_id;
SELECT 'messages in conversation of another user (expect 0)' AS check, count(*) AS value
  FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.owner_id IS DISTINCT FROM c.owner_id;
SELECT 'chunks with wrong embedding dims (expect 0)' AS check, count(*) AS value
  FROM document_chunks WHERE embedding IS NOT NULL AND vector_dims(embedding) <> embedding_dimensions;
SELECT 'more than one active value per preference key (expect 0)' AS check, count(*) AS value
  FROM (SELECT owner_id, key FROM user_preferences WHERE active GROUP BY 1, 2 HAVING count(*) > 1) x;
SELECT 'steps with more than one successful execution (expect 0)' AS check, count(*) AS value
  FROM (SELECT step_id FROM tool_executions WHERE step_id IS NOT NULL GROUP BY 1 HAVING count(*) FILTER (WHERE status = 'succeeded') > 1) x;
SELECT 'duplicate step idempotency keys (expect 0)' AS check, count(*) AS value
  FROM (SELECT idempotency_key FROM action_steps WHERE idempotency_key IS NOT NULL GROUP BY 1 HAVING count(*) > 1) x;
SELECT 'chunks owned differently from their document (expect 0)' AS check, count(*) AS value
  FROM document_chunks ch JOIN documents d ON d.id = ch.document_id WHERE ch.owner_id <> d.owner_id;
SELECT 'meetings with end <= start (expect 0)' AS check, count(*) AS value FROM meetings WHERE end_at <= start_at;
SELECT 'users' AS check, count(*) AS value FROM users;
SELECT 'documents per user' AS check, string_agg(u.username || '=' || n, ', ') AS value
  FROM (SELECT owner_id, count(*) n FROM documents GROUP BY 1) d JOIN users u ON u.id = d.owner_id;
