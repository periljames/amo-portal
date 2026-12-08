# Organisational authority verification — local implementation

Acceptance remains incomplete. Backend, frontend and verification phases are all in progress. This report supersedes the initial checkpoint that described frontend work and testing as not started.

Delivery is the local checkout on `feat/enterprise-organisation-authority-qms`. The earlier draft PR is historical context; no further remote publication is part of this work. The user's `.gitignore` edit is retained.

## Implemented locally

- Accounts effective grants, dated decision mandates, bounded delegation and explicit scope denials; verified timed Admin View retains full defined tenant capabilities and records the actual actor/session for administrative decisions.
- Workforce current and retained historical topology, dated appointments, governed mutations, future appointment reconciliation, empty-organisation templates and atomic optional employee appointment during account creation.
- Persistent versioned policies, approval instances, assignments and immutable decisions; audit programme review and executive approval use source revisions, independent reviewers, quorum and existing Tasks/Notifications/outbox.
- CAR, personnel authorization, management review and document decision gates use the shared authority owner alongside their existing domain evidence requirements. Their complete lifecycle coverage is still subject to acceptance.
- Organisation, authority, policy, delegation, onboarding, role workspaces, assigned decisions and programme approval interfaces. QMS route capability projection comes from the server.

## Recorded checks

Historical logs are retained under `.runtime-logs/` locally and are not release artifacts.

| Check | Recorded result | Evidence |
| --- | --- | --- |
| Broad backend checkpoint | 189 passed, 1 failed, 3 skipped; stale offboarding test mock subsequently corrected | `governance-final-backend-tests.log` |
| Offboarding/authority/notifications follow-up | 65 passed | `governance-final-fix-tests.log` |
| CAR, authority and tenant isolation | 44 passed | `governance-car-tests.log` |
| Real PostgreSQL Workforce governance | 2 passed, transaction rollback fixtures | `governance-postgres-tests.log` |
| Optimized frontend compilation | Successful Vite build | `governance-frontend-build-final.log` |
| Whitespace | `git diff --check` successful on resumption | Local command |

The resumed broader backend run passed 118 tests with six skipped (`governance-resume-final-backend-tests.log`). TypeScript build completed with exit code 0 (`governance-resume-tsc.log`). A dated invitation-expiry test initially failed because its fixed expiry had become past; its test clock is now fixed and the programme/CAR follow-up passed 45 tests. The current optimized build also passed (`governance-resume-frontend-build.log`). No frontend automated test suite has been run. Compilation is not functional acceptance.

## Local database changes

Forward migrations cover authority/workflow persistence, document approval capability registration, append-only topology history, notification status width, tenant ownership mapping for group memberships and persistent document-tenant bootstrap. Last applied head: `org_dms_tenant_261203`. No grants, mandates or historical decisions were fabricated for operational tenants. PostgreSQL rollback probes checked topology capture, immutability and foreign-tenant RLS isolation. Full concurrent security acceptance remains outstanding.

## Live browser evidence

All frontend functional verification uses Chrome on this computer against localhost. The isolated tenant is explicitly named `LOCAL GOVERNANCE ACCEPTANCE — FICTITIOUS`.

- Existing Admin View activated and all three workspaces appeared.
- Programme `ID-V7WK9SRG` created through the live interface. Readiness first blocked missing coverage. Only fixture data preparation completed the missing coverage.
- Live submission produced a durable pending independent review assignment.
- Normal manager signed in without Admin View, opened the actual assigned decision and completed Quality review. The source advanced to final executive approval; manager did not receive the final approval action.
- Normal executive gave final approval through the live source interface on resumption. The programme became Approved, the workflow showed approved with no pending reviewers, and retained history increased to five events. The executive had no publish action.
- Live dark-theme approval cards were readable. The onboarding option expanded and loaded actual units, positions, effective date, base and the current manager preview; no new account was submitted. Organisation search found the actual manager, and selected details showed the dated appointment reporting to the executive. Authority policy and effective-access screens loaded. Admin View was reactivated on the fixture administrator and verified active.

On resumption the old services were stopped. The supervised API/workers and static frontend gateway were started again; API readiness and database connectivity were confirmed. The browser session had expired and returned to sign-in.

## Outstanding acceptance

