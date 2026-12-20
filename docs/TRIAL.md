# Groundwork practice sessions

Use the verified trial alias at https://groundwork-trial-jitin5.vercel.app/trial after the release checks below pass. The dedicated address should open Groundwork directly, without a Vercel account. Keep all other preview addresses protected. Never share a hosting login, access token or database account. Every participant must sign in with their own Groundwork account, including for temporary drawings and practice. Sign out after each session.

Use **Sign out** on the study picker or in the drawing toolbar. Download any permitted trial files first. Signing out clears the practice drawing, its versions and any unsaved feedback. The account backup does not include these temporary items. If you see an error, keep control of the device and retry. Confirm that reopening `/trial` shows login, then close the temporary browser profile. Handle downloads separately. A normal local studio drawing can remain on the device across sign-ins, so use a clean browser profile for each participant.

## Before a session

1. Confirm that the preview commit matches the green CI run and the release file. Check `/api/health` for HTTP 200, `ok: true`, `trial: true`, and `billing: false`. Keep the production address out of invitations.
2. Use an empty, temporary browser profile. Choose a synthetic study. No client drawings, addresses, confidential material or real payments. This is a schematic exercise. Have qualified professionals review any subsequent real work.
3. The owner facilitates the first pilot by appointment. Give the participant the date, local time, time zone and private appointment channel beforehand. Support and incident acknowledgement are available in that session only. If the owner is absent, postpone. Do not offer unattended trials or promise after-hours coverage.
4. Explain that the browser discards the practice drawing when the tab reloads. Downloaded files remain on the device. The optional feedback checkbox starts a record in the current tab. Leave it off to practice without a report. Normal hosting requests and application health checks can still be logged.

## Facilitator script

Ask the participant to inspect a dimension, carry out the task printed beside their chosen study, then compare versions and recover a local copy. Allow an unaided attempt before offering help. Ask what changed and what they expected to happen. Distinguish a blocked task from one completed with help.

Use a participant-controlled device and a clean browser profile. Before sign-in, explain that account details, authentication and service logs are separate from private feedback. Ask verbally whether the participant wants to begin. A refusal or withdrawal ends the exercise. Do not collect files, identifying notes, screenshots, screen recordings, names or copies of feedback. No research material is retained by the facilitator.

Feedback is off by default. **Trial guide** offers **Discard feedback and stop recording**. If a participant saves a private copy on their own device, it remains under their control. Discarding the form does not delete downloads. Explain how to sign out and confirm a fresh login is required. If an issue would require identifiable evidence, pause the pilot and reproduce separately with synthetic data.

Stop if unrelated data appears, the site asks for a payment, a save silently loses work, or the participant wants to withdraw. Suspend further sessions on a reproducible loss or privacy issue. For a separately reproduced synthetic issue, record only the build, browser, sample and reproduction steps. Reproduce with synthetic inputs, fix, repeat the failing check and review before resuming.

## Engineering verification

Build both packages with the pinned toolchain in CI. Run the ordinary suite, then `npm run test:postgres-flow -- --trial` against the disposable engine. Use `GROUNDWORK_PLAYWRIGHT_MODULE` pointing to Playwright's index.mjs and install Chromium and WebKit. Run `node scripts/trial-check.mjs`. Set `GROUNDWORK_REVIEW_EVIDENCE` to an output path outside the source tree.

For additional UI cases run `python3 scripts/train-room-gan.py /tmp/groundwork-cases 161219` with NumPy installed. Then run `GROUNDWORK_GAN_CASES=/tmp/groundwork-cases/gan-cases.json node scripts/measurement-browser-check.mjs`. Retain the seed, generated inputs, test report and failing cases. This generator samples viewport widths and wall lengths. Only actual sessions can measure human success and preference.

## Isolation

Only use the designated test project. Apply the reviewed migration set in order through the trial schema transformer. Verify the schema version and role permissions before connecting the preview. Use a dedicated runtime login with no administration privileges. Scope test secrets to the selected preview branch, use an independent encryption key, and omit admin credentials. Require `GROUNDWORK_TRIAL=1` and `PAYMENTS_MODE=disabled`. Never expose a development OTP in a hosted preview. Before any account-based trial, independently verify the test mail channel, identity checks, recovery, and revocation.

