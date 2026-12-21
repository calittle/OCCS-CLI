import { readFile } from 'node:fs/promises';
import { loadSession } from './session.js';
import { deleteJson, get, mutateJson } from './api.js';
import { findArtifactByShortName } from './artifactLookup.js';
import { resolveOpenConfigId } from './configs.js';
import { documentSummary } from './documents.js';
import { loadStyleCatalog, verifyNewStyles } from './styles.js';
import { writeStdoutJSON } from './utils.js';

const STYLE_REL = 'CommunicationDocumentVersionConfigCommunicationStyleConfigRelRec';
const LAYOUT_REL = 'CommunicationDocumentVersionConfigCommunicationLayoutConfigRelRec';
const DOCUMENT_API = '/api/CommunicationDocument/v1';

function options(cmd) {
  return typeof cmd?.optsWithGlobals === 'function' ? cmd.optsWithGlobals() : (cmd || {});
}

function selector(opts) {
  return { sessionName: opts.session, customer: opts.customer, region: opts.region ?? opts.environment, tenancy: opts.tenancy };
}

function items(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.Items)) return value.Items;
  return value ? [value] : [];
}

function required(value, label) {
  const normalized = String(value ?? '').trim();
  if (!normalized) throw new Error(`${label} is required.`);
  return normalized;
}