Complete remaining current-build live verification; broader QMS record-scope consumers and lifecycle adapters; DMS/personnel acceptance; multiple organisation patterns and external access matrix; concurrency, scale, navigation and CI checks; final requirement-by-requirement consolidation. Historical topology before its first retained baseline is explicitly unavailable. The requested rich text editor remains deferred while these governance phases are completed.

Do not describe this programme as production-ready or all three phases complete.

## Resumption defects corrected

Live executive acceptance exposed an unrelated general-audit read dependency on a controlled transition. It now uses the writer tenant context and the record-scoped assigned mandate; a request-level regression covers both assignment acceptance and mandate denial. Appointment reconciliation had also narrowed existing unscoped grants to home-department scope. It now preserves explicit scope while updating compatibility fields; the isolated fixture grants were restored to their original seed values, with no operational tenant grant changed. The database head was independently confirmed as `org_group_tenant_261127`. A narrow-window Control Room heading wrap was corrected and verified live. Programme publication succeeded live: source Active, six retained history events. Deep links now retain their revision through list loading; a missing revision visibly returned not found, with readable dark-theme error contrast.

## Additional acceptance and compact forms

- Current dashboard work now queries owned open Tasks and active approval sources rather than treating historical unread notices as unfinished work. Live reload showed no current action after publication while the notification remained unread. The dashboard/authority follow-up passed 37 tests.
- Delegation checks cover active delegation, expiry, revocation, inactive source, revoked source mandate, expired recipient grant and record-type scope. Replacement checks verify pending work moves to the new holder while completed review history stays unchanged. The combined authority/dashboard/manuals follow-up passed 43 tests (`governance-resume-dms-backend-tests.log`).
- Live DMS home opened under Admin View. Initial PDF inspection exposed concurrent lazy document-tenant creation, which timed out on a unique index. The forward bootstrap migration was applied; an independent PostgreSQL rollback probe confirmed a newly inserted AMO receives exactly one document tenant and both disappear on rollback. No document or authority was fabricated by the migration.
- Following the user's form-design instruction, DMS intake prefills from source metadata and the current account, collapses revision details and uses theme-aware modal surfaces. Live PDF intake created draft `ID-9P32QFXS`; live workflow creation and submission advanced it to Technical Review, version 2. No operational document was used.
- Live onboarding confirmed the unit resolves from the stored department, selecting a position fills its profile/title, locks the derived profile and shows the actual reporting manager. Absent base options are hidden; contact and date details stay collapsed. No new account was submitted.
- Live document detail confirmed the reduced header, Document options menu and collapsed workflow evidence guide. The properties dialog exposed a containing-block sizing defect; dialogs now render at the document body. Selected tab/badge contrast and optional supporting-evidence controls are in the final compilation/live-check batch. The static modal-layer check passed for 50 source files.

## Role-focused DMS acceptance

The later crowding review replaces the stacked workflow guide with the document's direct next-action area. Record pages no longer repeat global navigation or the document identity above every tab. Controllers have four main sections and a More selector; workflow history, authority submissions and additional evidence are collapsed. Admin configuration remains separate from the ordinary controller tools. DMS control records/workflows require a live response and their mutations cannot enter the offline command queue.

Live Chrome checks verified:

- Active Admin View: Admin workspace label, full document tools and the technical decision form, with optional evidence collapsed. The properties dialog now fits the window and retains readable dark-theme controls.
- Ordinary reader: My documents home, Home/Library navigation only, no creation or administration actions. A direct workflow URL opened the reader projection with no decision controls. The fixture's unissued source remained unavailable as a current issued copy.
- Ordinary Document Control Officer: Document control desk, control queues and Start work, with secondary operational workspaces in More. Administration and provider administration were absent. The same workflow URL showed its stage while withholding the assigned technical approval decision.
- The technical submission remained version 2 / Technical Review after a full reload. New-user email/password fields remained blank and an access profile was not silently chosen when no General User profile existed.

Fixture preparation enabled only Documents entry on the existing fictitious manager/officer profiles and added one non-regulated fictitious DCO with an actual dated position/appointment. It added no Admin View entitlement or personal decision mandate. Operational tenants were not modified. The fixture now has five people/positions; earlier four-person observations predate this addition.

