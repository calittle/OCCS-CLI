import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { assertCacheUnlocked } from './fieldUsageCache.js';

const categories = { packages: 'Package', documents: 'Document', layouts: 'Layout', contents: 'Content' };
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nodeKey = (type, name) => `${type}:${name}`;

// This is a conservative static inventory, not a render simulation.
export function findFieldUsage(cache, field, { latestVersion = false } = {}) {
  if (!field?.trim()) throw new Error('A field name is required.');
  cache = path.resolve(cache);
  if (!fs.statSync(cache).isDirectory()) throw new Error('Cache must be a directory.');
  assertCacheUnlocked(cache);
  const snapshot = fs.existsSync(path.join(cache, 'field-usage-cache.json')) ? fs.readFileSync(path.join(cache, 'field-usage-cache.json'), 'utf8') : null;
  const warnings = [], files = [], rows = [], edges = [], mappings = new Set();
  const coverage = {};
  const selectedVersions = new Map();
  const compareVersions = (a, b) => a.replace(/^v/i, '').localeCompare(b.replace(/^v/i, ''), 'en', { numeric: true, sensitivity: 'base' });
  const identity = value => value?.ShortName || value?.Name || value?.['$$Id'];
  const addEdge = (source, target, file, location) => {
    if (source !== target) edges.push({ source, target, file, location });
  };
  for (const [folder, type] of Object.entries(categories)) {
    const root = path.join(cache, folder);
    coverage[folder] = { files: 0, blobs: 0 };
    if (!fs.existsSync(root)) { warnings.push(`Missing ${folder} cache.`); continue; }
    const visit = dir => {
      let entries = fs.readdirSync(dir, { withFileTypes: true });
      const relativeDir = path.relative(cache, dir).split(path.sep);
      if (latestVersion && relativeDir.length === 3 && relativeDir[2] === 'versions') {
        const versionId = entry => entry.isDirectory() ? entry.name : entry.name.replace(/(?:_expanded)?\.json$/i, '');
        const candidates = entries.filter(entry => !entry.isSymbolicLink() && (entry.isDirectory() || entry.name.endsWith('.json')));
        const latest = candidates.map(versionId).sort(compareVersions).at(-1);
        if (latest) {
          selectedVersions.set(nodeKey(type, relativeDir[1]), latest);
          entries = entries.filter(entry => versionId(entry) === latest);
        }
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) { warnings.push(`Skipped symbolic link: ${path.relative(cache, full)}`); continue; }
        if (entry.isDirectory()) visit(full);
        else if (/\.(json|blob)$/i.test(entry.name)) {
          const relative = path.relative(cache, full).split(path.sep).join('/');
          const parts = relative.split('/');
          if (parts.length < 3) continue; // catalog index, not a resource
          const vi = parts.indexOf('versions');
          const version = vi < 0 ? '' : (parts.length > vi + 2 ? parts[vi + 1] : path.basename(full, '.json'));
          const record = { type, name: parts[1], version, file: relative, full };
          if (entry.name.endsWith('.json')) {
            coverage[folder].files++;
            try { record.data = JSON.parse(fs.readFileSync(full, 'utf8')); }
            catch { warnings.push(`Unreadable JSON: ${relative}`); continue; }
          } else { coverage[folder].blobs++; record.blob = fs.readFileSync(full, 'utf8'); }
          files.push(record);
        }
      }
    };
    visit(root);
  }
  // Master exports carry historical versions too. Filter these before walking
  // relationships so old metadata cannot reintroduce retired dependencies.
  if (latestVersion) {
    for (const rec of files) {
      if (!rec.data) continue;
      const key = `Communication${rec.type}MasterVersions`;
      const versions = rec.data[key];
      if (!Array.isArray(versions)) continue;
      const selected = selectedVersions.get(nodeKey(rec.type, rec.name));
      rec.data[key] = versions.filter(entry => {
        const record = entry[`Communication${rec.type}VersionConfigRec`] || entry;
        const name = record[`Communication${rec.type}VersionConfigInfo`]?.ShortName;
        return selected && name === selected;
      });
      if (!selected && versions.length) warnings.push(`No cached version artifacts for ${rec.type}:${rec.name}; historical master versions excluded.`);
    }
  }
  // Resolve safe folder names back to resource short names before building relationships.
  const names = new Map();
  for (const rec of files) {
    if (!rec.data) continue;
    const root = rec.data[`Communication${rec.type}ConfigRec`];
    const name = identity(root?.[`Communication${rec.type}ConfigInfo`]);
    if (name) names.set(nodeKey(rec.type, rec.name), name);
  }
  for (const rec of files) rec.name = names.get(nodeKey(rec.type, rec.name)) || rec.name;
  const add = (rec, kind, location, evidence, owner) => rows.push({
    resourceType: rec.type, resource: rec.name, version: rec.version, kind,
    file: rec.file, location, evidence: String(evidence), owner: owner || nodeKey(rec.type, rec.name),
  });
  // AT field paths let conditions expressed as JSONPath be linked back to their field name.
  for (const rec of files) {
    if (path.basename(rec.file) !== 'AssemblyTemplate.json') continue;
    for (const f of rec.data?.Fields || []) {
      if (f.Name === field && typeof f.Path === 'string' && f.Path) mappings.add(f.Path);
    }
  }
  const token = new RegExp(`(?<![\\w$-])${escapeRegex(field)}(?![\\w-])`);
  const references = text => {
    const normalized = text.replace(/@\./g, '$.');
    return token.test(text) || [...mappings].some(p => normalized.includes(p) && !/[\w.\[]/.test(normalized[normalized.indexOf(p) + p.length] || ''));
  };
  const conditionPayloads = function* (text) {
    // Comms rich text may embed $Data JSON with unescaped quotes inside a
    // Condition/Text string. Preserve these tokens while parsing outer properties.
    // This is data extraction only; never evaluate expressions from the cache.
    let prefix = '__FIELD_USAGE_NESTED_DATA_';
    while (text.includes(prefix)) prefix += '_';
    const nested = [];
    const hide = raw => { const marker = `${prefix}${nested.length}__`; nested.push(raw); return marker; };
    const nestedMasked = text.replace(/<comms-data\b[^>]*>[\s\S]*?<\/comms-data>/gi, hide)
      .replace(/<\/?[a-z][^>]*>/gi, hide)
      .replace(/\$Data\s*\{[^{}]*\}/g, hide);
    // Rich-text editors also introduce nonbreaking whitespace and smart quote
    // delimiters. Normalize syntax outside ordinary JSON strings only, retaining
    // literal whitespace/quotes in resource names and authored text.
    let masked = '', quoteStyle = null, syntaxEscaped = false;
    for (const ch of nestedMasked) {
      if (quoteStyle) {
        if (syntaxEscaped) { masked += ch; syntaxEscaped = false; }
        else if (ch === '\\') { masked += ch; syntaxEscaped = true; }
        else if ((quoteStyle === 'straight' && ch === '"') || (quoteStyle === 'smart' && /[“”]/.test(ch))) {
          masked += '"'; quoteStyle = null;
        } else masked += ch;
      } else if (ch === '"' || /[“”]/.test(ch)) {
        quoteStyle = ch === '"' ? 'straight' : 'smart'; masked += '"';
      } else masked += ch === '\u00a0' ? ' ' : ch;
    }
    const restore = value => {
      if (typeof value === 'string') return value.replace(new RegExp(`${prefix}(\\d+)__`, 'g'), (_, i) => nested[Number(i)]);
      if (Array.isArray(value)) return value.map(restore);
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, restore(child)]));
      return value;
    };
    for (const match of masked.matchAll(/\$Cond\s*\{/g)) {
      const start = match.index + match[0].length - 1;
      let depth = 0, quoted = false, escaped = false, complete = false;
      for (let i = start; i < masked.length; i++) {
        const ch = masked[i];
        if (quoted) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') quoted = false;
        } else if (ch === '"') quoted = true;
        else if (ch === '{') depth++;
        else if (ch === '}' && --depth === 0) {
          try { yield restore(JSON.parse(masked.slice(start, i + 1))); } catch { yield null; }
          complete = true;
          break;
        }
      }
      if (!complete) yield null;
    }
  };
  const contentReferences = (text, owner, rec, location) => {
    for (const payload of conditionPayloads(text)) {
      if (!payload) { warnings.push(`Unparsed conditional content reference: ${rec.file} ${location}`); continue; }
      const targets = Array.isArray(payload.Content) ? payload.Content : [payload.Content];
      for (const target of targets) if (typeof target === 'string') addEdge(owner, nodeKey('Content', target), rec.file, location);
    }
  };
  for (const rec of files) {
    const rootOwner = nodeKey(rec.type, rec.name);
    if (rec.blob !== undefined) {
      const dom = new JSDOM(rec.blob, { includeNodeLocations: true });
      try {
        const selector = 'comms-data,comms-cond,comms-loop,comms-transform';
        const tags = [...dom.window.document.querySelectorAll(selector)].map(tag => ({
          tag, location: `blob:${dom.nodeLocation(tag)?.startOffset ?? 0}`,
        }));
        // CCS stores Comms chips both as elements and as encoded markup in text
        // nodes. Interpret one decoded text layer, preserving literal entities.
        const walker = dom.window.document.createTreeWalker(dom.window.document.body, dom.window.NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!/<comms-(data|cond|loop|transform)\b/i.test(node.nodeValue)) continue;
          if (node.parentElement?.closest('script,style,textarea')) continue;
          const fragment = JSDOM.fragment(node.nodeValue.replace(/&/g, '&amp;'));
          let index = 0;
          for (const tag of fragment.querySelectorAll(selector)) tags.push({
            tag, location: `blob:${dom.nodeLocation(node)?.startOffset ?? 0} (encoded tag ${++index})`,
          });
        }
        for (const { tag, location } of tags) {
          const type = tag.localName.slice(6);
          // Loop headers use their first comms-data child as the iterator ID.
          // Visit child data nodes separately so fields in the body remain output references.
          if ((type === 'loop' || type === 'transform') && tag.querySelector('comms-data')) continue;
          const text = tag.textContent;
          let dataText = text;
          // JSON-serialized conditional strings escape their nested data quotes;
          // legacy rich text leaves them raw. Accept both without repeated entity decoding.
          if (type === 'data') {
            try { dataText = JSON.parse(`"${text}"`); } catch { /* already an ordinary data payload */ }
          }
          const ids = [...dataText.matchAll(/"Id"\s*:\s*"((?:\\.|[^"\\])*)"/g)].map(m => { try { return JSON.parse(`"${m[1]}"`); } catch { return ''; } });
          const conditions = [...conditionPayloads(text)];
          const conditionMatch = conditions.length ? conditions.some(p => p && typeof p.Condition === 'string' && references(p.Condition)) : references(text);
          if (type === 'cond' ? conditionMatch : ids.includes(field)) {
            const loop = tag.closest('comms-loop');
            const conditional = type !== 'cond' && tag.closest('comms-cond');
            const usedInCondition = conditional && [...conditionPayloads(conditional.textContent)]
              .some(payload => payload && typeof payload.Condition === 'string' && payload.Condition.includes(text));
            const kind = type === 'cond' || usedInCondition ? 'condition' :
              type === 'loop' || (loop && loop.querySelector('comms-data') === tag) ? 'iteration' : 'output';
            add(rec, kind, location, tag.outerHTML);
          }
        }
        contentReferences(dom.window.document.body.textContent, rootOwner, rec, 'blob');
      } finally { dom.window.close(); }
      continue;
    }
    const walk = (value, location, owner, context = '') => {
      if (Array.isArray(value)) { value.forEach((v, i) => walk(v, `${location}[${i}]`, owner, context)); return; }
      if (!value || typeof value !== 'object') return;
      const name = identity(value);
      let nextOwner = owner;
      const type = /Layouts?$/i.test(context) ? 'Layout' : /Contents?$/i.test(context) ? 'Content' : /Documents?$/i.test(context) ? 'Document' : null;
      if (name && type) { nextOwner = nodeKey(type, name); addEdge(owner, nextOwner, rec.file, location); }
      if (/Fields?$/i.test(context) && value.Name === field) {
        add(rec, path.basename(rec.file) === 'AssemblyTemplate.json' && location.startsWith('$.Fields[') ? 'declaration' : 'iteration mapping', location, JSON.stringify(value), owner);
        if (value.Path) add(rec, 'mapping', `${location}.Path`, value.Path, owner);
      }
      for (const [key, child] of Object.entries(value)) {
        const loc = `${location}.${key}`;
        // Expanded Comms references contain a ConfigRec and its ShortName.
        const targetType = key.match(/^Communication(Document|Layout|Content)ConfigRec$/)?.[1];
        const targetName = targetType && identity(child?.[`Communication${targetType}ConfigInfo`]);
        if (targetName) addEdge(owner, nodeKey(targetType, targetName), rec.file, loc);
        if (typeof child === 'string') {
          const kind = /condition|trigger/i.test(key) ? 'condition' : /path|expression/i.test(key) ? (/iteration/i.test(location) ? 'iteration' : 'expression') : null;
          if (kind && !(key === 'Path' && /Fields?$/i.test(context) && value.Name === field) && references(child)) add(rec, kind, loc, child, nextOwner);
          if (key === 'ShortName' && name && /Contents|Layouts|Documents/i.test(location)) {
            const t = /Content/.test(location) ? 'Content' : /Layout/.test(location) ? 'Layout' : 'Document';
            addEdge(rootOwner, nodeKey(t, child), rec.file, loc);
          }
          contentReferences(child, nextOwner, rec, loc);
        } else walk(child, loc, nextOwner, key);
      }
    };
    walk(rec.data, '$', rootOwner);
  }
  if (!files.some(f => path.basename(f.file) === 'AssemblyTemplate.json')) warnings.push('No Assembly Templates found; AT usage and field mapping coverage is unavailable.');
  if (!coverage.contents.blobs) warnings.push('No content blobs found; content field usage coverage is unavailable.');
  for (const rec of files.filter(f => f.type === 'Content' && f.data && f.version && !f.file.endsWith('_master.json'))) {
    if (!files.some(f => f.type === 'Content' && f.name === rec.name && f.version === rec.version && f.blob !== undefined)) warnings.push(`Missing content blob for ${rec.name}/${rec.version}.`);
  }
  const impacted = new Set(rows.filter(r => r.kind !== 'declaration' && r.kind !== 'mapping').map(r => r.owner));
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of edges) if (impacted.has(edge.target) && !impacted.has(edge.source)) { impacted.add(edge.source); changed = true; }
  }
  assertCacheUnlocked(cache);
  const afterSnapshot = fs.existsSync(path.join(cache, 'field-usage-cache.json')) ? fs.readFileSync(path.join(cache, 'field-usage-cache.json'), 'utf8') : null;
  if (snapshot !== afterSnapshot) throw new Error('Cache changed during scanning. Run field-usage again.');
  let refreshedAt = null, source = null;
  try { const manifest = JSON.parse(fs.readFileSync(path.join(cache, 'field-usage-cache.json'), 'utf8')); refreshedAt = manifest.refreshedAt; source = manifest.source; }
  catch { warnings.push('Cache freshness and environment are unverified. Refresh the field cache for a recorded snapshot.'); }
  return { ok: true, schemaVersion: 'occs-field-usage/v1', field, cache,
    versionSelection: latestVersion ? 'latest' : 'all',
    selectedVersions: [...selectedVersions].map(([resource, version]) => ({
      resource: names.has(resource) ? `${resource.slice(0, resource.indexOf(':'))}:${names.get(resource)}` : resource, version,
    })),
    scope: `${latestVersion ? 'Latest cached version per resource (highest version identifier)' : 'All cached versions'}; potential static usage, not effective-date or runtime reachability.`, refreshedAt, source,
    coverage, warnings: [...new Set(warnings)], matches: rows, affectedResources: [...impacted].sort(),
    relationships: edges.filter(e => impacted.has(e.target) && impacted.has(e.source)),
    limitations: ['Expressions are matched conservatively by field name or AT mapping path; review the evidence.', 'Dynamic references and unsupported content syntax may require manual review.', latestVersion ? 'The newest cached version is selected independently per resource, regardless of status or effective date; parent dependencies describe potential impact.' : 'Relationships across cached versions describe potential impact, not a version-resolved rendering.'] };
}

