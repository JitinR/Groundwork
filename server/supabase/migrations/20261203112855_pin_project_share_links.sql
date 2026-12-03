ALTER TABLE groundwork.project_share_links
  ADD COLUMN IF NOT EXISTS pinned_revision BIGINT,
  ADD COLUMN IF NOT EXISTS pinned_project TEXT;

CREATE TABLE IF NOT EXISTS groundwork.project_share_decisions (
  link_id    TEXT NOT NULL REFERENCES groundwork.project_share_links(id) ON DELETE CASCADE,
  actor_id   TEXT NOT NULL REFERENCES groundwork.users(id) ON DELETE CASCADE,
  actor_name TEXT NOT NULL,
  revision   BIGINT NOT NULL CHECK(revision >= 0),
  decision   TEXT NOT NULL CHECK(decision IN ('approved', 'changes_requested')),
  decided_at BIGINT NOT NULL,
  PRIMARY KEY(link_id, actor_id)
);
CREATE INDEX IF NOT EXISTS idx_project_share_decisions_actor ON groundwork.project_share_decisions(actor_id);
ALTER TABLE groundwork.project_share_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON groundwork.project_share_decisions FROM PUBLIC, groundwork_runtime;
GRANT SELECT, INSERT ON groundwork.project_share_decisions TO groundwork_runtime;
DROP POLICY IF EXISTS share_decision_read ON groundwork.project_share_decisions;
DROP POLICY IF EXISTS share_decision_record ON groundwork.project_share_decisions;
CREATE POLICY share_decision_read ON groundwork.project_share_decisions FOR SELECT TO groundwork_runtime USING (true);
CREATE POLICY share_decision_record ON groundwork.project_share_decisions FOR INSERT TO groundwork_runtime WITH CHECK (true);
DO $permissions$
DECLARE browser_role TEXT;
BEGIN
  FOREACH browser_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=browser_role) THEN
      EXECUTE format('REVOKE ALL ON groundwork.project_share_decisions FROM %I',browser_role);
    END IF;
  END LOOP;
END
$permissions$;

INSERT INTO groundwork.schema_migrations(version,applied_at)
VALUES ('groundwork_pinned_shares_v4',extract(epoch FROM clock_timestamp())::BIGINT)
ON CONFLICT(version) DO NOTHING;