The final follow-up removes permission-denied notices for task feeds outside the reader's authority, stops loading controller-only external-source work for readers, keeps cards at their content height and exposes complete work-item actions at narrow window widths. TypeScript compilation passed after correcting the document capability projection type; Vite compilation passed in 51.35 seconds. Live rechecks confirmed the reader home has no irrelevant warnings, the DCO waiting state is one compact stage card, and the Admin work-item action is visible without horizontal scrolling. The More menu fits the window and exposes Administration/provider administration only for Admin. Admin View was restored and verified active at the end. These are local checks, not frontend automated-test or full phase-completion claims.

## Theme and overlay follow-up

Legacy feature colour variables now resolve from the active canonical palette. Live light/dark comparison verified library tabs, filters, document labels and presentation controls. The previously pale dark-mode notification cards and search-assistance panel now retain readable text and themed surfaces. The original System theme preference was restored after comparison.

Search assistance now opens from an in-flow button below the workspace rather than a floating bubble over pagination/actions. Live scrolling verified the footer and document actions remain clear; opening/closing the assistance panel still works. Routine incoming updates remain in the notification centre, with popup feedback reserved for urgent incoming updates and direct operation feedback. Only one compact toast may appear at a time. TypeScript and optimized compilation passed; frontend functional checks remained live on this computer.

## AI, tenant access and document-reader follow-up (3 December 2026)

Safarilink QMS was checked live successfully with Admin View active after correcting the route boundary to consume the server-issued, tenant-bound Admin View capability projection. The normal role projection remains separate. This does not establish exhaustive acceptance for every tenant/role combination.

Generic notification “Ask AI” actions were removed; acknowledgement and workflow notifications retain their actual actions. QMS now has explicit planning, evidence-review and report-draft assistance, with tenant/audit access checks, bounded source reading, checksum checks, known-source citations and explicit reading limits. DMS adds bounded revision review and uses indexed text rather than document metadata as evidence. Blocks without verified page coordinates do not acquire invented page citations. AI never approves, acknowledges or schedules a record. Provider credentials were repaired by removing rejected optional project/organisation headers; authenticated connectivity succeeded. External-document disclosure was enabled only for the explicitly fictitious ORG-ACCEPTANCE tenant, not operational tenants.

The initial live planning draft failed with AI_PROVIDER_UNAVAILABLE at 15,220 ms. The provider divided its short timeout between retries, aborting slower generation. It now allows a bounded 60-second deadline (configurable to 120), with each attempt receiving the remaining deadline; QMS and DMS clients allow 90 seconds and do not queue/cache AI mutations offline. Generation acceptance remains distinct from the successful connectivity check.

Subsequent backend service acceptance with the real provider returned a planning draft citing 35 fictitious tenant sources and an evidence review citing the three fixture audit/checklist/submission sources. Evidence review identified the deliberately missing inspector signature. Prompts were then narrowed by purpose to avoid mixing scheduling advice into evidence review or inventing procedural obligations. The focused AI suite passed 12 checks, including deadline/retry handling, checksum reading, DOCX table extraction and unknown-citation rejection. The initial rerun encountered Windows temp-directory permissions; an isolated workspace temp directory resolved the harness failure. These provider/service checks do not replace live frontend verification.

The focused provider rerun subsequently returned both evidence and report drafts successfully. Evidence sections remained focused on the criterion, recorded facts, gaps and proposed verification. The report retained the unsigned record, pending checklist and fictitious-only limitations, with suggestions distinguished from mandatory actions. Generated prose still requires qualified auditor review; known-source citation validation does not establish semantic correctness of every sentence.

Final TypeScript compilation and optimized Vite compilation passed (56.13 seconds for the build). The gateway serves the updated local release. The build retains a chunk-size advisory; it is not a browser runtime error. No fresh live-console or all-view fidelity pass is claimed while computer control is unavailable.

## Responsive reader controls: live follow-up

Computer control recovered after the host refresh. Reader controls were consolidated into a Document actions menu: Bookmark document replaces the ambiguous Save label, and copying a view link now uses a link icon. The reading-mode selector has an accessible name; the shell owns the single fullscreen action. PDF print/download controls are not duplicated in the document menu while the PDF viewer is active. Empty PDF Tools menus are omitted and the tools icon uses an ellipsis.