export function fieldUsageMarkdown(report) {
  const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/[\r\n]/g, ' ');
  return [`# Field usage: ${cell(report.field)}`, '', report.scope, '',
    `Cache refreshed: ${report.refreshedAt || 'unverified'}. Environment: ${report.source || 'unverified'}.`, '',
    ...report.warnings.map(w => `Warning: ${w}`), '',
    '## Cache coverage', '', '| Category | JSON files | Content blobs |', '|---|---|---|',
    ...Object.entries(report.coverage).map(([name, counts]) => `| ${name} | ${counts.files} | ${counts.blobs} |`), '',
    `${report.matches.length} matches; ${report.affectedResources.length} potentially affected resources.`, '',
    '| Resource | Version | Usage | Location | Evidence |', '|---|---|---|---|---|',
    ...report.matches.map(r => `| ${cell(r.owner)} | ${cell(r.version)} | ${cell(r.kind)} | ${cell(r.file)} ${cell(r.location)} | ${cell(r.evidence)} |`), '',
    '## Potentially affected resources', '', ...report.affectedResources.map(r => `- ${r}`), '',
    `## Impact relationships (${report.versionSelection === 'latest' ? 'latest cached versions' : 'all cached versions'})`, '', '| Parent | Referenced resource | Evidence |', '|---|---|---|',
    ...report.relationships.map(r => `| ${cell(r.source)} | ${cell(r.target)} | ${cell(r.file)} ${cell(r.location)} |`), '',
    '## Limits', '', ...report.limitations.map(l => `- ${l}`), ''].join('\n');
}

export async function fieldUsageCommand(field, cmd) {
  try {
    if (cmd.refresh) {
      const { refreshFieldCache } = await import('./fieldUsageCache.js');
      await refreshFieldCache(cmd.cache, cmd);
    }
    const report = findFieldUsage(cmd.cache, field, { latestVersion: !!cmd.latestVersion });
    const markdown = fieldUsageMarkdown(report);
    if (cmd.output) fs.writeFileSync(cmd.output, cmd.json ? JSON.stringify(report, null, 2) + '\n' : markdown);
    console.log(cmd.json ? JSON.stringify({ ...report, markdown }) : markdown);
  } catch (error) {
    if (cmd.json) console.log(JSON.stringify({ ok: false, error: error.message }));
    else console.error(error.message);
    process.exitCode = 1;
  }
}