function date(value) {
  const normalized = required(value, 'Effective date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) throw new Error('Effective date must be YYYY-MM-DD.');
  return `${normalized}T00:00:00.000000Z`;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function withConfig(record, configId) {
  return configId === undefined || configId === null
    ? { ...record }
    : { ...record, ConfigId: String(configId) };
}

function statuses(record, configId) {
  return items(record?.Status).map((entry) => withConfig(entry, configId));
}

function output(opts, value, lines) {
  if (opts.json) return writeStdoutJSON(value);
  console.log(lines.join('\n'));
}

function unwrapDocument(item) {
  return item?.CommunicationDocumentConfigRec || item || {};
}

async function resolveDocument(session, input, opts) {
  const wanted = required(input, 'Document short name');
  if (/^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(wanted)) return { uuid: wanted, shortName: wanted };
  const found = await findArtifactByShortName(
    session,
    `${DOCUMENT_API}/CommunicationDocumentConfigRec`,
    'CommunicationDocumentConfigInfo.ShortName',
    wanted,
    documentSummary,
    opts,
  );
  const record = unwrapDocument(found);
  const uuid = record.CommunicationDocumentConfigUuid;
  if (!uuid) throw new Error(`Document ${wanted} did not include a UUID.`);
  return { uuid, shortName: record.CommunicationDocumentConfigInfo?.ShortName || wanted };
}

function documentVersions(master) {
  return items(master?.CommunicationDocumentMasterVersions).map((entry) => entry?.CommunicationDocumentVersionConfigRec || entry || {});
}

function versionRecord(master, requestedVersion) {
  const versions = documentVersions(master);
  if (!versions.length) throw new Error('Document has no versions.');
  if (!requestedVersion) return versions[0];
  const wanted = String(requestedVersion).toLowerCase();
  const match = versions.filter((entry) => String(entry.CommunicationDocumentVersionConfigInfo?.ShortName || '').toLowerCase() === wanted);
  if (match.length !== 1) throw new Error(`Document version not found or ambiguous: ${requestedVersion}.`);
  return match[0];
}

function relationshipInfo(entry, name) {
  return entry?.[name]?.[`${name.replace('Rec', 'Info')}`] || {};
}

export function copyDocumentLayouts(sourceLayouts, versionUuid, configId, { preserveIdentity = false } = {}) {
  return items(sourceLayouts).map((entry) => {
    const info = relationshipInfo(entry, LAYOUT_REL);
    const uuidKey = LAYOUT_REL.replace('Rec', 'Uuid');
    const uuid = entry?.[LAYOUT_REL]?.[uuidKey];
    if (!info.CommunicationLayoutConfigUuid) return null;
    return { [LAYOUT_REL]: {
      ...(preserveIdentity && uuid ? { [uuidKey]: uuid } : {}),
      CommunicationDocumentVersionConfigCommunicationLayoutConfigRelInfo: withConfig({
        CommunicationLayoutConfigUuid: info.CommunicationLayoutConfigUuid,
        LayoutRelIndex: info.LayoutRelIndex ?? 0,
        LayoutAlwaysTriggerInd: Boolean(info.LayoutAlwaysTriggerInd),
        LayoutPlacement: info.LayoutPlacement || '',
        CommunicationDocumentVersionConfigUuid: versionUuid,
      }, configId),
    } };
  }).filter(Boolean);
}

export function copyDocumentStyles(sourceStyles, versionUuid, configId) {
  return items(sourceStyles).map((entry) => {
    const info = relationshipInfo(entry, 'CommunicationDocumentVersionConfigCommunicationStyleConfigRelRec');
    if (!info.CommunicationStyleConfigUuid) return null;
    return { CommunicationDocumentVersionConfigCommunicationStyleConfigRelRec: {
      CommunicationDocumentVersionConfigCommunicationStyleConfigRelInfo: withConfig({
        CommunicationStyleConfigUuid: info.CommunicationStyleConfigUuid,
        StyleRelIndex: info.StyleRelIndex ?? 0,
        StyleClassName: info.StyleClassName || '',
        CommunicationDocumentVersionConfigUuid: versionUuid,
      }, configId),
    } };
  }).filter(Boolean);
}

function companyRelationships(sourceCompanies, documentUuid, configId, { includeRelationUuid = false } = {}) {
  return items(sourceCompanies).map((entry) => {
    const rec = entry?.CompanyCommunicationDocumentConfigRelRec || entry || {};
    const info = rec.CompanyCommunicationDocumentConfigRelInfo || {};
    if (!info.CompanyUuid) return null;
    return { CompanyCommunicationDocumentConfigRelRec: {
      CompanyCommunicationDocumentConfigRelInfo: withConfig({
        CommunicationDocumentConfigUuid: documentUuid,
        CompanyUuid: info.CompanyUuid,
        OrgCompanyRole: info.OrgCompanyRole || '',
      }, configId),
      ...(includeRelationUuid && rec.CompanyCommunicationDocumentConfigRelUuid
        ? { CompanyCommunicationDocumentConfigRelUuid: rec.CompanyCommunicationDocumentConfigRelUuid }
        : {}),
    } };
  }).filter(Boolean);
}

export function buildCreateDocumentPayload({ shortName, name = shortName, description = '', version = '1.0', versionDescription = '', renderingType = 'Document', packagePageCountExcludeInd = false, effectiveDate, companies }) {
  const doc = required(shortName, 'Document short name');
  const companyRows = companyRelationships(companies, 'DUMMY', undefined);
  if (!companyRows.length) throw new Error('At least one company association is required.');
  return {
    CommunicationDocumentConfigRec: {
      CommunicationDocumentConfigInfo: { Name: required(name, 'Document name'), ShortName: doc, Desc: String(description ?? '') },
      Status: [{ StatusCode: 'Active', EffDtTm: date(effectiveDate) }],
    },
    CommunicationDocumentVersionConfigRec: {
      CommunicationDocumentVersionConfigInfo: {
        ShortName: required(version, 'Version'), Desc: String(versionDescription ?? ''), RenderingType: required(renderingType, 'Rendering type'),
        CommunicationDocumentConfigUuid: 'DUMMY', PackagePageCountExcludeInd: Boolean(packagePageCountExcludeInd),
      },
      Status: [{ StatusCode: 'Active', EffDtTm: date(effectiveDate) }],
    },
    CommunicationDocumentVersionLayouts: [],
    CommunicationDocumentVersionStyles: [],
    CommunicationDocumentVersionRoles: [],
    CompanyCommunicationDocuments: companyRows,
  };
}

/** Convert a read/create response into the compact aggregate accepted by the PUT endpoint. */
export function buildDocumentVersionUpdatePayload({ master, configId, layouts, styles, preserveRelationships = false }) {
  const document = unwrapDocument(master?.CommunicationDocumentConfigRec || master);
  const version = master?.CommunicationDocumentVersionConfigRec || {};
  const documentUuid = document.CommunicationDocumentConfigUuid;
  const versionUuid = version.CommunicationDocumentVersionConfigUuid;
  if (!documentUuid || !versionUuid) throw new Error('Document update requires document and version UUIDs.');
  const documentInfo = document.CommunicationDocumentConfigInfo || {};
  const versionInfo = version.CommunicationDocumentVersionConfigInfo || {};
  return {
    CommunicationDocumentConfigRec: {
      CommunicationDocumentConfigInfo: withConfig(documentInfo, configId),
      Status: statuses(document, configId),
      CommunicationDocumentConfigUuid: documentUuid,
    },
    CommunicationDocumentVersionConfigRec: {
      CommunicationDocumentVersionConfigInfo: withConfig({ ...versionInfo, CommunicationDocumentConfigUuid: documentUuid }, configId),
      Status: statuses(version, configId),
      CommunicationDocumentVersionConfigUuid: versionUuid,
    },
    CommunicationDocumentVersionLayouts: layouts === undefined ? copyDocumentLayouts(master?.CommunicationDocumentVersionLayouts, versionUuid, configId, { preserveIdentity: preserveRelationships }) : layouts,
    CommunicationDocumentVersionStyles: styles === undefined ? copyDocumentStyles(master?.CommunicationDocumentVersionStyles, versionUuid, configId) : styles,
    CommunicationDocumentVersionRoles: preserveRelationships ? items(master?.CommunicationDocumentVersionRoles) : [],
    CompanyCommunicationDocuments: companyRelationships(master?.CompanyCommunicationDocuments, documentUuid, configId, { includeRelationUuid: true }),
  };
}

function createdIds(created) {
  const documentUuid = created?.CommunicationDocumentConfigRec?.CommunicationDocumentConfigUuid;
  const versionUuid = created?.CommunicationDocumentVersionConfigRec?.CommunicationDocumentVersionConfigUuid;
  if (!documentUuid || !versionUuid) throw new Error('OCCS create response did not include document and version UUIDs.');
  return { documentUuid, versionUuid };
}

async function create(session, payload, configId, opts) {
  return mutateJson(session, 'POST', `${DOCUMENT_API}/CommunicationDocumentVersionMasterConfig`, payload, {
    headers: { transactionconfigid: String(configId) }, verbose: opts.verbose, timeout: opts.timeout,
  });
}

async function putVersion(session, versionUuid, payload, configId, opts) {
  return mutateJson(session, 'PUT', `${DOCUMENT_API}/CommunicationDocumentVersionMasterConfig/${versionUuid}`, payload, {
    headers: { transactionconfigid: String(configId) }, verbose: opts.verbose, timeout: opts.timeout,
  });
}

export async function documentCreateCommand(shortName, cmd) {
  const opts = options(cmd);
  const session = loadSession(selector(opts));
  const config = await resolveOpenConfigId(session, required(opts.configId, 'Config ID'), opts);
  const companies = [{ CompanyCommunicationDocumentConfigRelRec: { CompanyCommunicationDocumentConfigRelInfo: { CompanyUuid: required(opts.companyUuid, 'Company UUID'), OrgCompanyRole: opts.companyRole || 'Marketing' } } }];
  const payload = buildCreateDocumentPayload({ shortName, name: opts.name || shortName, description: opts.desc || '', version: opts.version || '1.0', versionDescription: opts.versionDesc || '', renderingType: opts.renderingType || 'Document', packagePageCountExcludeInd: Boolean(opts.excludePackagePageCount), effectiveDate: opts.effectiveDate || today(), companies });
  if (opts.dryRun) return output(opts, { ok: true, dryRun: true, operation: 'create-document', configId: config, payload }, ['Dry run: no OCCS changes made.']);
  const created = await create(session, payload, config.resolved, opts);
  const ids = createdIds(created);
  await get(session, `${DOCUMENT_API}/CommunicationDocumentVersionMasterConfig/${ids.versionUuid}`, { depth: true, limit: 20 }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
  output(opts, { ok: true, operation: 'create-document', configId: config, ...ids }, [`Created document ${shortName} v${opts.version || '1.0'}.`, `Document UUID: ${ids.documentUuid}`, `Version UUID: ${ids.versionUuid}`]);
}

export async function documentDuplicateCommand(sourceInput, targetShortName, cmd) {
  const opts = options(cmd);
  const session = loadSession(selector(opts));
  const config = await resolveOpenConfigId(session, required(opts.configId, 'Config ID'), opts);
  const source = await resolveDocument(session, sourceInput, opts);
  const documentMaster = await get(session, `${DOCUMENT_API}/CommunicationDocumentMasterConfig/${source.uuid}`, { depth: true, limit: 40 }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
  const sourceVersion = versionRecord(documentMaster, opts.fromVersion);
  const sourceVersionUuid = sourceVersion.CommunicationDocumentVersionConfigUuid;
  const sourceMaster = await get(session, `${DOCUMENT_API}/CommunicationDocumentVersionMasterConfig/${sourceVersionUuid}`, { depth: true, limit: 80 }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
  const sourceInfo = documentMaster.CommunicationDocumentConfigRec?.CommunicationDocumentConfigInfo || {};
  const versionInfo = sourceMaster.CommunicationDocumentVersionConfigRec?.CommunicationDocumentVersionConfigInfo || {};
  const companies = sourceMaster.CompanyCommunicationDocuments || documentMaster.CompanyCommunicationDocuments || [];
  const payload = buildCreateDocumentPayload({ shortName: targetShortName, name: opts.name || targetShortName, description: opts.desc ?? sourceInfo.Desc ?? '', version: opts.version || versionInfo.ShortName || '1.0', versionDescription: opts.versionDesc ?? versionInfo.Desc ?? '', renderingType: versionInfo.RenderingType || 'Document', packagePageCountExcludeInd: Boolean(versionInfo.PackagePageCountExcludeInd), effectiveDate: opts.effectiveDate || today(), companies });
  if (opts.dryRun) return output(opts, { ok: true, dryRun: true, operation: 'duplicate-document', configId: config, source, payload, layouts: items(sourceMaster.CommunicationDocumentVersionLayouts).length, styles: items(sourceMaster.CommunicationDocumentVersionStyles).length }, ['Dry run: no OCCS changes made.']);
  const created = await create(session, payload, config.resolved, opts);
  const ids = createdIds(created);
  const update = buildDocumentVersionUpdatePayload({
    master: created,
    configId: config.resolved,
    layouts: copyDocumentLayouts(sourceMaster.CommunicationDocumentVersionLayouts, ids.versionUuid, config.resolved),
    styles: copyDocumentStyles(sourceMaster.CommunicationDocumentVersionStyles, ids.versionUuid, config.resolved),
  });
  await putVersion(session, ids.versionUuid, update, config.resolved, opts);
  const verified = await get(session, `${DOCUMENT_API}/CommunicationDocumentVersionMasterConfig/${ids.versionUuid}`, { depth: true, limit: 80 }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
  const verifiedLayouts = items(verified?.CommunicationDocumentVersionLayouts).length;
  const verifiedStyles = items(verified?.CommunicationDocumentVersionStyles).length;
  output(opts, { ok: true, operation: 'duplicate-document', configId: config, source, ...ids, copiedLayouts: update.CommunicationDocumentVersionLayouts.length, copiedStyles: update.CommunicationDocumentVersionStyles.length, verifiedLayouts, verifiedStyles }, [`Duplicated ${source.shortName} as ${targetShortName}.`, `Copied ${verifiedLayouts} layout(s) and ${verifiedStyles} style(s).`]);
}

export async function documentDeleteCommand(input, cmd) {
  const opts = options(cmd);
  if (!opts.yes) throw new Error('Document deletion requires --yes.');
  const session = loadSession(selector(opts));
  const config = await resolveOpenConfigId(session, required(opts.configId, 'Config ID'), opts);
  const document = await resolveDocument(session, input, opts);
  const documentMaster = await get(session, `${DOCUMENT_API}/CommunicationDocumentMasterConfig/${document.uuid}`, { depth: true, limit: 80 }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
  const versions = items(documentMaster.CommunicationDocumentMasterVersions).map((entry) => entry?.CommunicationDocumentVersionConfigRec || entry || {}).filter((entry) => entry.CommunicationDocumentVersionConfigUuid);
  if (opts.dryRun) return output(opts, { ok: true, dryRun: true, operation: 'delete-document', configId: config, document, versionCount: versions.length, detachAssociations: Boolean(opts.detachAssociations) }, ['Dry run: no OCCS changes made.']);
  if (versions.length && !opts.detachAssociations) throw new Error('Document has version associations. Re-run with --detach-associations to remove them before deletion.');
  for (const version of versions) {
    const versionMaster = await get(session, `${DOCUMENT_API}/CommunicationDocumentVersionMasterConfig/${version.CommunicationDocumentVersionConfigUuid}`, { depth: true, limit: 80 }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
    const update = buildDocumentVersionUpdatePayload({ master: versionMaster, configId: config.resolved, layouts: [], styles: [] });
    await putVersion(session, version.CommunicationDocumentVersionConfigUuid, update, config.resolved, opts);
  }
  await deleteJson(session, `${DOCUMENT_API}/CommunicationDocumentMasterConfig/${document.uuid}`, { headers: { transactionconfigid: String(config.resolved) }, verbose: opts.verbose, timeout: opts.timeout });
  output(opts, { ok: true, operation: 'delete-document', configId: config, document, detachedVersions: versions.length }, [`Deleted document ${document.shortName}.`]);
}

export function versionAssociations(master, key) {
  const value = master[key];
  if (value?.HasMore || value?.hasMore) {
    throw new Error(`OCCS returned an incomplete ${key} list.`);
  }
  return items(value);
}

export function readDocumentStyleRows(master) {
  return readStyleRows(master, 'CommunicationDocumentVersionStyles', STYLE_REL);
}

export function readStyleRows(master, collection, relation) {
  return versionAssociations(master, collection).map((entry) => {
    const info = relationshipInfo(entry, relation);
    if (!info.CommunicationStyleConfigUuid) {
      throw new Error('The resource contains a style association without a style UUID.');
    }
    return {
      styleUuid: info.CommunicationStyleConfigUuid,
      shortName: entry.CommunicationStyleConfigRec?.CommunicationStyleConfigInfo?.ShortName || entry.ShortName || '',
      className: info.StyleClassName ?? '',
      index: Number(info.StyleRelIndex ?? 0),
      relationshipUuid: entry[relation]?.[relation.replace(/Rec$/, 'Uuid')] || '',
    };
  }).sort((left, right) => left.index - right.index);
}

export function styleValues(rows) {
  return rows.map(({ styleUuid, className }) => [styleUuid, className]);
}

export function styleRevision(rows) {
  return JSON.stringify(rows.map(({ styleUuid, className, index, relationshipUuid }) =>
    [styleUuid, className, index, relationshipUuid]));
}

export function planDocumentStyles(input, versionUuid, current, catalog, configId) {
  return planStyleAssociations(input, versionUuid, current, catalog, configId, {
    relation: STYLE_REL, parentKey: 'CommunicationDocumentVersionConfigUuid', firstIndex: 0,
  });
}

export function planStyleAssociations(input, versionUuid, current, catalog, configId, { relation, parentKey, firstIndex, revision = styleRevision(current) }) {
  if (input?.versionUuid !== versionUuid || typeof input.revision !== 'string' || !Array.isArray(input.styles)) {
    throw new Error('Start with the exported JSON for this resource and edit its styles array.');
  }
  const desired = input.styles.map((row, index) => {
    const styleUuid = required(row?.styleUuid, `Style UUID on row ${index + 1}`);
    const className = row.className ?? '';
    if (typeof className !== 'string') throw new Error(`Style class on row ${index + 1} must be a string.`);
    return { styleUuid, className, relationshipUuid: row.relationshipUuid || '' };
  });
  const unchanged = JSON.stringify(styleValues(desired)) === JSON.stringify(styleValues(current));
  if (unchanged) return { changed: false, desired, styles: [] };
  if (input.revision !== revision) {
    throw new Error('The styles changed after they were loaded. Reload them before applying edits.');
  }
  const byUuid = new Map(current.filter(row => row.relationshipUuid).map(row => [row.relationshipUuid, row]));
  const used = new Set();
  const available = new Set([...current.map(row => row.styleUuid), ...catalog.map(row => row.uuid)]);
  const styles = desired.map(({ styleUuid, className, relationshipUuid }, index) => {
    if (!available.has(styleUuid)) throw new Error(`Style UUID is unavailable: ${styleUuid}.`);
    const existing = byUuid.get(relationshipUuid);
    if (relationshipUuid && (!existing || used.has(relationshipUuid))) {
      throw new Error('Unknown or repeated style relationship. Reload the document styles and try again.');
    }
    if (relationshipUuid) used.add(relationshipUuid);
    const keepIdentity = existing && existing.styleUuid === styleUuid;
    return { [relation]: {
      ...(keepIdentity ? { [relation.replace(/Rec$/, 'Uuid')]: relationshipUuid } : {}),
      [relation.replace(/Rec$/, 'Info')]: {
        CommunicationStyleConfigUuid: styleUuid,
        [parentKey]: versionUuid,
        StyleClassName: className,
        StyleRelIndex: firstIndex + index,
        ConfigId: String(configId),
      },
    } };
  });
  return { changed: true, desired, styles };
}

async function documentStyleTarget(session, input, opts) {
  const document = await resolveDocument(session, input, opts);
  const master = await get(session, `${DOCUMENT_API}/CommunicationDocumentMasterConfig/${document.uuid}`,
    { depth: true, limit: 40 }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
  return { ...document, shortName: master.CommunicationDocumentConfigRec?.CommunicationDocumentConfigInfo?.ShortName || document.shortName, master };
}

async function readVersionMaster(session, versionUuid, opts) {
  return get(session, `${DOCUMENT_API}/CommunicationDocumentVersionMasterConfig/${versionUuid}`,
    { depth: true, limit: 80 }, opts.verbose, { timeout: opts.timeout, throwOnError: true });
}

export async function readEffectiveDocumentStyles(session, input, effectiveDate = today(), opts) {
  date(effectiveDate);
  const { master } = await documentStyleTarget(session, input, opts);
  const candidates = documentVersions(master).flatMap(record => {
    const uuid = record.CommunicationDocumentVersionConfigUuid;
    if (!uuid) return [];
    return statuses(record).flatMap(status => {
      const effectiveAt = String(status.EffDtTm ?? '');
      return status.StatusCode === 'Active' && effectiveAt && effectiveAt.slice(0, 10) <= effectiveDate
        ? [{ uuid, effectiveAt }] : [];
    });
  });
  candidates.sort((left, right) => right.effectiveAt.localeCompare(left.effectiveAt));
  if (!candidates.length) return [];
  return readDocumentStyleRows(await readVersionMaster(session, candidates[0].uuid, opts));
}

export async function runStyleCommand(opts, action) {
  try {
    return await action();
  } catch (error) {
    const message = error?.message || 'Document style command failed.';
    if (opts.json) {
      writeStdoutJSON({ ok: false, error: { message, status: error?.response?.status } });
    } else {
      console.error(message);
    }
    process.exitCode = 1;
  }
}

export function styleOutput(opts, value, lines) {
  // Style class strings must survive an export and import verbatim.
  if (opts.json) return process.stdout.write(JSON.stringify(value, null, opts.pretty ? 2 : undefined) + '\n');
  console.log(lines.join('\n'));
}

export async function documentStylesCommand(input, version, cmd, command) {
  const opts = options(command || cmd);
  return runStyleCommand(opts, () => showDocumentStyles(input, version, opts));
}

export async function documentSetStylesCommand(input, version, cmd, command) {
  const opts = options(command || cmd);
  return runStyleCommand(opts, () => setDocumentStyles(input, version, opts));
}

async function showDocumentStyles(input, version, opts) {
  const session = loadSession(selector(opts));
  const { master, ...document } = await documentStyleTarget(session, input, opts);
  const result = { ok: true, document };
  if (opts.catalog) result.catalog = await loadStyleCatalog(session, opts);
  if (!version) {
    result.versions = documentVersions(master).map(record => ({
      shortName: record.CommunicationDocumentVersionConfigInfo?.ShortName,
      uuid: record.CommunicationDocumentVersionConfigUuid,
    })).filter(record => record.shortName && record.uuid);
    return styleOutput(opts, result, result.versions.map(row => row.shortName));
  }
  const versionUuid = required(versionRecord(master, version).CommunicationDocumentVersionConfigUuid, 'Version UUID');
  const rows = readDocumentStyleRows(await readVersionMaster(session, versionUuid, opts));
  Object.assign(result, { version, versionUuid, revision: styleRevision(rows), styles: rows });
  styleOutput(opts, result, rows.map(row => `${row.index}\t${row.shortName || row.styleUuid}\t${row.className}`));
}

async function setDocumentStyles(input, version, opts) {
  const desired = JSON.parse(await readFile(opts.file, 'utf8'));
  const session = loadSession(selector(opts));
  const configId = await resolveOpenConfigId(session, required(opts.configId, 'Config ID'), opts);
  const { master, ...document } = await documentStyleTarget(session, input, opts);
  const versionUuid = required(versionRecord(master, version).CommunicationDocumentVersionConfigUuid, 'Version UUID');
  let versionMaster = await readVersionMaster(session, versionUuid, opts);
  let current = readDocumentStyleRows(versionMaster);
  const catalog = await verifyNewStyles(session, desired?.styles, current, opts);
  if (catalog.length) {
    versionMaster = await readVersionMaster(session, versionUuid, opts);
    current = readDocumentStyleRows(versionMaster);
  }
  const plan = planDocumentStyles(desired, versionUuid, current, catalog, configId.resolved);
  const result = { ok: true, document, version, versionUuid, configId, changed: plan.changed, styles: current, revision: styleRevision(current) };
  if (opts.dryRun) {
    return styleOutput(opts, { ...result, dryRun: true, plannedStyles: plan.desired },
      ['Dry run: no OCCS changes made.', ...plan.desired.map(row => `${row.styleUuid}\t${row.className}`)]);
  }
  if (!plan.changed) return styleOutput(opts, result, ['Document styles already match.']);
  versionAssociations(versionMaster, 'CommunicationDocumentVersionRoles');
  const payload = buildDocumentVersionUpdatePayload({
    master: versionMaster, configId: configId.resolved, styles: plan.styles, preserveRelationships: true,
  });
  if (payload.CommunicationDocumentVersionLayouts.length !== versionAssociations(versionMaster, 'CommunicationDocumentVersionLayouts').length ||
      payload.CompanyCommunicationDocuments.length !== versionAssociations(versionMaster, 'CompanyCommunicationDocuments').length) {
    throw new Error('OCCS returned incomplete layout or company associations. No changes were submitted.');
  }
  await putVersion(session, versionUuid, payload, configId.resolved, opts);
  const verified = readDocumentStyleRows(await readVersionMaster(session, versionUuid, opts));
  if (JSON.stringify(styleValues(verified)) !== JSON.stringify(styleValues(plan.desired))) {
    throw new Error('OCCS accepted the write, but the saved styles or order did not match. Reload the document version to review its state.');
  }
  styleOutput(opts, { ...result, styles: verified, revision: styleRevision(verified) },
    [`Saved ${verified.length} style association(s) for ${document.shortName} version ${version}.`]);
}