Live Chrome checks on this computer covered emulated viewports 320×740, 390×844, 768×1024, 1920×1080, 3840×2160 and 7680×4320. Narrow-menu clipping/stacking and inherited header spacing were corrected. Final phone verification showed every menu item visible; final tablet verification with contents open showed separated toolbar groups. Desktop and 8K checks showed the bounded reader column and available controls. The browser was restored to its normal desktop presentation and PDF page content rendered successfully. Emulation is not physical-device acceptance or proof of every intermediate width. TypeScript passed and the final CSS production build passed in 1m32s.

A separate uncaught PDF-worker termination error appeared during reload, along with an AudioContext user-gesture warning. The responsive control changes do not establish a clean-console result; these remain follow-up defects. Earlier all-mode DOCX/fidelity acceptance and the three original governance phases remain incomplete.

PDF zoom now rerasterises after settling instead of permanently stretching the initial canvas. Reader restoration waits for committed page measurements; repeated callbacks for the same PDF proxy no longer reset reader state. The viewport has a usable minimum height. The last live reader observation showed mounted pages and readable text; the subsequent console fixes still require a fresh live reload check. Optional MQTT is enabled only when a public browser broker URL is explicitly configured; otherwise authenticated SSE remains available without probing localhost:8084. The targeted broker/reader checks passed (28); these are backend/static-contract checks, not frontend functional acceptance.

Office PDF conversion requests lossless images without resolution reduction and versions the derivative cache. Original uploads remain unchanged. LibreOffice is absent locally, so native Word proof conversion is not accepted here; DOCX browser fallback and every presentation mode still need live fidelity checks. During resumption, both computer-control entry points failed to initialise (missing @oai/cua/tinyskyAlt and @oai/sky modules). No substitute headless frontend tests were used. The three original phases remain IN PROGRESS.

### Reader hierarchy and rendering priority — 4 December 2026

- Reader navigation starts collapsed; Contents/Search remain available in the PDF toolbar. Word/text navigation also starts collapsed.
- Appearance and alternate reading views are grouped under Display. Phone zoom uses the scale selector without duplicate +/- buttons.
- Visible-page canvas starts first; adjacent virtual pages wait for browser idle time (bounded 500 ms fallback). Existing bounded virtualization, canvas pixel limits, original source bytes and settled-zoom sharpening remain in place.
- Internal PDF scrolling no longer triggers outer viewport height measurements; window/visual viewport scrolling and resizing still update available height.
- Local runtime and gateway were restored after the live portal reported unavailable. Existing saved account sign-in succeeded.
- TypeScript passed. Production build and live verification recorded below when complete. No headless frontend tests used.
- Live check: Safarilink MTM (111 pages, approximately 2.4 MB) opened, navigation from page 2 to 100 rendered, and Page Width rendered in a 768×1024 emulated viewport. These are qualitative interaction checks, not FPS or latency benchmarks and not proof for every large PDF.
- Phone check identified excessive outer-header rows; Display was moved into the document actions row, the actions label shortened, and the PDF's unused floating-header row removed. Final TypeScript check passed after this correction.
- The existing PDF-worker termination on reload and AudioContext gesture warnings were observed again; neither is claimed resolved by this hierarchy change.

### Live confirmation completed after session restoration

- Confirmed the final Display popup is fully visible at 320×740, with Actions and Display on the same row; also checked the live tablet layout at 768×1024.
- The 7680×4320 live emulation exposed a legacy collapsed-navigation 42px grid column capturing the PDF canvas. Scoped the integrated PDF workspace to one full-width column and the canvas to span it.
- Fixed the competing percentage-height rule so the linked PDF uses measured available viewport height. Live 8K emulation then showed multiple rendered pages filling the tall reader instead of a short 640px surface.
- Compacted desktop Review/Fullscreen utilities to labelled icon controls, retaining their titles/accessible names, to keep the header on one row. Confirmed final normal 1920×1080 Chrome layout live and closed DevTools with device emulation disabled.
- Final CSS-only production build passed; prior TypeScript check remains passed. Diff whitespace check passed. Physical phone/tablet/8K hardware and performance benchmarks were not used.
- PDF worker termination on reload and AudioContext gesture console messages remain open; the layout confirmation does not close them or the original governance phases.


