import { readFile } from 'node:fs/promises';
import { get, mutateJson } from './api.js';
import { findArtifactByShortName } from './artifactLookup.js';
import { resolveOpenConfigId } from './configs.js';
import { buildVersionUpdateStyles, resolveSourceContentVersion } from './contents.js';
import {
  planStyleAssociations, readEffectiveDocumentStyles, readStyleRows, runStyleCommand, styleOutput,
  styleRevision, styleValues, versionAssociations,
} from './documentAuthoring.js';
import { loadSession } from './session.js';
import { loadStyleCatalog, verifyNewStyles } from './styles.js';

const targets = {
  layout: {
    api: '/api/CommunicationDocument/v1',
    type: 'CommunicationLayout',
    collection: 'CommunicationLayoutStyles',
    relation: 'CommunicationLayoutConfigCommunicationStyleConfigRelRec',
    parentKey: 'CommunicationLayoutConfigUuid',
  },
  content: {
    api: '/api/CommunicationContent/v1',
    type: 'CommunicationContent',
    collection: 'CommunicationContentVersionStyles',
    relation: 'CommunicationStyleConfigCommunicationContentVersionConfigRelRec',
    parentKey: 'CommunicationContentVersionConfigUuid',
  },
};

async function loadTarget(session, kind, input, version, opts) {
  if (kind !== 'layout' && kind !== 'content') throw new Error('Choose layout or content.');
  if (kind === 'layout' && version) throw new Error('Layout styles are associated with the layout itself.');
  const schema = targets[kind];
  const { api, type } = schema;
  const recordKey = type + 'ConfigRec';
  const infoKey = type + 'ConfigInfo';
  const uuidKey = type + 'ConfigUuid';
  let uuid = input;
  if (!/^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(input)) {
    const match = await findArtifactByShortName(session, `${api}/${recordKey}`, infoKey + '.ShortName', input,
      row => ({ shortName: (row[recordKey] || row)[infoKey]?.ShortName }), opts);
    uuid = (match[recordKey] || match)[uuidKey];
    if (!uuid) throw new Error(`No UUID was returned for ${input}.`);
  }
  const read = path => get(session, path, { depth: true, limit: 40 }, opts.verbose,
    { timeout: opts.timeout, throwOnError: true });
  let endpoint = `${api}/${type}MasterConfig/${uuid}`;
  let master = await read(endpoint);
  const record = master[recordKey];
  if (!record || record[uuidKey]?.toLowerCase() !== uuid.toLowerCase()) {
    throw new Error(`Comms returned a different ${kind} for ${input}.`);
  }
  const resource = { uuid: record[uuidKey], shortName: record[infoKey]?.ShortName || input };
  if (kind === 'content' && !version) {
    const versions = versionAssociations(master, 'CommunicationContentMasterVersions')
      .map(row => row.CommunicationContentVersionConfigRec || row)
      .map(row => ({ uuid: row.CommunicationContentVersionConfigUuid, shortName: row.CommunicationContentVersionConfigInfo?.ShortName }))
      .filter(row => row.uuid && row.shortName);
    return { resource, versions };
  }
  const versionUuid = kind === 'layout' ? resource.uuid
    : resolveSourceContentVersion(master, version).CommunicationContentVersionConfigUuid;
  if (!versionUuid) throw new Error(`Comms did not return a UUID for version ${version}.`);
  if (kind === 'content') {
    endpoint = `${api}/${type}VersionMasterConfig/${versionUuid}`;
    master = await read(endpoint);
    if (master.CommunicationContentVersionConfigRec?.CommunicationContentVersionConfigUuid !== versionUuid) {
      throw new Error('Comms returned a different content version.');
    }
  }
  return { resource, version, versionUuid, schema, endpoint, master, read };
}

function configRecord(master, type, configId) {
  const record = master[type + 'Rec'];
  if (!record?.[type + 'Uuid'] || !record[type + 'Info']) {
    throw new Error(`Comms returned incomplete ${type} details.`);
  }
  return {
    [type + 'Uuid']: record[type + 'Uuid'],
    [type + 'Info']: { ...record[type + 'Info'], ConfigId: configId },
    Status: versionAssociations(record, 'Status').map(row => ({ ...row, ConfigId: configId })),
  };
}

