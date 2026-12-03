import type { ProjectDetail } from "../types";
import { documentationFor } from "./documentation";
import { buildDxf, dxfExportScope } from "./dxf";
import { prepareReviewSheetPdf } from "./sheets";

export async function buildSavedReviewPackage(project: Pick<ProjectDetail, "design" | "name" | "revision" | "updatedAt">, filename: string) {
  if (!project.design) throw new Error("Save a design before creating a review package.");
  const savedAt = new Date(project.updatedAt * 1000).toISOString();
  const documentation = documentationFor(project.design);
  const design = { ...project.design, documentation: {
    ...documentation,
    issueDate: project.design.documentation?.issueDate || savedAt.slice(0, 10),
  } };
  const review = prepareReviewSheetPdf(design);
  if (review.errors.length) throw new Error(review.errors[0]);
  const pdf = new Blob([review.build(project.name)], { type: "application/pdf" });
  const dxf = buildDxf(design);
  const files = [
    { name: `${filename}-review-sheets.pdf`, content: pdf },
    { name: `${filename}.dxf`, content: dxf },
  ];
  const artifacts = await Promise.all(files.map(async ({ name, content }) => {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : await content.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    return { name, bytes: bytes.byteLength, sha256 };
  }));
  const manifest = {
    version: 1,
    purpose: "Design review",
    projectName: project.name,
    savedRevision: project.revision,
    savedAt,
    artifacts,
    reviewWarnings: review.warnings,
    dxf: {
      units: "mm",
      coordinateScope: "Local model coordinates",
      warnings: dxfExportScope(design).warnings,
    },
  };
  return [...files, { name: "groundwork-review-manifest.json", content: JSON.stringify(manifest, null, 2) + "\n" }];
}
