# Notes

## 1.6.1 - 2026-12-22

Changes since the published v1.6.0 release (`0a75b43`).

- Use `convertxml --append-bill-id` to name outputs such as
  `abc-002051606115.json` when converting single-record XML or selecting one
  bill with `--extract`. Leading zeros are preserved, and the option uses the
  same filename pattern as multi-record conversion.

## 1.6.0 - 2026-12-21

Changes since the published v1.5.2 release (`8ef20ce`).

- Use `document styles` and `document set-styles` to view and edit the ordered
  style associations on a document version. Add, replace, remove, or reorder
  styles and edit their class names under an open Config. Document lookups use
  a request limit accepted by Comms, fixing the HTTP 400 seen in the style editor.
- Use `resource-styles list` and `resource-styles save` to manage layout and
  content version styles. Content versions can reference a layout or document
  style class by name while retaining their direct style associations and
  content data. Style commands support dry runs and check for stale edits.
- Use `resource-styles catalog` to refresh available styles. Content style
  tools can suggest class names from the parent layout and from the document
  version active on the selected date. Saves validate new styles individually.
- Use `list-configs --include-closed` to list closed configurations as well as
  open ones. Use `preflight --include-closed --config-id ID` to inspect an
  exact Config ID even after it is closed.

## 1.5.2 - 2026-12-17

- Keep Cond chip navigation inside the model inspector's content preview.
- Number Cond chips to match their conditional detail headings.

## 1.5.1 - 2026-12-10

- When `--extract` matches multiple XML records, use the first match in file
  order and warn with the match count. A missing match still produces an error.

## 1.5.0 - 2026-12-03

Changes since the published v1.4.4 release (`65c8206`).

- Add `field-usage <field> --cache <dir>` with Markdown and JSON reports of
  declarations, mappings, output references, conditions and iteration usage
  across cached Assembly Templates, documents, layouts and contents. Include
  unattached content, source/version evidence, potential parent-resource impact
  through nested content dependencies, and missing-cache warnings.
- Add `--latest-version` to restrict both matches and dependency tracing to the
  highest cached version identifier per resource. Exclude historical master
  relationships, order versions numerically (1.10 follows 1.9), and state the
  selected scope. This is a static assessment, independent of effective date
  and Active status; omit the option to include historical versions.
- Add `field-usage --refresh --session <name>` to download packages/ATs,
  documents, layouts and contents from the selected environment before scanning.
  Stage the snapshot and preserve the previous cache on incomplete downloads or
  publication failure; retain unrelated resource folders and record source/time.
- Recognize HTML-encoded Comms tags, nested raw or JSON-escaped `$Data` tokens,
  rich-text transform attributes, smart quote delimiters and nonbreaking syntax
  whitespace. Recover field references and conditional content dependencies
  without false parse warnings for these forms; retain warnings for malformed
  conditional payloads.
- Fix XML conversion credential selection: explicit options take precedence,
  followed by the selected saved session, then environment defaults. Unrelated
  or invalid encrypted environment credentials no longer override a usable
  saved session or prevent conversion with that session.

## 1.4.4 - 2026-11-30

- Resolve missing document-association relationship IDs from the current target
  package before publish dry runs and uploads. Older bundles could otherwise
  submit an existing association as a replacement and fail with SFD0374 after
  migration. Preserve the copied document order, Always Trigger settings and
  intended membership; stop before uploading if identity verification fails
  or the target contains ambiguous duplicate associations.
- Add `preflight --session` and `--json` so configuration checks inspect the
  selected environment and return a machine-readable report without progress
  messages. Report server failures with a nonzero exit status instead of a
  misleading successful scan.

## 1.4.3 - 2026-11-24

- Keep the explicitly selected session for package list, get and save commands.
  Previously these commands could fall back to the current CLI session, making
  an open ConfigId appear missing during publishing or reading packages from
  another environment. Both publish dry runs and uploads use the selected session.
- Preserve literal HTML entity names in content parsing and model previews by
  decoding one entity layer. Remove nested markup consistently from conditional
  text and Oracle error messages. Use fixed password-source labels in preview
  and XML conversion diagnostics rather than logging credential metadata.
- Update locked dependencies, including axios 1.13.6 to 1.20.0, jsonpath-plus
  10.2.0 to 10.3.0, and source-map-js 1.2.1 to 1.2.4.

## 1.4.2 - 2026-11-16

- Extract the single enclosing statement record when selecting a Bill ID in a
  statement XML batch. Previously selection could return the entire batch and
  produce extra JSON wrappers. Use the same record detection for selected-ID
  conversion and whole-batch conversion, including XML preview. Reject missing
  or ambiguous matches.

## 1.4.1 - 2026-11-10

- Handle sign-in browser closure or disconnection during startup, cookie reads
  and cookie export with clear retry guidance. Retain the original browser
  diagnostics to help investigate failures.
