CREATE TABLE IF NOT EXISTS groundwork.project_share_issues (
  link_id         TEXT PRIMARY KEY REFERENCES groundwork.project_share_links(id) ON DELETE CASCADE,
  manifest_sha256 TEXT NOT NULL UNIQUE CHECK(manifest_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_json   TEXT NOT NULL,
  pdf_encrypted   TEXT NOT NULL,
  dxf_encrypted   TEXT NOT NULL
);
ALTER TABLE groundwork.project_share_issues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON groundwork.project_share_issues FROM PUBLIC, groundwork_runtime;
GRANT SELECT, INSERT ON groundwork.project_share_issues TO groundwork_runtime;
DROP POLICY IF EXISTS share_issue_read ON groundwork.project_share_issues;
DROP POLICY IF EXISTS share_issue_publish ON groundwork.project_share_issues;
CREATE POLICY share_issue_read ON groundwork.project_share_issues FOR SELECT TO groundwork_runtime USING (true);
CREATE POLICY share_issue_publish ON groundwork.project_share_issues FOR INSERT TO groundwork_runtime WITH CHECK (true);

DO $permissions$
DECLARE browser_role TEXT;
BEGIN
  FOREACH browser_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=browser_role) THEN
      EXECUTE format('REVOKE ALL ON groundwork.project_share_issues FROM %I',browser_role);
    END IF;
  END LOOP;
END
$permissions$;

ALTER TABLE groundwork.project_share_decisions ADD COLUMN IF NOT EXISTS manifest_sha256 TEXT
  REFERENCES groundwork.project_share_issues(manifest_sha256) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION groundwork.check_share_decision_issue() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog AS $binding$
DECLARE expected_hash TEXT;
BEGIN
  SELECT manifest_sha256 INTO expected_hash FROM groundwork.project_share_issues WHERE link_id = NEW.link_id;
  IF expected_hash IS DISTINCT FROM NEW.manifest_sha256 THEN
    RAISE EXCEPTION 'The review decision must match the issued artifact manifest' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$binding$;
REVOKE ALL ON FUNCTION groundwork.check_share_decision_issue() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION groundwork.check_share_decision_issue() TO groundwork_runtime;
DROP TRIGGER IF EXISTS bind_share_decision_issue ON groundwork.project_share_decisions;
CREATE TRIGGER bind_share_decision_issue BEFORE INSERT ON groundwork.project_share_decisions
FOR EACH ROW EXECUTE FUNCTION groundwork.check_share_decision_issue();

INSERT INTO groundwork.schema_migrations(version,applied_at)
VALUES ('groundwork_review_issues_v5',extract(epoch FROM clock_timestamp())::BIGINT)
ON CONFLICT(version) DO NOTHING;
