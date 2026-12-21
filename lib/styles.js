import { downloadSingleResource } from './singleResourceDownload.js';
import path from 'path';
import { loadSession } from './session.js';
import { get, paginate } from './api.js';
import { setDir, ensureDir, writeJSON, safePathSegment, mapWithConcurrency } from './utils.js';
import { findArtifactByShortName } from './artifactLookup.js';
import { resumeArtifact } from './exportResume.js';

function styleSummary(item) {
  const rec = item.CommunicationStyleConfigRec || {};
  return { shortName: rec.CommunicationStyleConfigInfo?.ShortName, uuid: rec.CommunicationStyleConfigUuid };
}

export async function loadStyleCatalog(session, opts) {
  const records = await paginate(
    session,
    '/api/CommunicationDocument/v1/CommunicationStyleConfigRec',
    { depth: true, summary: true, totalResults: true },
    49,
    opts.verbose,
    { timeout: opts.timeout, throwOnError: true },
  );
  return records.map(styleSummary).filter(({ uuid, shortName }) => uuid && shortName)
    .sort((left, right) => left.shortName.localeCompare(right.shortName));
}

// Check only newly assigned styles. The UI's catalog can outlive a style edit.
export async function verifyNewStyles(session, desired, current, opts) {
  const existing = new Set(current.map(row => row.styleUuid));
  const ids = Array.isArray(desired)
    ? [...new Set(desired.map(row => row?.styleUuid).filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))]
    : [];
  return mapWithConcurrency(ids.filter(id => !existing.has(id)), 4, async uuid => {
    try {
      const response = await get(session,
        `/api/CommunicationDocument/v1/CommunicationStyleConfigRec/${encodeURIComponent(uuid)}`,
        { depth: true }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
      const record = response.CommunicationStyleConfigRec || response;
      if (record.CommunicationStyleConfigUuid?.toLowerCase() === uuid.toLowerCase()) return { uuid };
    } catch (error) {
      if (error.response?.status !== 404) throw error;
    }
    throw new Error(`Style UUID is unavailable: ${uuid}. Refresh the available styles and try again.`);
  });
}

export async function listStylesCommand(cmd) {
  console.log("(>'-')> Slurping styles...\n");
  const session = loadSession();
  const outputDir = cmd.output || './output/styles';
  if (cmd.exportResume?.resumed) ensureDir(outputDir); else setDir(outputDir);

  const styles = await paginate(
    session,
    '/api/CommunicationDocument/v1/CommunicationStyleConfigRec',     
    { depth: true, summary: true, totalResults: true },
    25,
    cmd.verbose
  );

  let skipped = 0;
  for (const item of styles) {
    const rec = item.CommunicationStyleConfigRec || {};
    const uuid = rec.CommunicationStyleConfigUuid;
    const shortName = rec.CommunicationStyleConfigInfo?.ShortName;
    if (!uuid || !shortName) continue;
    const result = await resumeArtifact(cmd.exportResume, 'styles', uuid, item, path.join(outputDir, safePathSegment(shortName)), async () => downloadStyle(item, outputDir));
    if (result.skipped) skipped += 1;
  }

  console.log(`✅ Saved ${styles.length} styles to ${outputDir}`);
  return { ok: true, skipped };
}

function downloadStyle(item, outputDir) {
  const shortName = item.CommunicationStyleConfigRec?.CommunicationStyleConfigInfo?.ShortName;
  if (!shortName) return false;
  const safeShortName = safePathSegment(shortName);
  const folder = path.join(outputDir, safeShortName);
  ensureDir(folder);
  writeJSON(path.join(folder, `${safeShortName}.json`), item);
  return true;
}

export async function getStyleCommand(shortName, cmd) {
  const session = loadSession();
  const outputDir = cmd.output || './output/styles';
  const style = await findArtifactByShortName(session, '/api/CommunicationDocument/v1/CommunicationStyleConfigRec', 'CommunicationStyleConfigInfo.ShortName', shortName, styleSummary, cmd);
  await downloadSingleResource(outputDir, async (staging) => downloadStyle(style, staging));
  console.log(`✅ Saved style ${shortName} to ${outputDir}`);
}