- Preserve the original sign-in error if browser cleanup also fails. Do not
  save an incomplete session or continue to standalone API validation after
  sign-in fails. Distinguish a closed browser from a sign-in timeout.
- These error-handling changes do not resolve the trusted-workstation Microsoft
  SSO handoff; that path still needs investigation.

## 1.4.0 - 2026-11-06

- Add browser SSO login with `occs login --sso`, including federated sign-in
  and phone/passkey approval. Support browser selection and a separate sign-in
  timeout, and verify Comms API access after closing the browser before saving.
- Encrypt saved Comms session cookies and reuse them across commands. Apply
  service cookie updates, isolate sessions by target, and serialize session-file
  updates across concurrent CLI processes. Show each saved session's login method.
- Connect SSO to reads, downloads, authoring requests, package operations, JSON
  preview and preview after local XSD conversion. Live validation confirmed
  login, saved-session reuse, reads, ConfigId creation and PDF preview.
- Detect expired SSO sessions and request browser sign-in again instead of
  attempting password refresh. Preserve permission errors and display sanitized
  server validation messages without exposing request credentials. Redact
  session identifiers from HTTP diagnostics.
- Keep password login compatible. Oracle-hosted XML conversion still requires
  a password session; migration from an SSO source requires an explicit source
  bearer token. Other writes and session expiry/renewal need further live
  validation. ATool login integration is a separate change.

## 1.3.1 - 2026-11-05

- Fix document model previews for conditional content split across styled text
  spans. Keep adjacent conditions separate and show their text and expressions
  correctly, including Chinese text and embedded field references.

## 1.3.0 - 2026-11-04

- Show assigned style class names beside styles in document, layout and content
  model views, and in style details. Keep repeated attachments of the same style
  individually selectable so each displays its own class assignments.

- Explain resource comparisons using names, placement and business properties:
  layout/content moves and inclusion flags, named style attributes, field/data
  mappings, authored text, conditions and repeated sections. Resolve missing
  reference names from local cache metadata or read-only live metadata requests.
- Keep raw UUIDs, API paths and full markup out of the default Markdown report.
  Retain exact evidence in JSON and an opt-in `--include-technical` appendix.
  Ignore configuration labels and API wrapper/order noise; use declared resource
  positions and show lifecycle status without internal links and Config IDs.

- Add `compare <type> <name>` for content, document, package and chart versions,
  and layout, style and font snapshots from two caches. Compare live versions
  with a saved session or inspect cached exports offline, including version
  listing and explicit before/after selection.
- Generate standardized Markdown reports and versioned JSON results separating
  functional changes, metadata and missing evidence. Inspect content markup,
  Comms bindings and binary hashes; preserve duplicate placements and report
  relationship order changes. Missing artifacts produce an incomplete report
  and exit status 2 instead of an equivalence claim.
- Retain expanded package version metadata in exports so offline comparisons
  can include document associations alongside the Assembly Template.

## 1.2.8 - 2026-11-03

- Show all retained layouts sharing a grid area in document mockups instead
  of hiding alternate conditional layouts. Select an option to expand its
  metadata and children in place, without duplicating the selected block.
- Reveal the matching layout and enclosing variants when selecting a layout
  from the Inspector, including nested alternatives.

## 1.2.7 - 2026-10-22

- Flag Assembly Template layout/content references that are missing from the
  selected document version or blocked by inactive layouts. Select a warning
  to inspect affected paths and alternative content placements; warnings also
  appear on parent layouts and the document, including inactive branches.
- Correct conditional layout lookup in document models to match Assembly
  Template layout names, so layouts with configured conditions are identified
  as conditional rather than incorrectly shown as inactive.

## 1.2.6 - 2026-10-21

- Add `list-emails` and `list-email-routes`, with JSON output and environment-labelled
  caches. Include both lists in `get-everything`. Distribution routes include email
  services that choose templates through runtime rules without a direct Email link.
- Allow email requests to specify the parent Communication UUID and transaction
  directly, avoiding a configuration scan for every send. Retain Email UUID
  relationship discovery for existing callers and reject missing or ambiguous routes.
- Report business errors and manual-review requirements as failures even when Comms
  returns HTTP 2xx. Report successful requests as accepted, without claiming delivery.
- Add optional sanitized request/response diagnostics with execution context,
  partially masked addresses, readable routing fields, and bounded output. Omit
  large discovery responses and keep machine-readable JSON output separate.

## 1.2.5 - 2026-10-19

- Support email recipient overrides for non-ebill notification JSON at
  `sendDetail.deliveryInfo.contactValue`. Preserve notification fields and
  require one address because this format has a single contact field.
- Clarify Windows installation instructions for Poppler and ImageMagick.