Allow only the reviewed trial alias through Vercel Deployment Protection Exceptions. Set its exact HTTPS origin on the preview branch. Never turn off protection project-wide. To withdraw a candidate, revoke that exception first and verify that the alias is protected from a private browser. Review the branch through normal CI before assigning a replacement. Keep test data and recovery material private pending the owner's disposition. A failed preview never authorizes a production promotion.

## Group sessions

Before inviting a group, check the address in a clean browser with no Vercel cookies. Verify that a new visitor sees Groundwork login, a signed-out projects request returns 401, and the facilitator can sign in with a new email code, open a study, sign out and see login again. Pause entry on email delays, repeated throttling, 5xx responses or a failed sign-out. Never ask for a participant’s password or code. For up to 40 participants, use small arrival groups and confirm access before starting the shared exercise.

The CI PostgreSQL job runs `node --import tsx scripts/trial-capacity.mjs --postgres` on an isolated runner. For a local smoke test run `node --import tsx scripts/trial-capacity.mjs --sqlite`. Each cohort of 40, 50 and 100 independent clients shares an IP and starts each operation together. The runner checks sign-up and sign-in using local codes, saved synthetic projects across five study types, isolation and sign-out. An unexpected response or mismatched drawing fails the run. The assistant, mail transport, hosting edge and external database pooler are outside this test. Timings in the job logs measure the runner environment only. Do not direct this script at a hosted deployment.

## Private live monitor

1. As facilitator, open [Trial monitor](https://groundwork-trial-jitin5.vercel.app/trial/monitor) and sign in to Groundwork with the verified host account. Register the host account first if necessary. Only the dedicated preview branch has `GROUNDWORK_TRIAL_MONITOR_OWNER_SHA256`, the SHA-256 digest of the host’s trimmed lower-case email. Access also requires a valid session and verified address. This role controls only the trial monitor.
2. Select **Start session** shortly before the appointment. **Copy group link** gives the participant address for this group. Share it privately with the intended 40 participants. The ordinary practice link does not enable monitoring. Anyone with the group link and an individual verified trial account can join, so verify the headcount with the group. The host is excluded.
3. Participants use fresh browser profiles and sign in after the session begins. Choosing **Join monitored session** includes their account. They can choose private practice instead. An existing session must sign out and sign in again for the new sign-in metric. No password, code, drawing, file or feedback is sent to the dashboard.
4. Keep the monitor visible. It refreshes every 15 seconds. **Active editors** includes recently editing accounts even if they signed in before the group started. **Active with new sign-in** counts distinct joined accounts with valid sessions started during the group, an editor signal within 90 seconds and a reported change within 120 seconds. The client reports visibility every 25 seconds while the editor is in use and batches edit signals. This is a recent-activity measure, not proof of each edit, sustained user attention or inbox delivery. The 30-minute timer follows the 40th longest uninterrupted eligible session across unique accounts. Pauses may reset the timer. Ask participants to confirm the drawing behaves correctly.
5. Check the service counters and [Vercel logs](https://vercel.com/jitin5/groundwork/logs) during the appointment. Counters include other traffic on the test project. They are best effort and can miss failures before requests reach the API. Stop for a privacy issue, lost work or failed sign-out. Record totals only. Use **Download counts** during overlap and again after sign-out. The report excludes the group address and all participant identifiers. Tab peaks reset on reload.
6. **End session → End and clear** invalidates the link and deletes the group state. This does not sign participants out. Confirm participants signed out of Groundwork. A group expires automatically after two hours and expired state is cleared during subsequent telemetry cleanup. Standard login and service records are separate. No real users should be generated for a test on the live deployment.

Use `node scripts/trial-monitor-check.mjs` with the Playwright module and compiled packages to check host and participant behavior in isolated browsers. The capacity job exercises simulated group events and distinct counts over a disposable database.
