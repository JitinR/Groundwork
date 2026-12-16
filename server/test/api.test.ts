import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
// Never select a remote database inherited from a developer environment.
process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = "";
const testDataDir = mkdtempSync(join(tmpdir(), "secure-nexus-test-"));
process.env.NODE_ENV = "development";
process.env.GROUNDWORK_DATA_DIR = testDataDir;
process.env.MASTER_KEY = randomBytes(32).toString("base64");
process.env.GROUNDWORK_DEV_OTP = "1";
process.env.MAIL_PROVIDER = "console";
process.env.PAYMENTS_MODE = "demo";
process.env.ORGANIZATION_MAX_SEATS = "5";
delete process.env.DB_PATH;
delete process.env.PREVIOUS_MASTER_KEY;
const { app } = await import("../src/index.js");
const { db } = await import("../src/db.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
});
const address = server.address();
if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP address");
}
const baseUrl = `http://127.0.0.1:${address.port}`;
class CookieClient {
    private readonly cookies = new Map<string, string>();
    async request(path: string, init: RequestInit = {}): Promise<Response> {
        const headers = new Headers(init.headers);
        if (this.cookies.size > 0) {
            headers.set("cookie", [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; "));
        }
        const response = await fetch(`${baseUrl}${path}`, { ...init, headers });
        const getSetCookie = (response.headers as Headers & {
            getSetCookie?: () => string[];
        }).getSetCookie;
        const setCookies = getSetCookie
            ? getSetCookie.call(response.headers)
            : response.headers.get("set-cookie")?.split(/, (?=[^;]+=)/g) || [];
        for (const setCookie of setCookies) {
            const pair = setCookie.split(";", 1)[0];
            const separator = pair.indexOf("=");
            if (separator < 1)
                continue;
            const name = pair.slice(0, separator).trim();
            const value = pair.slice(separator + 1).trim();
            if (value)
                this.cookies.set(name, value);
            else
                this.cookies.delete(name);
        }
        return response;
    }
    async json<T>(path: string, init: RequestInit = {}): Promise<{
        response: Response;
        body: T;
    }> {
        const response = await this.request(path, init);
        const body = (await response.json()) as T;
        return { response, body };
    }
}
function jsonInit(method: string, body: unknown, csrfToken?: string): RequestInit {
    return {
        method,
        headers: {
            "content-type": "application/json",
            ...(csrfToken ? { "x-csrf-token": csrfToken } : {}),
        },
        body: JSON.stringify(body),
    };
}

async function signInReviewer(label: string) {
    const client = new CookieClient();
    const username = `${label}_${randomBytes(4).toString("hex")}`;
    const email = `${username}@example.test`;
    const password = "ReviewerTest123";
    const signup = await client.json<{ devOtp: string }>("/api/auth/signup", jsonInit("POST", { email, username, password, confirmPassword: password }));
    assert.equal(signup.response.status, 201);
    const verified = await client.json<{ csrfToken: string; user: { id: string } }>("/api/auth/verify-email", jsonInit("POST", { email, code: signup.body.devOtp }));
    assert.equal(verified.response.status, 200);
    return { client, username, userId: verified.body.user.id, email, csrf: verified.body.csrfToken };
}

const reviewDesign = {
    version: 1,
    room: { widthMm: 4200, depthMm: 3600, wallHeightMm: 2600, floorColor: "#b3a894", wallColor: "#f4f0ea" },
    furniture: [],
};

test("creates an account-bound browser drawing as one encrypted project at revision one", async () => {
    const owner = await signInReviewer("browser");
    const send = (design: unknown, id = owner.userId) => {
        const init = jsonInit("POST", { name: "Browser copy", projectType: "house", designData: JSON.stringify(design) }, owner.csrf);
        return owner.client.json<{ id: string; revision: number }>("/api/projects", { ...init, headers: { ...init.headers, "X-Groundwork-Account": id } });
    };
    assert.equal((await send(reviewDesign, "changed")).response.status, 409);
    assert.equal((await send({})).response.status, 400);
    const result = await send(reviewDesign);
    assert.equal(result.response.status, 201);
    assert.equal(result.body.revision, 1);
    const opened = await owner.client.json<{ design: unknown; widthMm: number; depthMm: number }>("/api/projects/" + result.body.id);
    assert.deepEqual(opened.body.design, reviewDesign);
    assert.equal(opened.body.widthMm, 4200);
    assert.equal(opened.body.depthMm, 3600);
    const { db } = await import("../src/db.js");
    const row = await db.prepare("SELECT design_data FROM projects WHERE id=?").get(result.body.id) as { design_data: string };
    assert.ok(!row.design_data.includes("widthMm"));
    assert.equal((await send(reviewDesign)).response.status, 403);
});

test("blocks review links and decisions for revisions without a saved design", async () => {
    const { sha256Hex } = await import("../src/crypto.js");
    const { sealShareSnapshot } = await import("../src/projectShareSnapshot.js");
    const owner = await signInReviewer("blank");
    const created = await owner.client.json<{ id: string }>("/api/projects", jsonInit("POST", { name: "Empty preview regression", projectType: "house" }, owner.csrf));
    assert.equal(created.response.status, 201);
    const projectId = created.body.id;
    const projectPath = `/api/projects/${projectId}`;
    const sharePath = `${projectPath}/share-links`;
    async function assertPinDenied(revision: number) {
        const rejected = await owner.client.json<{ code: string }>(sharePath, jsonInit("POST", { baseRevision: revision }, owner.csrf));
        assert.equal(rejected.response.status, 409);
        assert.equal(rejected.body.code, "REVIEW_DESIGN_REQUIRED");
    }

    await assertPinDenied(0);
    let revision = 0;
    for (const blankDesign of [null, {}]) {
        const saved = await owner.client.json<{ revision: number }>(projectPath, jsonInit("PATCH", { baseRevision: revision, designData: JSON.stringify(blankDesign) }, owner.csrf));
        assert.equal(saved.response.status, 200);
        revision = saved.body.revision;
        await assertPinDenied(revision);
    }
    assert.deepEqual((await owner.client.json(sharePath)).body, { scope: "personal", links: [] });

    const token = randomBytes(32).toString("hex");
    const linkId = randomBytes(16).toString("hex");
    const createdAt = Math.floor(Date.now() / 1000);
    const pinnedProject = sealShareSnapshot({
        name: "Empty preview regression", projectType: "house", widthMm: 4200, depthMm: 3600,
        createdAt, updatedAt: createdAt, hasPhoto: false, design: null,
    }, { projectId, linkId, revision: 0 });
    await db.prepare(`INSERT INTO project_share_links
        (id, project_id, user_id, token_hash, expires_at, created_at, pinned_revision, pinned_project)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(linkId, projectId, owner.userId, sha256Hex(token), createdAt + 3600, createdAt, 0, pinnedProject);

    const saved = await owner.client.request(projectPath, jsonInit("PATCH", { baseRevision: revision, designData: JSON.stringify(reviewDesign) }, owner.csrf));
    assert.equal(saved.status, 200);
    const publicPath = `/api/share/${token}`;
    const publicRead = await new CookieClient().json<{ pinnedRevision: number; design: unknown }>(publicPath);
    assert.equal(publicRead.response.status, 200);
    assert.equal(publicRead.body.pinnedRevision, 0);
    assert.equal(publicRead.body.design, null);
    for (const request of [undefined, jsonInit("POST", { revision: 0, decision: "approved" }, owner.csrf)]) {
        const denied = await owner.client.json<{ code: string }>(`${publicPath}/decision`, request);
        assert.equal(denied.response.status, 409);
        assert.equal(denied.body.code, "REVIEW_DESIGN_REQUIRED");
    }
    assert.equal(await db.prepare("SELECT link_id FROM project_share_decisions WHERE link_id=?").get(linkId), undefined);
});

test("publishes fixed review files and validates artifact-bound decisions and retained owner downloads", async () => {
    const { sha256Hex } = await import("../src/crypto.js");
    const { buildDxf } = await import("../../client/src/lib/dxf.js");
    const owner = await signInReviewer("issue_owner");
    const reviewer = await signInReviewer("issue_view");
    const anonymous = new CookieClient();
    const { response, body } = await owner.client.json<{ id: string }>("/api/projects", jsonInit("POST", { name: "Fixed review files", projectType: "house" }, owner.csrf));
    assert.equal(response.status, 201);
    const projectId = body.id;
    const project = `/api/projects/${projectId}`;
    const share = `${project}/share-links`;
    async function save(baseRevision: number, design: unknown) {
        const saved = await owner.client.json<{ revision: number }>(project, jsonInit("PATCH", { baseRevision, designData: JSON.stringify(design) }, owner.csrf));
        assert.equal(saved.response.status, 200);
        return saved.body.revision;
    }
    const pdf = Buffer.from("%PDF-1.4\n% fixed review test artifact\n%%EOF\n");
    const dxf = Buffer.from(buildDxf(reviewDesign));
    const issue = {
        artifacts: [
            { kind: "pdf", name: "review.pdf", base64: pdf.toString("base64"), sha256: sha256Hex(pdf) },
            { kind: "dxf", name: "review.dxf", base64: dxf.toString("base64"), sha256: sha256Hex(dxf) },
        ],
        warnings: ["Furniture finishes are outside this drawing issue."],
    };
    const incomplete = await save(0, { metadata: "A saved object without a model" });
    const malformedIssue = await owner.client.json<{ code: string }>(share, jsonInit("POST", { baseRevision: incomplete, issue }, owner.csrf));
    assert.equal(malformedIssue.response.status, 409);
    assert.equal(malformedIssue.body.code, "REVIEW_DESIGN_REQUIRED");
    const legacy = await owner.client.json<{ token: string }>(share, jsonInit("POST", { baseRevision: incomplete }, owner.csrf));
    assert.equal(legacy.response.status, 201);
    const legacyPath = `/api/share/${legacy.body.token}`;
    const incompleteRead = await anonymous.json<{ reviewable: boolean }>(legacyPath);
    assert.equal(incompleteRead.response.status, 200);
    assert.equal(incompleteRead.body.reviewable, false);
    assert.equal((await owner.client.request(`${legacyPath}/decision`)).status, 409);
    assert.equal((await owner.client.request(`${legacyPath}/decision`, jsonInit("POST", { revision: incomplete, decision: "approved" }, owner.csrf))).status, 409);

    const revision = await save(incomplete, reviewDesign);
    const wrongAccount = await owner.client.json<{ code: string }>(share, {
        ...jsonInit("POST", { baseRevision: revision, issue }, owner.csrf),
        headers: { "content-type": "application/json", "x-csrf-token": owner.csrf, "x-groundwork-account": reviewer.userId },
    });
    assert.equal(wrongAccount.response.status, 409);
    assert.equal(wrongAccount.body.code, "ACCOUNT_CHANGED");
    const wrongDigest = { ...issue, artifacts: [{ ...issue.artifacts[0], sha256: "0".repeat(64) }, issue.artifacts[1]] };
    const rejected = await owner.client.json<{ code: string }>(share, jsonInit("POST", { baseRevision: revision, issue: wrongDigest }, owner.csrf));
    assert.equal(rejected.response.status, 400);
    assert.equal(rejected.body.code, "REVIEW_ARTIFACT_INVALID");
    const published = await owner.client.json<{
        id: string; token: string; pinnedRevision: number;
        issue: { manifestSha256: string; artifacts: { kind: string; name: string; byteLength: number; sha256: string }[]; warnings: string[] };
    }>(share, jsonInit("POST", { baseRevision: revision, issue }, owner.csrf));
    assert.equal(published.response.status, 201);
    const manifest = published.body.issue;
    const manifestSha256 = manifest.manifestSha256;
    assert.equal(published.body.pinnedRevision, revision);
    assert.deepEqual(manifest.warnings, issue.warnings);
    assert.deepEqual(manifest.artifacts.map(file => file.sha256), [sha256Hex(pdf), sha256Hex(dxf)]);
    const stored = await db.prepare("SELECT pdf_encrypted, dxf_encrypted FROM project_share_issues WHERE link_id=?").get(published.body.id) as { pdf_encrypted: string; dxf_encrypted: string };
    assert.ok(!stored.pdf_encrypted.includes(pdf.toString("base64")) && !stored.dxf_encrypted.includes(dxf.toString("base64")));
    await assert.rejects(async () => db.prepare("UPDATE project_share_issues SET pdf_encrypted='different' WHERE link_id=?").run(published.body.id), /cannot be changed/);

    const shared = `/api/share/${published.body.token}`;
    const publicRead = await anonymous.json<{ issue: typeof manifest; reviewable: boolean }>(shared);
    assert.equal(publicRead.response.status, 200);
    assert.equal(publicRead.body.reviewable, true);
    assert.deepEqual(publicRead.body.issue, manifest);
    assert.equal((await anonymous.request(`${shared}/artifacts/pdf`)).status, 401);
    assert.equal((await reviewer.client.request(`${shared}/artifacts/pdf`)).status, 403);
    const members = `/api/collaboration/${projectId}/members`;
    assert.equal((await owner.client.request(members, jsonInit("POST", { identifier: reviewer.email, role: "viewer" }, owner.csrf))).status, 201);
    assert.equal((await reviewer.client.request(`${shared}/artifacts/pdf`, { headers: { "X-Groundwork-Account": owner.userId } })).status, 409);
    const retained = `${share}/${published.body.id}/artifacts`;
    assert.equal((await reviewer.client.request(`${retained}/pdf`)).status, 403);
    const decisionPath = `${shared}/decision`;
    const eligibility = await reviewer.client.json(decisionPath);
    assert.deepEqual(eligibility.body, { revision, manifestSha256, decision: null });
    for (const incorrect of [undefined, "0".repeat(64)]) {
        const mismatch = await reviewer.client.json<{ code: string }>(decisionPath, jsonInit("POST", { revision, decision: "approved", manifestSha256: incorrect }, reviewer.csrf));
        assert.equal(mismatch.response.status, 409);
        assert.equal(mismatch.body.code, "REVIEW_ISSUE_MISMATCH");
    }
    await assert.rejects(async () => db.prepare(`INSERT INTO project_share_decisions
        (link_id, actor_id, actor_name, revision, decision, decided_at) VALUES (?, ?, ?, ?, 'approved', 1)`)
        .run(published.body.id, owner.userId, owner.username, revision), /must match the issued artifact manifest/);
    const approved = await reviewer.client.json<{ decision: { manifestSha256: string } }>(decisionPath, jsonInit("POST", { revision, decision: "approved", manifestSha256 }, reviewer.csrf));
    assert.equal(approved.response.status, 201);
    assert.equal(approved.body.decision.manifestSha256, manifestSha256);
    assert.deepEqual((await reviewer.client.json(decisionPath, jsonInit("POST", { revision, decision: "approved", manifestSha256 }, reviewer.csrf))).body, approved.body);

    await save(revision, { ...reviewDesign, room: { ...reviewDesign.room, widthMm: 4600 } });
    for (const [kind, bytes] of [["pdf", pdf], ["dxf", dxf]] as const) {
        const download = await reviewer.client.request(`${shared}/artifacts/${kind}`);
        assert.equal(download.status, 200);
        assert.equal(download.headers.get("cache-control"), "private, no-store");
        assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);
        assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    }
    const looseManifest = await reviewer.client.request(`${shared}/artifacts/manifest`);
    assert.equal(looseManifest.status, 200);
    assert.equal(sha256Hex(Buffer.from(await looseManifest.arrayBuffer())), manifestSha256);
    assert.equal((await owner.client.request(`${share}/${published.body.id}`, { method: "DELETE", headers: { "x-csrf-token": owner.csrf } })).status, 200);
    assert.equal((await reviewer.client.request(`${shared}/artifacts/pdf`)).status, 404);
    assert.equal((await reviewer.client.request(decisionPath)).status, 404);
    const retainedPdf = await owner.client.request(`${retained}/pdf`);
    assert.equal(retainedPdf.status, 200);
    assert.deepEqual(Buffer.from(await retainedPdf.arrayBuffer()), pdf);
    const history = await owner.client.json<{ links: { id: string; issue?: typeof manifest; decisions: unknown[] }[] }>(share);
    const recorded = history.body.links.find(link => link.id === published.body.id);
    assert.deepEqual(recorded?.issue, manifest);
    assert.deepEqual(recorded?.decisions, [approved.body.decision]);
});

test("restricts organization issues and retained files to their current tenant roles", async () => {
    const { sha256Hex } = await import("../src/crypto.js");
    const { buildDxf } = await import("../../client/src/lib/dxf.js");
    const owner = await signInReviewer("orgowner");
    const reviewer = await signInReviewer("orgviewer");
    const outsider = await signInReviewer("otherorg");
    const anonymous = new CookieClient();
    const organization = await owner.client.json<{ id: string }>("/api/organizations", jsonInit("POST", { name: "Reviewing practice" }, owner.csrf));
    const unrelated = await outsider.client.json<{ id: string }>("/api/organizations", jsonInit("POST", { name: "Unrelated practice" }, outsider.csrf));
    assert.equal(organization.response.status, 201);
    assert.equal(unrelated.response.status, 201);
    const orgPath = `/api/organizations/${organization.body.id}`;
    const otherOrgPath = `/api/organizations/${unrelated.body.id}`;
    const created = await owner.client.json<{ id: string }>("/api/projects", jsonInit("POST", { name: "Retained private drawings", projectType: "house" }, owner.csrf));
    assert.equal(created.response.status, 201);
    const projectId = created.body.id;
    const project = `/api/projects/${projectId}`;
    const share = `${project}/share-links`;
    const saved = await owner.client.json<{ revision: number }>(project, jsonInit("PATCH", { baseRevision: 0, designData: JSON.stringify(reviewDesign) }, owner.csrf));
    assert.equal(saved.response.status, 200);
    const previous = await owner.client.json<{ id: string; token: string }>(share, jsonInit("POST", { baseRevision: saved.body.revision }, owner.csrf));
    assert.equal(previous.response.status, 201);
    const previousUrl = `/api/share/${previous.body.token}`;
    assert.equal((await anonymous.request(previousUrl)).status, 200);
    assert.equal((await owner.client.request(`${orgPath}/projects`, jsonInit("POST", { projectId }, owner.csrf))).status, 200);
    assert.equal((await outsider.client.request(`${otherOrgPath}/projects`, jsonInit("POST", { projectId }, outsider.csrf))).status, 409);
    assert.equal((await anonymous.request(previousUrl)).status, 404);
    assert.deepEqual((await owner.client.json(share)).body, { scope: "organization", links: [] });

    const pdf = Buffer.from("%PDF-1.4\n% organization issue test artifact\n%%EOF\n");
    const dxf = Buffer.from(buildDxf(reviewDesign));
    const issue = { artifacts: [
        { kind: "pdf", name: "tenant-plan.pdf", base64: pdf.toString("base64"), sha256: sha256Hex(pdf) },
        { kind: "dxf", name: "tenant-plan.dxf", base64: dxf.toString("base64"), sha256: sha256Hex(dxf) },
    ] };
    const revision = (await owner.client.json<{ revision: number }>(project)).body.revision;
    const addReviewer = () => owner.client.request(`${orgPath}/members`, jsonInit("POST", { identifier: reviewer.email, role: "viewer" }, owner.csrf));
    const voidIssue = (client: typeof owner, id: string) => client.client.request(`${share}/${id}`, { method: "DELETE", headers: { "x-csrf-token": client.csrf } });
    assert.equal((await addReviewer()).status, 201);
    assert.equal((await owner.client.request(share, jsonInit("POST", { baseRevision: revision }, owner.csrf))).status, 403);
    assert.equal((await reviewer.client.request(share, jsonInit("POST", { baseRevision: revision, issue }, reviewer.csrf))).status, 403);
    assert.equal((await outsider.client.request(share, jsonInit("POST", { baseRevision: revision, issue }, outsider.csrf))).status, 404);
    const issued = await owner.client.json<{ id: string; token: string; scope: string; issue: { manifestSha256: string } }>(share, jsonInit("POST", { baseRevision: revision, issue }, owner.csrf));
    assert.equal(issued.response.status, 201);
    assert.equal(issued.body.scope, "organization");
    const shared = `/api/share/${issued.body.token}`;
    const archive = `${share}/${issued.body.id}/artifacts/pdf`;
    const decision = `${shared}/decision`;
    const approval = { revision, decision: "approved", manifestSha256: issued.body.issue.manifestSha256 };
    const denied = await anonymous.json<{ code: string }>(shared);
    assert.equal(denied.response.status, 401);
    assert.equal(denied.body.code, "REVIEW_SIGN_IN_REQUIRED");
    assert.ok(!("design" in denied.body) && !("issue" in denied.body));
    assert.equal(denied.response.headers.get("cache-control"), "private, no-store");
    assert.equal((await anonymous.request(`${shared}/artifacts/pdf`)).status, 401);
    for (const path of [shared, decision, `${shared}/artifacts/dxf`, share, archive]) assert.equal((await outsider.client.request(path)).status, 404);
    assert.equal((await outsider.client.request(decision, jsonInit("POST", approval, outsider.csrf))).status, 404);
    assert.equal((await voidIssue(outsider, issued.body.id)).status, 404);
    assert.equal((await voidIssue(reviewer, issued.body.id)).status, 403);
    const upgraded = await reviewer.client.json<{ scope: string; design: unknown; issue: unknown }>(shared, { headers: { "X-Groundwork-Account": reviewer.userId } });
    assert.equal(upgraded.response.status, 200);
    assert.equal(upgraded.body.scope, "organization");
    assert.deepEqual(upgraded.body.design, reviewDesign);
    assert.deepEqual(upgraded.body.issue, issued.body.issue);
    assert.equal((await reviewer.client.request(shared, { headers: { "X-Groundwork-Account": owner.userId } })).status, 409);
    const received = await reviewer.client.request(`${shared}/artifacts/pdf`);
    assert.equal(received.status, 200);
    assert.deepEqual(Buffer.from(await received.arrayBuffer()), pdf);
    assert.equal((await reviewer.client.request(archive)).status, 403);
    const approved = await reviewer.client.json<{ decision: { manifestSha256: string } }>(decision, jsonInit("POST", approval, reviewer.csrf));
    assert.equal(approved.response.status, 201);
    assert.equal(approved.body.decision.manifestSha256, approval.manifestSha256);
    assert.equal((await owner.client.request(archive)).status, 200);
    await assert.rejects(async () => db.prepare("UPDATE project_share_links SET organization_id=NULL WHERE id=?").run(issued.body.id), /scope.*cannot be changed/);

    const removeReviewer = `${orgPath}/members/${reviewer.userId}`;
    assert.equal((await owner.client.request(removeReviewer, { method: "DELETE", headers: { "x-csrf-token": owner.csrf } })).status, 200);
    for (const path of [shared, decision, `${shared}/artifacts/manifest`]) assert.equal((await reviewer.client.request(path)).status, 404);
    assert.equal((await reviewer.client.request(decision, jsonInit("POST", approval, reviewer.csrf))).status, 404);
    assert.equal((await addReviewer()).status, 201);
    assert.equal((await owner.client.request(`${orgPath}/transfer-owner`, jsonInit("POST", { userId: reviewer.userId }, owner.csrf))).status, 200);
    assert.equal((await reviewer.client.request(`${orgPath}/members/${owner.userId}`, { method: "DELETE", headers: { "x-csrf-token": reviewer.csrf } })).status, 200);
    for (const path of [shared, decision, `${shared}/artifacts/pdf`, share, archive]) assert.equal((await owner.client.request(path)).status, 404);

    assert.equal((await reviewer.client.request(`${share}/${previous.body.id}/artifacts/pdf`)).status, 404);
    assert.equal((await voidIssue(reviewer, issued.body.id)).status, 200);
    assert.equal((await reviewer.client.request(shared)).status, 404);
    assert.equal((await reviewer.client.request(`${shared}/artifacts/pdf`)).status, 404);
    const retained = await reviewer.client.request(archive);
    assert.equal(retained.status, 200);
    assert.deepEqual(Buffer.from(await retained.arrayBuffer()), pdf);
    const history = await reviewer.client.json<{ scope: string; links: { id: string; scope: string; active: boolean; decisions: unknown[] }[] }>(share);
    assert.equal(history.body.scope, "organization");
    assert.deepEqual(history.body.links.map(link => [link.id, link.scope, link.active, link.decisions]), [[issued.body.id, "organization", false, [approved.body.decision]]]);
    const audit = await reviewer.client.json<{ events: { action: string }[] }>(`${orgPath}/audit`);
    assert.equal(audit.response.status, 200);
    for (const action of ["project.share_link_created", "project.share_decision_recorded", "project.share_link_revoked"]) {
        assert.ok(audit.body.events.some(event => event.action === action), `Missing tenant audit event ${action}`);
    }
});

test("records one named immutable decision per current member of a pinned revision", async () => {
    const owner = await signInReviewer("owner");
    const reviewer = await signInReviewer("reviewer");
    const created = await owner.client.json<{ id: string }>("/api/projects", jsonInit("POST", { name: "Revision review regression", projectType: "house" }, owner.csrf));
    assert.equal(created.response.status, 201);
    const projectId = created.body.id;
    const projectPath = `/api/projects/${projectId}`;
    const saved = await owner.client.json<{ revision: number }>(projectPath, jsonInit("PATCH", { baseRevision: 0, designData: JSON.stringify(reviewDesign) }, owner.csrf));
    assert.equal(saved.response.status, 200);
    const revision = saved.body.revision;
    const sharePath = `${projectPath}/share-links`;
    const link = await owner.client.json<{ id: string; token: string; pinnedRevision: number }>(sharePath, jsonInit("POST", { baseRevision: revision }, owner.csrf));
    assert.equal(link.response.status, 201);
    assert.equal(link.body.pinnedRevision, revision);
    const reviewPath = `/api/share/${link.body.token}/decision`;
    const approve = { revision, decision: "approved" };
    const requestChanges = { revision, decision: "changes_requested" };
    const anonymous = new CookieClient();
    assert.equal((await anonymous.request(reviewPath)).status, 401);
    assert.equal((await anonymous.request(reviewPath, jsonInit("POST", approve))).status, 403);
    const bootstrap = await anonymous.json<{ csrfToken: string }>("/api/auth/bootstrap");
    assert.equal((await anonymous.request(reviewPath, jsonInit("POST", approve, bootstrap.body.csrfToken))).status, 401);
    assert.equal((await reviewer.client.request(reviewPath)).status, 403);
    assert.equal((await reviewer.client.request(reviewPath, jsonInit("POST", approve, reviewer.csrf))).status, 403);

    const members = `/api/collaboration/${projectId}/members`;
    assert.equal((await owner.client.request(members, jsonInit("POST", { identifier: reviewer.email, role: "viewer" }, owner.csrf))).status, 201);
    const eligibility = await reviewer.client.json(reviewPath);
    assert.deepEqual(eligibility.body, { revision, decision: null });
    assert.equal(eligibility.response.headers.get("cache-control"), "private, no-store");
    assert.equal((await reviewer.client.request(sharePath)).status, 403);
    const mismatch = await reviewer.client.json<{ code: string }>(reviewPath, jsonInit("POST", { ...approve, revision: revision + 1 }, reviewer.csrf));
    assert.equal(mismatch.response.status, 409);
    assert.equal(mismatch.body.code, "REVIEW_REVISION_MISMATCH");
    const mismatchedAccount = await reviewer.client.json<{ code: string }>(reviewPath, { headers: { "X-Groundwork-Account": owner.userId } });
    assert.equal(mismatchedAccount.response.status, 409);
    assert.equal(mismatchedAccount.body.code, "ACCOUNT_CHANGED");

    type Decision = { reviewerId: string; reviewerName: string; revision: number; decision: string; decidedAt: number };
    const submit = (decision: typeof approve) => reviewer.client.json<{ decision: Decision }>(reviewPath, jsonInit("POST", decision, reviewer.csrf));
    const attempts = await Promise.all([submit(approve), submit(approve)]);
    assert.deepEqual(attempts.map(result => result.response.status).sort(), [200, 201]);
    assert.deepEqual(attempts[0].body, attempts[1].body);
    const recorded = attempts[0].body.decision;
    assert.deepEqual(recorded, { reviewerId: reviewer.userId, reviewerName: reviewer.username, revision, decision: "approved", decidedAt: recorded.decidedAt });
    assert.ok(Number.isSafeInteger(recorded.decidedAt) && recorded.decidedAt > 0);
    const conflicting = await reviewer.client.json<{ code: string }>(reviewPath, jsonInit("POST", requestChanges, reviewer.csrf));
    assert.equal(conflicting.response.status, 409);
    assert.equal(conflicting.body.code, "REVIEW_DECISION_EXISTS");
    assert.deepEqual((await reviewer.client.json(reviewPath)).body, { revision, decision: recorded });
    assert.deepEqual((await owner.client.json(reviewPath)).body, { revision, decision: null });
    const ownerDecision = await owner.client.json<{ decision: Decision }>(reviewPath, jsonInit("POST", requestChanges, owner.csrf));
    assert.equal(ownerDecision.response.status, 201);
    assert.equal(ownerDecision.body.decision.reviewerId, owner.userId);
    assert.equal(ownerDecision.body.decision.decision, "changes_requested");
    const projectUpdate = await owner.client.json<{ revision: number }>(projectPath, jsonInit("PATCH", { name: "Later project edit", baseRevision: revision, designData: JSON.stringify({ ...reviewDesign, room: { ...reviewDesign.room, widthMm: 4800 } }) }, owner.csrf));
    assert.equal(projectUpdate.response.status, 200);
    assert.deepEqual((await reviewer.client.json(reviewPath)).body, { revision, decision: recorded });
    const publicDesign = await anonymous.json<{ design: unknown }>(reviewPath.replace(/\/decision$/, ""));
    assert.equal(publicDesign.response.status, 200);
    assert.deepEqual(publicDesign.body.design, reviewDesign);
    assert.ok(!("decisions" in publicDesign.body) && !("decision" in publicDesign.body));

    assert.equal((await owner.client.request(`${members}/${reviewer.userId}`, { method: "DELETE", headers: { "x-csrf-token": owner.csrf } })).status, 200);
    assert.equal((await reviewer.client.request(reviewPath, jsonInit("POST", approve, reviewer.csrf))).status, 403);
    const revoke = await owner.client.request(`${sharePath}/${link.body.id}`, { method: "DELETE", headers: { "x-csrf-token": owner.csrf } });
    assert.equal(revoke.status, 200);
    assert.equal((await owner.client.request(reviewPath, jsonInit("POST", requestChanges, owner.csrf))).status, 404);
    const history = await owner.client.json<{ links: { id: string; active: boolean; decisions: Decision[] }[] }>(sharePath);
    const historicalLink = history.body.links.find(historyLink => historyLink.id === link.body.id);
    assert.equal(historicalLink?.active, false);
    assert.equal(historicalLink?.decisions.length, 2);
    assert.deepEqual(historicalLink?.decisions.find(decision => decision.reviewerId === reviewer.userId), recorded);
    assert.equal(history.response.headers.get("cache-control"), "private, no-store");

    const nextRevision = projectUpdate.body.revision;
    const expired = await owner.client.json<{ id: string; token: string }>(sharePath, jsonInit("POST", { baseRevision: nextRevision }, owner.csrf));
    assert.equal(expired.response.status, 201);
    await db.prepare("UPDATE project_share_links SET expires_at=? WHERE id=?").run(1, expired.body.id);
    assert.equal((await owner.client.request(`/api/share/${expired.body.token}/decision`)).status, 404);
    assert.equal((await owner.client.request(`/api/share/${expired.body.token}/decision`, jsonInit("POST", { ...approve, revision: nextRevision }, owner.csrf))).status, 404);
});

test("invalid decoded route IDs reach the application's safe 400 error handler", async () => {
    const response = await fetch(`${baseUrl}/api/share/secret%00suffix`);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Invalid route parameter", code: "INVALID_ROUTE_PARAMETER" });
});

test("workspace multipart uploads accept exactly a file and kind", async (t) => {
    const client = new CookieClient();
    const email = `workspace-${randomBytes(6).toString("hex")}@example.test`;
    const password = "WorkspaceTest123";
    const signup = await client.json<{
        devOtp: string;
    }>("/api/auth/signup", jsonInit("POST", { email, password, confirmPassword: password }));
    assert.equal(signup.response.status, 201);
    const verified = await client.json<{
        csrfToken: string;
    }>("/api/auth/verify-email", jsonInit("POST", { email, code: signup.body.devOtp }));
    assert.equal(verified.response.status, 200);
    const csrfToken = verified.body.csrfToken;
    const project = await client.json<{
        id: string;
    }>("/api/projects", jsonInit("POST", { name: "Multipart regression", projectType: "house" }, csrfToken));
    assert.equal(project.response.status, 201);
    const url = `/api/projects/${project.body.id}/workspaces/artifacts`;
    const payload = '{"meshes":[]}';
    const upload = (body: FormData) => client.json<{
        artifact: {
            id: string;
            kind: string;
            name: string;
        };
        code?: string;
    }>(url, {
        method: "POST", headers: { "x-csrf-token": csrfToken }, body,
    });
    const validBody = (fileFirst = false) => {
        const body = new FormData();
        if (!fileFirst)
            body.append("kind", "geometry");
        body.append("file", new Blob([payload], { type: "application/json" }), "scene.json");
        if (fileFirst)
            body.append("kind", "geometry");
        return body;
    };
    for (const fileFirst of [false, true]) {
        await t.test(`accepts valid parts with ${fileFirst ? "file" : "kind"} first and returns intact data`, async () => {
            const created = await upload(validBody(fileFirst));
            assert.equal(created.response.status, 201);
            assert.equal(created.body.artifact.kind, "geometry");
            assert.equal(created.body.artifact.name, "scene.json");
            const read = await client.request(`${url}/${created.body.artifact.id}`);
            assert.equal(read.status, 200);
            assert.equal(await read.text(), payload);
        });
    }
    for (const extra of ["file", "field", "duplicate kind", "missing file", "invalid kind"]) {
        await t.test(`rejects ${extra}`, async () => {
            const body = validBody();
            if (extra === "file")
                body.append("file", new Blob([payload]), "extra.json");
            if (extra === "field")
                body.append("unexpected", "value");
            if (extra === "duplicate kind")
                body.append("kind", "geometry");
            if (extra === "missing file")
                body.delete("file");
            if (extra === "invalid kind")
                body.set("kind", "unknown");
            const rejected = await upload(body);
            assert.equal(rejected.response.status, 400);
            assert.equal(rejected.body.code, "INVALID_MULTIPART");
        });
    }
    const inventory = await client.json<{
        artifacts: unknown[];
    }>(url);
    assert.equal(inventory.response.status, 200);
    assert.equal(inventory.body.artifacts.length, 2);
});
after(async () => {
    await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
    });
    await db.close();
    rmSync(testDataDir, { recursive: true, force: true });
});
test("roadmap API integration slice", async (t) => {
    const client = new CookieClient();
    await t.test("reports health", async () => {
        const { response, body } = await client.json<{
            ok: boolean;
            uptime: number;
        }>("/api/health");
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(body.ok, true);
        assert.equal(typeof body.uptime, "number");
    });
    await t.test("unhealthy database checks return uncached HTTP 503 without internal details", async (healthTest) => {
        const prepare = db.prepare.bind(db);
        let checks = 0;
        healthTest.mock.method(db, "prepare", (sql: string) => {
            if (sql !== "SELECT 1 AS ok") return prepare(sql);
            return { get() {
                checks += 1;
                if (checks === 1) return undefined;
                if (checks === 2) return { ok: 0 };
                throw new Error("private fixture database error");
            } };
        });
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const { response, body } = await client.json<{ ok: boolean; uptime: number }>("/api/health");
            assert.equal(response.status, 503);
            assert.equal(response.headers.get("cache-control"), "no-store");
            assert.deepEqual(Object.keys(body).sort(), ["ok", "uptime"]);
            assert.equal(body.ok, false);
            assert.equal(typeof body.uptime, "number");
        }
        assert.equal(checks, 3);
    });
    let csrfToken = "";
    await t.test("bootstraps auth CSRF state", async () => {
        const { response, body } = await client.json<{
            csrfToken: string;
        }>("/api/auth/bootstrap");
        assert.equal(response.status, 200);
        assert.match(body.csrfToken, /^[a-f0-9]{48}$/);
        csrfToken = body.csrfToken;
        assert.match(response.headers.get("set-cookie") || "", /csrf=/);
    });
    const email = `test-${Date.now()}-${randomBytes(4).toString("hex")}@example.com`;
    const password = "TestPassword123";
    let projectId = "";
    await t.test("signs up with a development OTP, verifies email, and logs in", async () => {
        const signup = await client.json<{
            needsEmailVerification: boolean;
            devOtp?: string;
        }>("/api/auth/signup", jsonInit("POST", { email, password, confirmPassword: password }));
        assert.equal(signup.response.status, 201);
        assert.equal(signup.body.needsEmailVerification, true);
        assert.match(signup.body.devOtp || "", /^\d{6}$/);
        const verification = await client.json<{
            user: {
                emailVerified: boolean;
            };
            csrfToken: string;
        }>("/api/auth/verify-email", jsonInit("POST", { email, code: signup.body.devOtp }));
        assert.equal(verification.response.status, 200);
        assert.equal(verification.body.user.emailVerified, true);
        assert.match(verification.body.csrfToken, /^[a-f0-9]{48}$/);
        csrfToken = verification.body.csrfToken;
        const login = await client.json<{
            user: {
                email: string;
            };
            csrfToken: string;
            needsTwoFactor: boolean;
        }>("/api/auth/login", jsonInit("POST", { email, password }));
        assert.equal(login.response.status, 200);
        assert.equal(login.body.user.email, email);
        assert.equal(login.body.needsTwoFactor, false);
        assert.match(login.body.csrfToken, /^[a-f0-9]{48}$/);
        csrfToken = login.body.csrfToken;
    });
    await t.test("rejects a protected mutation without CSRF", async () => {
        const { response, body } = await client.json<{
            error: string;
        }>("/api/projects", jsonInit("POST", { name: "Blocked project" }));
        assert.equal(response.status, 403);
        assert.equal(body.error, "Invalid CSRF token");
    });
    await t.test("creates, encrypts, and reads a project", async () => {
        const created = await client.json<{
            id: string;
            name: string;
            projectType: string;
            revision: number;
        }>("/api/projects", jsonInit("POST", { name: "Encrypted studio", projectType: "villa-community" }, csrfToken));
        assert.equal(created.response.status, 201);
        assert.match(created.body.id, /^[a-f0-9]{32}$/);
        assert.equal(created.body.name, "Encrypted studio");
        assert.equal(created.body.projectType, "villa-community");
        assert.equal(created.body.revision, 0);
        projectId = created.body.id;
        const design = JSON.stringify({ walls: [{ x: 12, y: 8 }], note: "confidential design" });
        const saved = await client.json<{
            ok: boolean;
            revision: number;
        }>(`/api/projects/${projectId}`, jsonInit("PATCH", { designData: design, baseRevision: 0 }, csrfToken));
        assert.equal(saved.response.status, 200);
        assert.equal(saved.body.ok, true);
        assert.equal(saved.body.revision, 1);
        const stored = await db.prepare("SELECT design_data FROM projects WHERE id = ?").get(projectId) as {
            design_data: string;
        };
        assert.notEqual(stored.design_data, design);
        assert.equal(stored.design_data.includes("confidential design"), false);
        const encrypted = JSON.parse(stored.design_data) as {
            iv: unknown;
            tag: unknown;
            data: unknown;
        };
        assert.equal(typeof encrypted.iv, "string");
        assert.equal(typeof encrypted.tag, "string");
        assert.equal(typeof encrypted.data, "string");
        const read = await client.json<{
            id: string;
            design: {
                walls: Array<{
                    x: number;
                    y: number;
                }>;
                note: string;
            };
            revision: number;
        }>(`/api/projects/${projectId}`);
        assert.equal(read.response.status, 200);
        assert.deepEqual(read.body.design, JSON.parse(design));
        assert.equal(read.body.revision, 1);
    });
    await t.test("reports a project revision conflict", async () => {
        const conflict = await client.json<{
            error: string;
            code: string;
            currentRevision: number;
        }>(`/api/projects/${projectId}`, jsonInit("PATCH", { designData: JSON.stringify({ walls: [] }), baseRevision: 0 }, csrfToken));
        assert.equal(conflict.response.status, 409);
        assert.equal(conflict.body.code, "REVISION_CONFLICT");
        assert.equal(conflict.body.currentRevision, 1);
    });
    let snapshotId = "";
    await t.test("creates, lists, and restores an encrypted project snapshot", async () => {
        const snapshot = await client.json<{
            id: string;
            name: string;
            projectType: string;
            widthMm: number;
            depthMm: number;
            createdAt: number;
        }>(`/api/projects/${projectId}/revisions`, jsonInit("POST", { name: "Initial concept" }, csrfToken));
        assert.equal(snapshot.response.status, 201);
        assert.match(snapshot.body.id, /^[a-f0-9]{32}$/);
        assert.equal(snapshot.body.name, "Initial concept");
        assert.equal(snapshot.body.projectType, "villa-community");
        snapshotId = snapshot.body.id;
        const listed = await client.json<{
            revisions: Array<{
                id: string;
                name: string;
                projectType: string;
                widthMm: number;
                depthMm: number;
                createdAt: number;
            }>;
        }>(`/api/projects/${projectId}/revisions`);
        assert.equal(listed.response.status, 200);
        assert.equal(listed.body.revisions.length, 1);
        assert.deepEqual(listed.body.revisions[0], snapshot.body);
        const changed = await client.json<{
            ok: boolean;
            revision: number;
        }>(`/api/projects/${projectId}`, jsonInit("PATCH", { designData: JSON.stringify({ walls: [{ x: 99, y: 99 }], note: "temporary design" }), baseRevision: 1 }, csrfToken));
        assert.equal(changed.response.status, 200);
        assert.equal(changed.body.revision, 2);
        const restored = await client.json<{
            ok: boolean;
            revision: number;
            name: string;
            projectType: string;
            widthMm: number;
            depthMm: number;
            design: {
                walls: Array<{
                    x: number;
                    y: number;
                }>;
                note: string;
            };
        }>(`/api/projects/${projectId}/revisions/${snapshotId}/restore`, jsonInit("POST", { baseRevision: 2 }, csrfToken));
        assert.equal(restored.response.status, 200);
        assert.equal(restored.body.ok, true);
        assert.equal(restored.body.revision, 3);
        assert.equal(restored.body.name, "Initial concept");
        assert.equal(restored.body.projectType, "villa-community");
        assert.deepEqual(restored.body.design, { walls: [{ x: 12, y: 8 }], note: "confidential design" });
        const read = await client.json<{
            design: unknown;
            revision: number;
        }>(`/api/projects/${projectId}`);
        assert.equal(read.response.status, 200);
        assert.equal(read.body.revision, 3);
        assert.deepEqual(read.body.design, { walls: [{ x: 12, y: 8 }], note: "confidential design" });
    });
    let shareLinkId = "";
    await t.test("pins a saved revision through edits and restores, then revokes the link", async () => {
        const sharePath = `/api/projects/${projectId}/share-links`;
        const anonymous = new CookieClient();
        const stale = await client.json<{ code: string }>(sharePath, jsonInit("POST", { baseRevision: 2 }, csrfToken));
        assert.equal(stale.response.status, 409);
        assert.equal(stale.body.code, "REVISION_CONFLICT");
        const created = await client.json<{
            id: string;
            token: string;
            expiresAt: number;
            url: string;
            pinnedRevision: number;
        }>(sharePath, jsonInit("POST", { expiresInHours: 1, baseRevision: 3 }, csrfToken));
        assert.equal(created.response.status, 201);
        assert.match(created.body.id, /^[a-f0-9]{32}$/);
        assert.match(created.body.token, /^[a-f0-9]{64}$/);
        assert.equal(created.body.url, `/share/${created.body.token}`);
        assert.equal(created.body.pinnedRevision, 3);
        shareLinkId = created.body.id;
        const stored = await db.prepare("SELECT pinned_project FROM project_share_links WHERE id = ?").get(shareLinkId) as { pinned_project: string };
        assert.equal(stored.pinned_project.includes("confidential design"), false);
        const publicPath = `/api/share/${created.body.token}`;
        const shared = await anonymous.json<{
            id: string;
            name: string;
            projectType: string;
            design: {
                walls: Array<{
                    x: number;
                    y: number;
                }>;
                note: string;
            };
            readOnly: boolean;
            expiresAt: number;
            revision: number;
            pinnedRevision: number;
            hasPhoto: boolean;
        }>(publicPath);
        assert.equal(shared.response.status, 200);
        assert.equal(shared.body.id, projectId);
        assert.equal(shared.body.name, "Encrypted studio");
        assert.equal(shared.body.projectType, "villa-community");
        assert.deepEqual(shared.body.design, { walls: [{ x: 12, y: 8 }], note: "confidential design" });
        assert.equal(shared.body.readOnly, true);
        assert.equal(shared.body.expiresAt, created.body.expiresAt);
        assert.equal(shared.body.revision, 3);
        assert.equal(shared.body.pinnedRevision, 3);
        assert.equal(shared.body.hasPhoto, false);
        assert.equal(shared.response.headers.get("cache-control"), "private, no-store");
        const edited = await client.json<{ revision: number }>(`/api/projects/${projectId}`, jsonInit("PATCH", {
            name: "New working title", widthMm: 7200, designData: JSON.stringify({ walls: [], note: "working change" }), baseRevision: 3,
        }, csrfToken));
        assert.equal(edited.response.status, 200);
        assert.equal(edited.body.revision, 4);
        assert.deepEqual((await anonymous.json(publicPath)).body, shared.body);
        const restored = await client.json<{ revision: number }>(`/api/projects/${projectId}/revisions/${snapshotId}/restore`, jsonInit("POST", { baseRevision: 4 }, csrfToken));
        assert.equal(restored.response.status, 200);
        assert.equal(restored.body.revision, 5);
        assert.deepEqual((await anonymous.json(publicPath)).body, shared.body);
        const links = await client.json<{
            links: Array<{
                id: string;
                expiresAt: number;
                revokedAt: number | null;
                createdAt: number;
                active: boolean;
                pinnedRevision: number;
            }>;
        }>(`/api/projects/${projectId}/share-links`);
        assert.equal(links.response.status, 200);
        assert.equal(links.body.links.length, 1);
        assert.equal(links.body.links[0]?.id, shareLinkId);
        assert.equal(links.body.links[0]?.active, true);
        assert.equal(links.body.links[0]?.revokedAt, null);
        assert.equal(links.body.links[0]?.pinnedRevision, 3);
        const revoked = await client.json<{
            ok: boolean;
        }>(`/api/projects/${projectId}/share-links/${shareLinkId}`, { method: "DELETE", headers: { "x-csrf-token": csrfToken } });
        assert.equal(revoked.response.status, 200);
        assert.equal(revoked.body.ok, true);
        const invalid = await client.json<{
            error: string;
        }>(`/api/share/${created.body.token}`);
        assert.equal(invalid.response.status, 404);
        assert.equal(invalid.body.error, "Share link is invalid or expired");
        const revokedLinks = await client.json<{
            links: Array<{
                id: string;
                revokedAt: number | null;
                active: boolean;
            }>;
        }>(`/api/projects/${projectId}/share-links`);
        assert.equal(revokedLinks.response.status, 200);
        assert.equal(revokedLinks.body.links[0]?.id, shareLinkId);
        assert.equal(typeof revokedLinks.body.links[0]?.revokedAt, "number");
        assert.equal(revokedLinks.body.links[0]?.active, false);
    });
    await t.test("labels pre-existing links as live and preserves their current view", async () => {
        const { sha256Hex } = await import("../src/crypto.js");
        const oldToken = randomBytes(32).toString("hex");
        const oldId = randomBytes(16).toString("hex");
        const createdAt = Math.floor(Date.now() / 1000);
        await db.prepare(`INSERT INTO project_share_links (id, project_id, user_id, token_hash, expires_at, created_at)
            SELECT ?, id, user_id, ?, ?, ? FROM projects WHERE id = ?`).run(oldId, sha256Hex(oldToken), createdAt + 3600, createdAt, projectId);
        const legacy = await new CookieClient().json<{ revision: number; pinnedRevision: null }>(`/api/share/${oldToken}`);
        assert.equal(legacy.response.status, 200);
        assert.equal(legacy.body.revision, 5);
        assert.equal(legacy.body.pinnedRevision, null);
        const legacyDecision = await client.json<{ code: string }>(`/api/share/${oldToken}/decision`, jsonInit("POST", { decision: "approved", revision: legacy.body.revision }, csrfToken));
        assert.equal(legacyDecision.response.status, 409);
        assert.equal(legacyDecision.body.code, "PINNED_REVIEW_REQUIRED");
        const revoked = await client.json(`/api/projects/${projectId}/share-links/${oldId}`, { method: "DELETE", headers: { "x-csrf-token": csrfToken } });
        assert.equal(revoked.response.status, 200);
    });
    await t.test("creates and lists collaboration items with CSRF protection", async () => {
        const blocked = await client.json<{
            error: string;
        }>(`/api/collaboration/${projectId}/items`, jsonInit("POST", { kind: "comment", body: "Blocked item" }));
        assert.equal(blocked.response.status, 403);
        assert.equal(blocked.body.error, "Invalid CSRF token");
        const created = await client.json<{
            id: string;
            kind: string;
            status: string;
            createdAt: number;
            updatedAt: number;
        }>(`/api/collaboration/${projectId}/items`, jsonInit("POST", { kind: "comment", body: "Review the entryway" }, csrfToken));
        assert.equal(created.response.status, 201);
        assert.match(created.body.id, /^[a-f0-9]{32}$/);
        assert.equal(created.body.kind, "comment");
        assert.equal(created.body.status, "open");
        assert.equal(typeof created.body.createdAt, "number");
        assert.equal(created.body.updatedAt, created.body.createdAt);
        const listed = await client.json<{
            items: Array<{
                id: string;
                kind: string;
                status: string;
                createdAt: number;
                updatedAt: number;
            }>;
        }>(`/api/collaboration/${projectId}/items`);
        assert.equal(listed.response.status, 200);
        assert.equal(listed.body.items.length, 1);
        assert.equal(listed.body.items[0].id, created.body.id);
        assert.equal(listed.body.items[0].kind, "comment");
        assert.equal(listed.body.items[0].status, "open");
        assert.equal(listed.body.items[0].createdAt, created.body.createdAt);
        assert.equal(listed.body.items[0].updatedAt, created.body.updatedAt);
    });
    await t.test("creates and confirms a demo payment without provider calls", async () => {
        const plans = await client.json<{
            isDemo: boolean;
            methods: Array<{
                method: string;
                provider: string;
            }>;
        }>("/api/payments/plans");
        assert.equal(plans.response.status, 200);
        assert.equal(plans.body.isDemo, true);
        assert.equal(plans.body.methods.some((method) => method.method === "card" && method.provider === "demo"), true);
        const created = await client.json<{
            paymentId: string;
            provider: string;
            demo: boolean;
            checkoutUrl: string | null;
            method: string;
            providerOrderId: string;
        }>("/api/payments/create", jsonInit("POST", { planId: "pro", method: "card" }, csrfToken));
        assert.equal(created.response.status, 201);
        assert.match(created.body.paymentId, /^[a-f0-9]{32}$/);
        assert.equal(created.body.provider, "demo");
        assert.equal(created.body.demo, true);
        assert.equal(created.body.checkoutUrl, null);
        assert.equal(created.body.method, "card");
        assert.equal(created.body.providerOrderId, `demo_${created.body.paymentId}`);
        const confirmed = await client.json<{
            ok: boolean;
        }>("/api/payments/confirm-demo", jsonInit("POST", { paymentId: created.body.paymentId }, csrfToken));
        assert.equal(confirmed.response.status, 200);
        assert.equal(confirmed.body.ok, true);
        const payment = await client.json<{
            payment: {
                id: string;
                provider: string;
                plan: string;
                status: string;
            };
        }>(`/api/payments/${created.body.paymentId}`);
        assert.equal(payment.response.status, 200);
        assert.equal(payment.body.payment.id, created.body.paymentId);
        assert.equal(payment.body.payment.provider, "demo");
        assert.equal(payment.body.payment.plan, "pro");
        assert.equal(payment.body.payment.status, "paid");
    });
    await t.test("validates, reads, and removes a project photo", async () => {
        const invalidForm = new FormData();
        invalidForm.set("photo", new Blob([Buffer.from("not an image")], { type: "image/png" }), "not-image.png");
        const invalid = await client.request(`/api/projects/${projectId}/photo`, {
            method: "POST",
            headers: { "x-csrf-token": csrfToken },
            body: invalidForm,
        });
        const invalidBody = (await invalid.json()) as {
            error: string;
        };
        assert.equal(invalid.status, 415);
        assert.equal(invalidBody.error, "Unsupported file type. Use PNG, JPEG, WebP or GIF.");
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
        const form = new FormData();
        form.set("photo", new Blob([png], { type: "image/png" }), "site.png");
        const uploaded = await client.json<{
            ok: boolean;
            fileId: string;
        }>(`/api/projects/${projectId}/photo`, {
            method: "POST",
            headers: { "x-csrf-token": csrfToken },
            body: form,
        });
        assert.equal(uploaded.response.status, 200);
        assert.equal(uploaded.body.ok, true);
        assert.match(uploaded.body.fileId, /^[a-f0-9]{32}$/);
        const photo = await client.request(`/api/projects/${projectId}/photo`);
        assert.equal(photo.status, 200);
        assert.equal(photo.headers.get("content-type"), "image/png");
        assert.deepEqual(Buffer.from(await photo.arrayBuffer()), png);
        const deleted = await client.json<{
            ok: boolean;
        }>(`/api/projects/${projectId}`, {
            method: "DELETE",
            headers: { "x-csrf-token": csrfToken },
        });
        assert.equal(deleted.response.status, 200);
        assert.equal(deleted.body.ok, true);
        const missingPhoto = await client.json<{
            error: string;
        }>(`/api/projects/${projectId}/photo`);
        assert.equal(missingPhoto.response.status, 404);
        assert.ok(missingPhoto.body.error === "No photo" || missingPhoto.body.error === "Project not found");
    });
    await t.test("preserves tenant base seats and rejects unverified commercial grants", async () => {
        // 1. Create organization
        const orgRes = await client.json<{
            id: string;
        }>("/api/organizations", jsonInit("POST", { name: "Nexus Engineering Corp" }, csrfToken));
        assert.equal(orgRes.response.status, 201);
        const orgId = orgRes.body.id;
        // 2. Query default entitlement and billing info
        const initialBilling = await client.json<{
            entitlement: {
                plan: string;
                status: string;
                baseSeats: number;
                paidSeats: number;
                totalSeats: number;
                seatsUsed: number;
                seatsAvailable: number;
                canAddMember: boolean;
                isDelinquent: boolean;
            };
            subscription: {
                plan: string;
                status: string;
                totalSeats: number;
            };
            transitions: Array<{
                idempotencyKey: string;
                action: string;
            }>;
        }>(`/api/organizations/${orgId}/billing`);
        assert.equal(initialBilling.response.status, 200);
        assert.equal(initialBilling.body.entitlement.plan, "standard");
        assert.equal(initialBilling.body.entitlement.status, "active");
        assert.equal(initialBilling.body.entitlement.baseSeats, 5);
        assert.equal(initialBilling.body.entitlement.paidSeats, 0);
        assert.equal(initialBilling.body.entitlement.totalSeats, 5);
        assert.equal(initialBilling.body.entitlement.seatsUsed, 1); // Owner
        assert.equal(initialBilling.body.entitlement.seatsAvailable, 4);
        assert.equal(initialBilling.body.entitlement.canAddMember, true);
        assert.equal(initialBilling.body.entitlement.isDelinquent, false);
        // A count alone cannot grant capacity or silently accept replacement terms.
        const seatRes = await client.json<{
            error: string;
        }>(`/api/organizations/${orgId}/billing/seats`, jsonInit("POST", { idempotencyKey: "test_idem_seats_001", targetPaidSeats: 10 }, csrfToken));
        assert.equal(seatRes.response.status, 400);
        // Demo mode supplies no real tenant product, including repeated requests.
        for (let attempt = 0; attempt < 2; attempt++) {
            const unavailable = await client.json<{
                code: string;
            }>(`/api/organizations/${orgId}/billing/seats`, jsonInit("POST", { idempotencyKey: "test_idem_seats_001", targetPaidSeats: 10, acceptTermReplacement: true }, csrfToken));
            assert.equal(unavailable.response.status, 503);
            assert.equal(unavailable.body.code, "billing_unconfigured");
        }
        const subRes = await client.json<{
            code: string;
        }>(`/api/organizations/${orgId}/billing/subscribe`, jsonInit("POST", { idempotencyKey: "test_idem_sub_001", plan: "enterprise" }, csrfToken));
        assert.equal(subRes.response.status, 409);
        assert.equal(subRes.body.code, "payment_required");
        // Personal demo payments cannot be repurposed to activate tenant seats.
        const orgPayment = await client.json<{
            code: string;
        }>("/api/payments/create", jsonInit("POST", { planId: "studio", method: "card", organizationId: orgId }, csrfToken));
        assert.equal(orgPayment.response.status, 409);
        assert.equal(orgPayment.body.code, "tenant_checkout_required");
        for (const action of ["cancel", "reactivate"]) {
            const closed = await client.json<{
                code: string;
            }>(`/api/organizations/${orgId}/billing/${action}`, jsonInit("POST", { idempotencyKey: `unverified_${action}` }, csrfToken));
            assert.equal(closed.response.status, 409);
            assert.equal(closed.body.code, "verified_term_required");
        }
        // All rejected requests leave capacity and receipt/transition history intact.
        const updatedBilling = await client.json<{
            entitlement: {
                paidSeats: number;
                effectivePaidSeats: number;
                totalSeats: number;
                hasVerifiedPayment: boolean;
            };
            orders: unknown[];
            transitions: unknown[];
        }>(`/api/organizations/${orgId}/billing`);
        assert.equal(updatedBilling.response.status, 200);
        assert.equal(updatedBilling.body.entitlement.paidSeats, 0);
        assert.equal(updatedBilling.body.entitlement.effectivePaidSeats, 0);
        assert.equal(updatedBilling.body.entitlement.totalSeats, 5);
        assert.equal(updatedBilling.body.entitlement.hasVerifiedPayment, false);
        assert.equal(updatedBilling.body.orders.length, 0);
        assert.equal(updatedBilling.body.transitions.length, 0);
    });
    await t.test("organization projects leave the personal free-plan slot available", async () => {
        const { body: { user } } = await client.json<{ user: { id: string } }>("/api/auth/me");
        await db.prepare("UPDATE users SET plan='free',plan_expires_at=NULL WHERE id=?").run(user.id);
        const newProject = () => client.json<{ id: string }>("/api/projects", jsonInit("POST", { name: "Plan quota fixture" }, csrfToken));
        const shared = await newProject();
        assert.equal(shared.response.status, 201);
        const tenant = await client.json<{ id: string }>("/api/organizations", jsonInit("POST", { name: "Design practice" }, csrfToken));
        assert.equal(tenant.response.status, 201);
        const bound = await client.request(`/api/organizations/${tenant.body.id}/projects`, jsonInit("POST", { projectId: shared.body.id }, csrfToken));
        assert.equal(bound.status, 200);
        assert.equal((await newProject()).response.status, 201);
        assert.equal((await newProject()).response.status, 403);
        for (const archived of [true, false]) {
            const patch = await client.json(`/api/projects/${shared.body.id}`, jsonInit("PATCH", { archived }, csrfToken));
            assert.equal(patch.response.status, 200, JSON.stringify(patch.body));
        }
    });
});