## 1.2.4 - 2026-10-13

- Preserve neighboring cached artifacts when downloading a single package,
  document, layout, content, font, style or chart. Stage downloads before
  replacing the requested artifact, and preserve the old copy on failure.
- Fix mockup field tokens and content preview table layout.
- Build and publish release artifacts on version tag pushes; commits to main
  no longer trigger builds.

## 1.2.3 - 2026-10-08

- Shorten conditional placeholders in Content HTML previews to `Cond`, with tooltips that show the condition or referenced content when available.
- Click a Cond chip to show only its matching condition, referenced content, and text below the preview, including conditions with embedded field references.

## 1.2.2 - 2026-10-05

- Resolve mockup fields from the matching content or enclosing content iteration and layout, and identify system-generated fields separately.
- Show unresolved field warnings on affected content and parent layouts, while suppressing warnings for content that never triggers.
- Show the Assembly Template document trigger condition in the mockup inspector.

## 1.2.1 - 2026-09-30

- Show content styles and their attributes in the interactive mockup inspector.
- Add a sandboxed HTML preview for cached content, with readable field and conditional placeholders.
- List only fields used directly by the selected content; fields in conditional child content appear when that child is selected.

## 1.2.0 - 2026-09-26

- Add content-authoring commands for creating content, adding versions, and duplicating an existing content item or version while retaining its HTML and style relationships.
- Add content-browser commands with unscoped listing, type and name filtering, pagination, metadata inspection, and style-name resolution.
- Make content writes more reliable by matching the OCCS UI payload shape, resolving ConfigId names, normalizing version update collections, and producing clearer command errors.
- Improve mockup content navigation so repeated or nested content can be selected predictably in the interactive inspector.

## 1.1.10 - 2026-09-25

- Make full exports more fault tolerant: malformed or empty artifact index rows are reported and skipped, unavailable chart artifacts do not fail the whole export, and empty assembly templates are accepted.
- Add `--skip-refresh` to the refresh-and-mockups helpers and skip unavailable package documents during package mockup generation.
- Replace existing HTML blobs when downloading content so cached content reflects the current artifact.

## 1.1.9 - 2026-09-23

- Document the release ZIP upgrade workflow, including preserving inputs outside the extracted release directory and reinstalling the exact bundled dependencies.

## 1.1.8 - 2026-09-23

- Add HTML thumbnail images to smoke-test reports for faster visual triage.

## 1.1.7 - 2026-09-23

- Add HTML visual comparison reports to smoke-test runs.

## 1.1.6 - 2026-09-22

- Resume full CCS exports by default; `--resume` remains available for compatibility and `--fresh` forces a full re-download.

## 1.1.5 - 2026-09-22

- Add resumable, byte-verified full CCS exports that reuse completed unchanged artifacts and retry only missing, changed, corrupt, pending, or failed files.

## 1.1.4 - 2026-09-22

- Show assembly-template document conditions and more complete package details in generated mockup inspectors.

## 1.1.3 - 2026-09-14

- Add portable Zsh and PowerShell examples for refreshing a cache and generating selected package mockups.

## 1.1.2 - 2026-09-09

- Flatten JSON output by default to improve Comms processing speed: JSON written or submitted by the CLI now omits formatting whitespace and strips `\n`, `\r`, and `\t` from JSON string values and object keys.
- Add global `--pretty` to preserve the previous indented JSON output and string whitespace behavior when needed.
- Apply flattened JSON serialization to Comms-facing preview `AssemblyData`, package assembly-template uploads, JSON sidecars, bundle artifacts, and machine-readable stdout.
- Speed up bulk artifact exports with bounded concurrent downloads; use `--concurrency` to tune request pressure for a tenant.
- Share token refreshes across concurrent export requests, avoiding duplicate logins and competing session writes.
- Reduce repeated cache reads in mockup and cross-reference report generation.
- Run paired smoke comparison previews concurrently by default; pass `occs smoke --concurrency 1` for sequential execution.

## 1.1.1 - 2026-09-09

- Add automated GitHub release builds that replace an earlier ZIP asset when a release is rebuilt.
- Report the CLI version from package metadata and retry expired OCCS sessions during exports.
- License the CLI under GPL-3.0-only and mark it as unofficial and unsupported.

## 1.1.0 - 2026-09-03

- Add package maintenance, configuration lifecycle, preview, preflight, XML conversion, and email preview/dry-run commands.
- Add recoverable exports for fonts and artifacts, transient download retries, configurable request timeouts, encrypted saved credentials, and session refresh support.
- Add cached interactive document mockups, package-wide mockup generation, chart exports, targeted artifact downloads, and content-reference cross-reference reporting.
- Add smoke-test runners for multiple environments, statement XML, PDF page counts, resume behavior, timestamped output, and summarized comparisons.