### Reader rendering follow-up — 4 December 2026

- Removed the scroll-start purge of warm PDF canvases. Visible virtual rows now render during scrolling; offscreen rows remain deferred and one neighboring row stays mounted. Retention remains bounded by the device performance profile.
- Shortened idle neighbor scheduling from 500 ms to 150 ms maximum (fallback 120 ms to 40 ms). Original PDF bytes and settled raster quality are unchanged.
- Fixed Contents commands replaying a stale PDF hash destination, and offline initialization now attempts the encrypted user/revision copy before making an unavailable network request.
- Live acceptance of this latest build is pending; earlier offline availability alone does not establish offline reload acceptance.

- Latest follow-up: TypeScript and production build passed (14:42 / 14:44). Reloaded the served portal live in Chrome. Rapid scroll from page 2 to page 5 completed with sharp settled text; reverse scroll reused the visible warm canvas without a visible-page rendering placeholder. Direct jump to page 90 rendered the training flowchart on the next screenshot. First visits during rapid multi-page scrolling still briefly display rendering placeholders; this is not an all-pages-instant or measured frame-rate claim. Contents selection reached page 17 live before this final reload. Offline reload remains unverified.


### Continuous visual scanning — 4 December 2026

Removed all scroll-dependent canvas deferral and retained the full overscan radius during movement. Balanced clients prepare two or three neighboring pages in each direction with a bounded five/seven-page warm set; constrained devices retain the smaller budget. Removed the opaque whole-page loading sheet and revealed progressive canvas painting, with a small corner loading status. Source bytes and raster fidelity remain unchanged.

TypeScript and production build passed. Live Chrome verification at 640px showed page 3 approval stamps and pages 4/5 text visible across successive scroll gestures while pages 6/7 warmed offscreen. At 1920px, page 17 text was visible while rendering status was still reported, and successive scrolling kept the text visible. A resize changed the physical reading position before an explicit jump restored page 17; resize-anchor behavior needs a separate follow-up. No instantaneous arbitrary distant-page guarantee or frame-rate benchmark is claimed.


## 5 December 2026 — unified publication reader and adaptive input

DMS publication layout now routes Office sources through the existing checksum-keyed, lossless LibreOffice PDF conversion and the same PDF reader as original PDFs. The live contractor checklist displayed 13 numbered pages with source logos, headers and footers; pages 2–4 remained painted during scrolling. Both the original 99,007-byte DOCX and 166,549-byte viewing PDF were downloaded through the live UI and found in Downloads. Other application attachment previews are not yet consolidated by this change.

The shared PDF reader retains text and annotation layers between active-page changes and uses stable fallback geometry. Adaptive input adds compositor pinch/ctrl-wheel previews, one settled zoom commit with position anchoring, touch-aware navigation and a compact toolbar. Physical multi-touch cannot be injected by the available computer-control API and remains a hands-on acceptance item. No sub-5ms timing claim has been established.

The local LibreOffice 26.8.3 runtime was extracted from a valid Document Foundation signed package into ignored artifacts and configured in local development environment settings. The Ubuntu bootstrap is `sudo bash scripts/install-ubuntu.sh`; it installs Docker/Compose from the official apt repository and invokes stack setup with renderer/font checks. Shell syntax checks pass; a fresh Ubuntu deployment has not been executed.

Adaptive reader validation (5 December, 20:48–20:50 EAT): TypeScript passed at 20:46:58; production build passed at 20:47:42. Live Chrome at 640px showed one compact toolbar with touch arrows absent; a mouse interaction restored left/right navigation. Ctrl+= changed the document zoom to 101% then 111% without changing browser chrome. Ctrl+0 restored fit-width. Scrolling advanced MTM from page 58 to 59 with both page 59 and adjacent page 60 visibly rendered. Physical pinch and trackpad gesture injection remain unavailable in this computer-control API and were not claimed as live verified.

