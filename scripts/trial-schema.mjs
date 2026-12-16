// Only for the checked-in migration SQL. Never transform user-provided statements.
export function trialSchema(migrations) {
  if (!migrations.includes("groundwork_organization_review_v6")) throw Error("Incomplete trial schema");
  const sql = migrations.replace(/^--.*$/gm,'').replace(/\bgroundwork_runtime\b/g,"groundwork_trial_runtime")
    .replace(/\bgroundwork\b/g,"groundwork_trial");
  if (/\bgroundwork\b|\bgroundwork_runtime\b/i.test(sql)) throw Error("Unexpected source namespace");
  return sql;
}