const CONTENT_DATA = 'CommunicationContentVersionConfigData';

function contentStyleClasses(master) {
  const info = master.CommunicationContentVersionConfigRec?.CommunicationContentVersionConfigInfo || {};
  const classes = versionAssociations(info, CONTENT_DATA)[0]?.StyleClassName;
  return classes === undefined ? [] : versionAssociations({ StyleClassName: classes }, 'StyleClassName');
}

function resourceRevision(styles, classes) {
  const revision = styleRevision(styles);
  return classes === undefined ? revision : JSON.stringify([revision, classes]);
}

export function buildResourceStylesUpdate(kind, master, styles, configId, classes) {
  const { type, collection } = targets[kind];
  const resourceKey = type + 'ConfigRec';
  const payload = { [resourceKey]: configRecord(master, type + 'Config', configId), [collection]: styles };
  if (kind === 'content') {
    const version = configRecord(master, type + 'VersionConfig', configId);
    const info = version.CommunicationContentVersionConfigInfo;
    if (info[CONTENT_DATA] !== undefined || classes !== undefined) {
      info[CONTENT_DATA] = versionAssociations(info, CONTENT_DATA).map(row => ({ ...row, ConfigId: configId }));
      if (classes !== undefined) {
        info[CONTENT_DATA][0] = { ...info[CONTENT_DATA][0], StyleClassName: classes, ConfigId: configId };
      }
    }
    payload.CommunicationContentVersionConfigRec = version;
  } else {
    for (const [key, relation] of [
      ['CommunicationLayoutContents', 'CommunicationLayoutConfigCommunicationContentConfigRel'],
      ['CommunicationLayoutLayouts', 'CommunicationLayoutConfigCommunicationLayoutConfigRel'],
      ['CommunicationLayoutStructures', 'UserDefinedDataStructureConfigEntityRel'],
    ]) {
      payload[key] = versionAssociations(master, key).map(row => {
        const record = row[relation + 'Rec'];
        if (!record?.[relation + 'Uuid'] || !record[relation + 'Info']) {
          throw new Error(`Comms returned incomplete ${key} relationships.`);
        }
        return { [relation + 'Rec']: {
          [relation + 'Uuid']: record[relation + 'Uuid'],
          [relation + 'Info']: { ...record[relation + 'Info'], ConfigId: configId },
        } };
      });
    }
  }
  return payload;
}

async function styleClassContext(session, opts) {
  async function suggestions(key, read) {
    try {
      const rows = await read();
      return { [key]: [...new Set(rows.map(row => row.className).filter(Boolean))] };
    } catch {
      // Keep suggestions from the other source and allow manual entry.
      return {};
    }
  }
  const [layout, document] = await Promise.all([
    opts.layout ? suggestions('layoutStyleClasses', async () => {
      const layout = await loadTarget(session, 'layout', opts.layout, undefined, opts);
      return readStyleRows(layout.master, layout.schema.collection, layout.schema.relation);
    }) : {},
    opts.document ? suggestions('documentStyleClasses',
      () => readEffectiveDocumentStyles(session, opts.document, opts.effectiveDate, opts)) : {},
  ]);
  return { ...layout, ...document };
}

export async function listResourceStyleCatalog(_opts, command) {
  const opts = command.optsWithGlobals();
  return runStyleCommand(opts, async () => {
    const session = loadSession({ sessionName: opts.session });
    const catalog = await loadStyleCatalog(session, opts);
    const context = await styleClassContext(session, opts);
    return styleOutput(opts, { ok: true, catalog, ...context },
      catalog.map(row => `${row.shortName}\t${row.uuid}`));
  });
}

export async function listResourceStyles(kind, input, version, _opts, command) {
  const opts = command.optsWithGlobals();
  return runStyleCommand(opts, async () => {
    const session = loadSession({ sessionName: opts.session });
    const target = await loadTarget(session, kind, input, version, opts);
    const result = { ok: true, resource: target.resource };
    if (opts.catalog) result.catalog = await loadStyleCatalog(session, opts);
    if (kind === 'content') Object.assign(result, await styleClassContext(session, opts));
    if (target.versions) {
      result.versions = target.versions;
      return styleOutput(opts, result, result.versions.map(row => row.shortName));
    }
    const styles = readStyleRows(target.master, target.schema.collection, target.schema.relation);
    const classes = kind === 'content' ? contentStyleClasses(target.master) : undefined;
    Object.assign(result, { version, versionUuid: target.versionUuid, styles, revision: resourceRevision(styles, classes),
      ...(classes === undefined ? {} : { contentStyleClasses: classes }) });
    return styleOutput(opts, result, styles.map(row => `${row.index}\t${row.shortName || row.styleUuid}\t${row.className}`));
  });
}