Final reader pass, 5 December 2026: Windows reports Intel display 1920×1080 at 59 Hz and NVIDIA display 1080×2160 at 50 Hz; no 120/144 Hz output benchmark is claimed. Gesture preview writes and resize observation are scheduled with requestAnimationFrame; the virtualizer uses native scrollend where supported. The separate offline indicator is hidden only on reader routes; offline readiness and sync recovery are available in document tools. Reading options use a structured frosted panel, Escape/outside dismissal, and close when document scrolling resumes. Live MTM pages 59–60 were visibly painted after a fast scroll; the panel and Escape dismissal were verified. A live sync-menu failure while online was traced to the indicator's early return and corrected to allow an explicitly opened panel. Offline reload acceptance remains pending until the network-disabled live check completes.

Final build acceptance: TypeScript passed at 21:48:18 EAT; final sync-panel build passed at 21:54:51 EAT. Live Chrome verified the structured frosted options panel, Escape dismissal, absence of floating offline badges, cached MTM availability, and the Connection & sync panel showing Server ready and zero pending changes. Fast scrolling retained visible MTM pages 59–60. A true network-disabled reload is the remaining live acceptance check; no complete offline or 120/144 Hz performance claim is made from these results alone.

### 5 December 2026 — visible reader actions and cached page previews

Added a dedicated Download icon/menu and a Favourite toggle to the PDF reader toolbar, reusing the existing publication bookmark state and authorized original/viewing-PDF download actions. Removed the duplicate bookmark action from the document options panel. Print continues through the existing uncontrolled-copy path.

Fixed repeated source mounting: a cached online reopen now verifies current capabilities before selecting and mounting its matching encrypted local PDF, instead of opening a remote URL and replacing it with a blob URL. Background offline caching no longer replaces an already open PDF.js document.

Added encrypted, account/tenant/revision/checksum-bound page previews (64 MB / 200 pages / 30 days). Previously rendered pages can display their cached preview while PDF.js produces the current sharp canvas. Preview capture runs when idle, excludes editable form mode, and does not replace original PDF bytes or download fidelity. Narrow-phone styles retain the primary actions.

Final TypeScript validation passed at 22:08 EAT. Live verification and final release build pending at this entry; full offline reload and high-refresh hardware performance remain unverified.

Final local release build passed at 22:08:44 EAT (40.62 seconds); changed-file whitespace validation passed. The release is served by the existing localhost gateway. Browser verification follows.

Live Chrome verification at approximately 22:09–22:12 EAT: the updated MTM toolbar visibly contains Download and Favourite; Fit width is no longer truncated. Toggling Favourite changed it to Remove favourite and the selected state survived a normal reload. Restored the original unselected state afterwards. Page 58 was retained on reload; scrolling showed pages 59–60 with readable content. The Download menu exposed the permitted Uncontrolled PDF copy for this draft. Invoking it returned the action to enabled state without a reader error, but no new entry appeared in Chrome download history or the Downloads directory, so successful download completion is NOT confirmed. Cached-preview reuse is implemented but was not separately instrumented live. Full offline reload remains unverified.

### 5 December 2026 — generated PDF transfer correction

The earlier browser-click diagnosis was incomplete. The live reader remained in Preparing file: generated PDF bytes were returned as StreamingResponse(BytesIO(payload)), which iterates binary PDF data by newline and offloads every tiny chunk through the thread pool. Replaced that already-buffered response with Response(content=payload), retaining PDF media type, attachment filename, Content-Length, no-store for drafts, and the uncontrolled watermark. Published original-source FileResponse behavior remains unchanged.

Added backend regression test test_publication_download_transfer.py: a PDF body containing 100,000 newline-separated binary segments must be delivered in one complete ASGI body message, with exact bytes and draft headers preserved. Test passed. Restarted API; /readyz returned 200. TypeScript passed at 22:24:10 EAT. Final build and live file-save verification follow.

Restored automatic download after successful preparation; retained the native Save link as a retry. Opening the menu alone no longer downloads a default file.

### 6 December 2026 — real download confirmed

Live Chrome download completed: SL_MTM_001_Rev_0_UNCONTROLLED (1).pdf, shown as 3.3 MB / Done. Verified the actual file in C:/Users/Admin/Downloads: 3,408,031 bytes, 111 PDF pages, DRAFT text present on both first and last pages; SHA-256 d58517a8299d582f25e67321870ee5b1187e19718e51e39205c962b01e813d4b. A prior completed attempt also exists as SL_MTM_001_Rev_0_UNCONTROLLED.pdf (3,293,510 bytes, 111 pages).

