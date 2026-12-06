export interface ShareDecisionRow {
  actor_id: string;
  actor_name: string;
  revision: number;
  decision: "approved" | "changes_requested";
  decided_at: number;
  manifest_sha256: string | null;
}

export function shareDecisionRecord(row: ShareDecisionRow) {
  return {
    reviewerId: row.actor_id,
    reviewerName: row.actor_name,
    revision: row.revision,
    decision: row.decision,
    decidedAt: row.decided_at,
    ...(row.manifest_sha256 ? { manifestSha256: row.manifest_sha256 } : {}),
  };
}
