# Groundwork practice sessions

Use `/trial` on a protected, verified preview. A facilitator can open a session on an authorized device. Never share the hosting login or the database account. Every participant must sign in with their own Groundwork account, including for temporary drawings and practice. Sign out after each session.

Use **Sign out** on the study picker or in the drawing toolbar. Download any permitted trial files first. Signing out clears the practice drawing, its versions and any unsaved feedback. The account backup does not include these temporary items. If you see an error, keep control of the device and retry. Confirm that reopening `/trial` shows login, then close the temporary browser profile. Handle downloads separately. A normal local studio drawing can remain on the device across sign-ins, so use a clean browser profile for each participant.

## Before a session

1. Confirm that the preview commit matches the green CI run and the release file. Check `/api/health` for HTTP 200, `ok: true`, `trial: true`, and `billing: false`. Keep the production address out of invitations.
2. Use an empty, temporary browser profile. Choose a synthetic study. No client drawings, addresses, confidential material or real payments. This is a schematic exercise. Have qualified professionals review any subsequent real work.
3. The owner facilitates the first pilot by appointment. Give the participant the date, local time, time zone and private appointment channel beforehand. Support and incident acknowledgement are available in that session only. If the owner is absent, postpone. Do not offer unattended trials or promise after-hours coverage.
4. Explain that the browser discards the practice drawing when the tab reloads. Downloaded files remain on the device. The optional feedback checkbox starts a record in the current tab. Leave it off to practice without a report. Normal hosting requests and application health checks can still be logged.

## Facilitator script

Ask the participant to inspect a dimension, carry out the task printed beside their chosen study, then compare versions and recover a local copy. Allow an unaided attempt before offering help. Ask what changed and what they expected to happen. Distinguish a blocked task from one completed with help.

Use a participant-controlled device with authorized preview access. Before sign-in, explain that account details, authentication and service logs are separate from private feedback. Ask verbally whether the participant wants to begin. A refusal or withdrawal ends the exercise. Do not collect files, identifying notes, screenshots, screen recordings, names or copies of feedback. No research material is retained by the facilitator.

Feedback is off by default. **Trial guide** offers **Discard feedback and stop recording**. If a participant saves a private copy on their own device, it remains under their control. Discarding the form does not delete downloads. Explain how to sign out and confirm a fresh login is required. If an issue would require identifiable evidence, pause the pilot and reproduce separately with synthetic data.

Stop if unrelated data appears, the site asks for a payment, a save silently loses work, or the participant wants to withdraw. Suspend further sessions on a reproducible loss or privacy issue. For a separately reproduced synthetic issue, record only the build, browser, sample and reproduction steps. Reproduce with synthetic inputs, fix, repeat the failing check and review before resuming.

## Engineering verification

Build both packages with the pinned toolchain in CI. Run the ordinary suite, then `npm run test:postgres-flow -- --trial` against the disposable engine. Use `GROUNDWORK_PLAYWRIGHT_MODULE` pointing to Playwright's index.mjs and install Chromium and WebKit. Run `node scripts/trial-check.mjs`. Set `GROUNDWORK_REVIEW_EVIDENCE` to an output path outside the source tree.

For additional UI cases run `python3 scripts/train-room-gan.py /tmp/groundwork-cases 161219` with NumPy installed. Then run `GROUNDWORK_GAN_CASES=/tmp/groundwork-cases/gan-cases.json node scripts/measurement-browser-check.mjs`. Retain the seed, generated inputs, test report and failing cases. This generator samples viewport widths and wall lengths. Only actual sessions can measure human success and preference.

## Isolation

Only use the designated test project. Apply the reviewed migration set in order through the trial schema transformer. Verify the schema version and role permissions before connecting the preview. Use a dedicated runtime login with no administration privileges. Scope test secrets to the selected preview branch, use an independent encryption key, and omit admin credentials. Require `GROUNDWORK_TRIAL=1` and `PAYMENTS_MODE=disabled`. Never expose a development OTP in a hosted preview. Before any account-based trial, independently verify the test mail channel, identity checks, recovery, and revocation.

Keep protected preview access in place. To withdraw a candidate, stop access to its preview and revert the affected branch commit through normal CI. Keep test data and recovery material private pending the owner's disposition. A failed preview never authorizes a production promotion.