Final changes: return an already-buffered generated PDF directly, avoid expensive garbage=4 stream deduplication during watermark export (real MTM diagnostic 22.015 seconds versus 3.578 seconds with garbage=1), use the binary XHR download transport with progress and a whole-transfer timeout, preserve source checksum validation, retain automatic browser saving and a native Save retry link. Draft watermark and attachment filename remain intact. TypeScript and local release build passed. Temporary gateway transfer logging was removed after verification.

### 6 December 2026 — prepare downloads before the click

Primary reader downloads now warm in the background after live permission/checksum verification, scheduled at browser idle with a 1.5-second maximum scheduling delay. The explicit click shares the same in-flight transfer, avoiding duplicate requests. Once prepared, a native download anchor starts saving directly without awaiting network, rendering, or JavaScript preparation. The generated draft derivative is cached on the server by the uploaded source SHA-256; authority and current publication status still run before it is returned.

Real MTM derivative benchmark: first preparation 2,957.91 ms; repeat cached lookup 72.39 ms, both 3,408,031 bytes. Backend tests: 2 passed, including exact-source cache invalidation and draft marking. This is a server-path measurement, not a measured end-to-end browser download-start time; cold preparation and network transfer cannot be guaranteed under 100 ms. TypeScript passed; final live prepared-link check follows.

### 6 December 2026 — additional library file checks

Live Chrome verified these additional library downloads as Done:
- Contractors Audit Checklist: original DOCX (99,007 bytes, identical SHA-256 to uploaded source; ZIP integrity passed) and viewing PDF (166,549 bytes, 13 pages).
- Maintenance Procedures Manual: uncontrolled PDF (241 pages); file saved as SL_MPM_001_Rev_0_UNCONTROLLED.pdf. The source has damaged PDF object references; action inspection keeps it read-only rather than allowing forms/execution.
- The earlier prepared MTM link also completed and appears as SL_MTM_001_Rev_0_UNCONTROLLED (2).pdf in Chrome history.

The additional MPM check exposed a local PDF worker startup failure. Installed repository-pinned pypdfium2==5.12.1. Child processes keep implicit user-site initialization disabled, explicitly receive the runtime's PDF dependency roots, and skip web ORM/model package initialization. Three existing backend capability/script-sanitization tests passed. The raw missing-FastAPI traceback disappeared after restarting and reloading the live MPM reader. Actual PDF source repair was not attempted; original uploaded bytes were preserved.

The checks confirm successful saving across these files, not an instrumented <=100 ms browser-start measurement. MPM cannot take the prewarmed path while its action inspection falls back to read-only.

### December 6 - related document reference cleanup
- Live MPM page 9 showed 33 disabled, unresolved matches, largely table-of-contents dot leaders; these were incorrectly labelled linked.
- Reader now includes only references with a destination reader URL, counts unique manual/revision destinations per page, uses Related documents wording and closes the list on page/document changes. Individual valid page hotspots remain available.
- Candidate parser no longer crosses line breaks or dot leaders. Existing source documents and reference review records are preserved.
- Backend knowledge graph suite: 13 passed, including the TOC false-positive regression.

### December 6 - controlled reference reader protection
- Reference publications now have explicit REFERENCE capabilities. All form filling, local draft, editable export, flatten and form submission actions are disabled. Original download permission is retained.
- Both base and override form mutation endpoints reject non-form publication types before processing, including Admin callers; canonical document classification honours Document Control overrides.
- Structural scan failure remains review-required, logged with revision ID. Only this failure permits normal reference reading after source custody verification. Technical diagnostics are returned only to control users and shown inside Tools. No source bytes are rewritten or automatic repair approved.
- Checksum, invalid PDF, unsafe action and authorization failures block frontend reading instead of falling back to an unchecked or cached copy; offline recovery respects the block.
- Reader notices now describe unavailable form operations only when form fields exist. Normal protected reading has no persistent error banner. Unavailable form actions are omitted from Tools.
- Backend policy suite: 6 passed. TypeScript and production build passed. Live Chrome MPM page 9/241 verified readable with no read-only warning, no editable/completed-form controls, and Document Control diagnostics in Tools. Small policy text wrapping corrected after visual check.
