export interface ShareDecisionRow {
  actor_id: string;
  actor_name: string;
  revision: number;
  decision: "approved" | "changes_requested";
  decided_at: number;
}

export function shareDecisionRecord(row: ShareDecisionRow) {
  return {
    reviewerId: row.actor_id,
    reviewerName: row.actor_name,
    revision: row.revision,
    decision: row.decision,
    decidedAt: row.decided_at,
  };
}
