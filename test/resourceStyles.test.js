import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const layoutUuid = 'a'.repeat(32);
const contentUuid = 'b'.repeat(32);
const versionUuid = 'c'.repeat(32);
const documentUuid = 'd'.repeat(32);
const documentStyle = 'CommunicationDocumentVersionConfigCommunicationStyleConfigRel';
const layoutStyle = 'CommunicationLayoutConfigCommunicationStyleConfigRel';
const contentStyle = 'CommunicationStyleConfigCommunicationContentVersionConfigRel';
const layoutContent = 'CommunicationLayoutConfigCommunicationContentConfigRel';
const layoutStructure = 'UserDefinedDataStructureConfigEntityRel';

function record(type, uuid, info) {
  return { [type + 'Rec']: { [type + 'Uuid']: uuid, [type + 'Info']: info } };
}

for (const kind of ['layout', 'content']) {
  test(`${kind} style commands edit ordered styles and preserve resource data`, (t) => {
    const home = mkdtempSync(join(tmpdir(), 'occs-resource-styles-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const state = join(home, 'state.json');
    const edits = join(home, 'styles.json');
    const layout = kind === 'layout';
    const parentKey = layout ? 'CommunicationLayoutConfigUuid' : 'CommunicationContentVersionConfigUuid';
    const collection = layout ? 'CommunicationLayoutStyles' : 'CommunicationContentVersionStyles';
    const relation = layout ? layoutStyle : contentStyle;
    const targetId = layout ? layoutUuid : versionUuid;
    const content = record('CommunicationContentConfig', contentUuid, { ShortName: 'Content' });
    const version = record('CommunicationContentVersionConfig', versionUuid, {
      ShortName: '2.0', CommunicationContentConfigUuid: contentUuid,
      CommunicationContentVersionConfigData: [{ StyleClassName: ['Existing Alias'], ContentData: { FileId: 'keep-file' } }],
    });
    const parent = layout
      ? { ...record('CommunicationLayoutConfig', layoutUuid, { ShortName: 'Layout' }),
          CommunicationLayoutContents: [record(layoutContent, 'keep-content', { CommunicationContentConfigUuid: contentUuid })],
          CommunicationLayoutStructures: [record(layoutStructure, 'keep-structure', { EntityUuid: 'entity' })],
          CommunicationLayoutLayouts: [] }
      : { ...content, ...version };
    const original = { ...parent, [collection]: ['A', 'B'].map((styleUuid, index) =>
      record(relation, 'rel-' + styleUuid, {
        CommunicationStyleConfigUuid: styleUuid, [parentKey]: targetId, StyleRelIndex: index + 1, StyleClassName: '',
      })) };
    writeFileSync(state, JSON.stringify(original));

    function run(...args) {
      const script = `
        import assert from 'node:assert/strict';
        import fs from 'node:fs';
        import axios from 'axios';
        import { saveSession } from './lib/session.js';
        const path = ${JSON.stringify(state)};
        saveSession({ customer:'example', region:'test', tenancy:'np',
          baseUrl:'https://example.invalid/np', token:'synthetic' }, { sessionName:'np' });
        axios.defaults.adapter = async request => {
          assert.ok(request.url.startsWith('https://example.invalid/np/'));
          let data;
          if (request.url.endsWith('/ConfigurationRec')) {
            data = {Items:[{ConfigurationId:'42', ConfigurationInfo:{ShortName:'Open Config'}}], HasMore:false};
          } else if (request.url.endsWith('/CommunicationStyleConfigRec')) {
            assert.notEqual(${JSON.stringify(args)}[0], 'save');
            data = {Items:[${JSON.stringify(record('CommunicationStyleConfig', 'C', { ShortName: 'New Style' }))}], HasMore:false};
          } else if (request.url.endsWith('/CommunicationStyleConfigRec/C')) {
            data = ${JSON.stringify(record('CommunicationStyleConfig', 'C', { ShortName: 'New Style' }))};
          } else if (request.url.endsWith('/CommunicationLayoutMasterConfig/${layoutUuid}') && ${!layout}) {
            data = ${JSON.stringify({
              ...record('CommunicationLayoutConfig', layoutUuid, { ShortName: 'Layout' }),
              CommunicationLayoutStyles: [record(layoutStyle, 'layout-style', {
                CommunicationStyleConfigUuid: 'C', StyleClassName: 'Layout Alias', StyleRelIndex: 1,
              })],
            })};
          } else if (request.url.endsWith('/CommunicationDocumentMasterConfig/${documentUuid}')) {
            data = ${JSON.stringify({
              ...record('CommunicationDocumentConfig', documentUuid, { ShortName: 'Document' }),
              CommunicationDocumentMasterVersions: [
                ['document-old', '2026-01-01', 'Active'], ['document-current', '2026-05-01', 'Active'],
                ['document-inactive', '2026-09-01', 'Inactive'], ['document-future', '2027-01-01', 'Active'],
              ].map(([uuid, effectiveAt, status]) => {
                const row = record('CommunicationDocumentVersionConfig', uuid, { ShortName: uuid });
                row.CommunicationDocumentVersionConfigRec.Status = { Items: [{ StatusCode: status, EffDtTm: effectiveAt }] };
                return row;
              }),
            })};
          } else if (request.url.endsWith('/CommunicationDocumentVersionMasterConfig/document-current')) {
            data = ${JSON.stringify({
              CommunicationDocumentVersionStyles: [record(documentStyle, 'document-style', {
                CommunicationStyleConfigUuid: 'C', StyleClassName: 'Document Alias', StyleRelIndex: 1,
              })],
            })};
          } else if (request.url.endsWith('/CommunicationContentMasterConfig/${contentUuid}')) {
            data = {...${JSON.stringify(content)}, CommunicationContentMasterVersions:[${JSON.stringify(version)}]};
          } else {
            assert.ok(request.url.endsWith('/${layout ? 'CommunicationLayoutMasterConfig' : 'CommunicationContentVersionMasterConfig'}/${targetId}'));
            if (request.method === 'put') {
              assert.equal(request.headers.transactionconfigid, '42');
              fs.writeFileSync(path, request.data);
            }
            data = JSON.parse(fs.readFileSync(path));
          }
          return {status:200, headers:{}, config:request, data};
        };
        process.argv = ['node', 'occs', 'resource-styles', '--session', 'np', ...${JSON.stringify(args)}, '--json'];
        await import('./bin/occs.js');
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 10000,
        env: { ...process.env, HOME: home, USERPROFILE: home },
      });
      assert.ok(result.stdout, result.stderr);
      return { code: result.status, data: JSON.parse(result.stdout) };
    }

    if (!layout) {
      const context = ['--layout', layoutUuid, '--document', documentUuid, '--effective-date', '2026-11-03'];
      const catalog = run('catalog', ...context);
      assert.equal(catalog.code, 0, JSON.stringify(catalog.data));
      assert.deepEqual(catalog.data.catalog, [{ shortName: 'New Style', uuid: 'C' }]);
      assert.deepEqual(catalog.data.layoutStyleClasses, ['Layout Alias']);
      assert.deepEqual(catalog.data.documentStyleClasses, ['Document Alias']);
      const versions = run('list', kind, contentUuid, '--catalog', ...context);
      assert.equal(versions.code, 0);
      assert.deepEqual(versions.data.versions, [{ shortName: '2.0', uuid: versionUuid }]);
      assert.deepEqual(versions.data.layoutStyleClasses, ['Layout Alias']);
      assert.deepEqual(versions.data.documentStyleClasses, ['Document Alias']);
    }
    const target = layout ? [kind, layoutUuid] : [kind, contentUuid, '2.0'];
    const listed = run('list', ...target);
    assert.equal(listed.code, 0, JSON.stringify(listed.data));
    const [a] = listed.data.styles;
    writeFileSync(edits, JSON.stringify({
      ...listed.data, styles: [{styleUuid:'C', className:'new'}, {...a, className:'kept'}],
    }));
    const save = ['save', ...target, '--config-id', '42', '--file', edits];
    assert.equal(run(...save, '--dry-run').data.dryRun, true);
    assert.deepEqual(JSON.parse(readFileSync(state)), original);
    const saved = run(...save);
    assert.equal(saved.code, 0, JSON.stringify(saved.data));
    assert.deepEqual(saved.data.styles.map(row => [row.styleUuid, row.className, row.index, row.relationshipUuid]),
      [['C', 'new', 1, ''], ['A', 'kept', 2, 'rel-A']]);
    const updated = JSON.parse(readFileSync(state));
    if (layout) {
      assert.equal(updated.CommunicationLayoutContents[0][layoutContent + 'Rec'][layoutContent + 'Uuid'], 'keep-content');
      assert.equal(updated.CommunicationLayoutStructures[0][layoutStructure + 'Rec'][layoutStructure + 'Uuid'], 'keep-structure');
    } else {
      assert.deepEqual(listed.data.contentStyleClasses, ['Existing Alias']);
      assert.deepEqual(saved.data.contentStyleClasses, ['Existing Alias']);
      writeFileSync(edits, JSON.stringify({ ...saved.data, contentStyleClasses: ['Layout Alias', 'Custom Alias'] }));
      const classesOnly = run(...save);
      assert.equal(classesOnly.code, 0, JSON.stringify(classesOnly.data));
      assert.deepEqual(classesOnly.data.styles, saved.data.styles);
      assert.deepEqual(classesOnly.data.contentStyleClasses, ['Layout Alias', 'Custom Alias']);
      const current = JSON.parse(readFileSync(state));
      const contentData = current.CommunicationContentVersionConfigRec.CommunicationContentVersionConfigInfo
        .CommunicationContentVersionConfigData[0];
      assert.equal(contentData.ContentData.FileId, 'keep-file');
      assert.deepEqual(contentData.StyleClassName, ['Layout Alias', 'Custom Alias']);
      writeFileSync(edits, JSON.stringify({ ...saved.data, contentStyleClasses: ['Stale Alias'] }));
      const staleClasses = run(...save);
      assert.equal(staleClasses.code, 1);
      assert.match(staleClasses.data.error.message, /changed after they were loaded/);
      assert.deepEqual(JSON.parse(readFileSync(state)), current);
      writeFileSync(edits, JSON.stringify({ ...classesOnly.data, contentStyleClasses: [] }));
      const cleared = run(...save);
      assert.equal(cleared.code, 0, JSON.stringify(cleared.data));
      assert.deepEqual(cleared.data.contentStyleClasses, []);
    }
    writeFileSync(edits, JSON.stringify({ ...listed.data, styles: [] }));
    assert.match(run(...save).data.error.message, /changed after they were loaded/);
  });
}
