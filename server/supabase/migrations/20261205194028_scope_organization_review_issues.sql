ALTER TABLE groundwork.project_share_links
  ADD COLUMN IF NOT EXISTS organization_id TEXT REFERENCES groundwork.organizations(id) ON DELETE CASCADE
    CHECK (organization_id IS NULL OR (pinned_revision IS NOT NULL AND pinned_project IS NOT NULL));

CREATE INDEX IF NOT EXISTS idx_project_share_links_organization
  ON groundwork.project_share_links(organization_id) WHERE organization_id IS NOT NULL;

CREATE OR REPLACE FUNCTION groundwork.prevent_review_scope_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'The organization scope of a review link cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS immutable_project_share_scope ON groundwork.project_share_links;
CREATE TRIGGER immutable_project_share_scope
  BEFORE UPDATE OF organization_id ON groundwork.project_share_links
  FOR EACH ROW EXECUTE FUNCTION groundwork.prevent_review_scope_update();

INSERT INTO groundwork.schema_migrations(version, applied_at)
VALUES ('groundwork_organization_review_v6', extract(epoch FROM clock_timestamp())::BIGINT)
ON CONFLICT(version) DO NOTHING;