export async function saveResourceStyles(kind, input, version, _opts, command) {
  const opts = command.optsWithGlobals();
  return runStyleCommand(opts, async () => {
    if (kind === 'content' && !version) throw new Error('Choose a content version before saving.');
    const session = loadSession({ sessionName: opts.session });
    const config = await resolveOpenConfigId(session, opts.configId, opts);
    const desired = JSON.parse(await readFile(opts.file, 'utf8'));
    const target = await loadTarget(session, kind, input, version, opts);
    const { schema, versionUuid } = target;
    const rows = master => readStyleRows(master, schema.collection, schema.relation);
    let master = target.master;
    let current = rows(master);
    const catalog = await verifyNewStyles(session, desired?.styles, current, opts);
    if (catalog.length) {
      master = await target.read(target.endpoint);
      current = rows(master);
    }
    const configId = String(config.resolved);
    const currentClasses = kind === 'content' ? contentStyleClasses(master) : undefined;
    const desiredClasses = desired?.contentStyleClasses;
    if (desiredClasses !== undefined && (kind !== 'content' || !Array.isArray(desiredClasses)
        || desiredClasses.some(name => typeof name !== 'string' || !name.trim()))) {
      throw new Error('Content style classes must be a list of non-empty names for a content version.');
    }
    const revision = resourceRevision(current, currentClasses);
    const expectedRevision = desiredClasses === undefined && desired?.revision === styleRevision(current)
      ? desired.revision : revision;
    const plan = planStyleAssociations(desired, versionUuid, current, catalog, configId,
      { ...schema, revision: expectedRevision, firstIndex: current[0]?.index === 0 ? 0 : 1 });
    const classesChanged = desiredClasses !== undefined && JSON.stringify(currentClasses) !== JSON.stringify(desiredClasses);
    if (classesChanged && desired.revision !== revision) {
      throw new Error('The styles or content style classes changed after they were loaded. Reload before applying edits.');
    }
    const changed = plan.changed || classesChanged;
    const result = { ok: true, resource: target.resource, version, versionUuid, configId: config,
      changed, styles: current, revision, ...(currentClasses === undefined ? {} : { contentStyleClasses: currentClasses }) };
    if (!changed) return styleOutput(opts, result, ['Styles already match.']);
    const styles = plan.changed ? plan.styles
      : buildVersionUpdateStyles(master[schema.collection], versionUuid, configId);
    const payload = buildResourceStylesUpdate(kind, master, styles, configId, classesChanged ? desiredClasses : undefined);
    if (opts.dryRun) return styleOutput(opts, { ...result, dryRun: true, plannedStyles: plan.desired,
      ...(desiredClasses === undefined ? {} : { plannedContentStyleClasses: desiredClasses }) },
      ['Dry run: no OCCS changes made.']);
    await mutateJson(session, 'PUT', target.endpoint, payload, {
      headers: { transactionconfigid: configId }, verbose: opts.verbose, timeout: opts.timeout,
    });
    const updated = await target.read(target.endpoint);
    const verified = rows(updated);
    const verifiedClasses = kind === 'content' ? contentStyleClasses(updated) : undefined;
    if (JSON.stringify(styleValues(verified)) !== JSON.stringify(styleValues(plan.desired))
        || JSON.stringify(verifiedClasses) !== JSON.stringify(desiredClasses ?? currentClasses)) {
      throw new Error('Comms accepted the write, but the saved styles or class names did not match. Reload the resource to review its state.');
    }
    return styleOutput(opts, { ...result, styles: verified, revision: resourceRevision(verified, verifiedClasses),
      ...(verifiedClasses === undefined ? {} : { contentStyleClasses: verifiedClasses }) }, ['Saved styles.']);
  });
}
