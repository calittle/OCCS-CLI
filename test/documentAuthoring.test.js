import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCreateDocumentPayload,
  buildDocumentVersionUpdatePayload,
  copyDocumentLayouts,
  copyDocumentStyles,
} from '../lib/documentAuthoring.js';

const company = [{
  CompanyCommunicationDocumentConfigRelRec: {
    CompanyCommunicationDocumentConfigRelInfo: { CompanyUuid: 'company-1', OrgCompanyRole: 'Marketing' },
  },
}];

test('buildCreateDocumentPayload matches the observed document-master create contract', () => {
  const payload = buildCreateDocumentPayload({
    shortName: 'new-doc', description: 'A test', version: '1.0', effectiveDate: '2026-09-26', companies: company,
  });
  assert.equal(payload.CommunicationDocumentConfigRec.CommunicationDocumentConfigInfo.ShortName, 'new-doc');
  assert.equal(payload.CommunicationDocumentVersionConfigRec.CommunicationDocumentVersionConfigInfo.CommunicationDocumentConfigUuid, 'DUMMY');
  assert.deepEqual(payload.CommunicationDocumentVersionLayouts, []);
  assert.equal(payload.CompanyCommunicationDocuments[0].CompanyCommunicationDocumentConfigRelRec.CompanyCommunicationDocumentConfigRelInfo.CommunicationDocumentConfigUuid, 'DUMMY');
  assert.equal('ConfigId' in payload.CompanyCommunicationDocuments[0].CompanyCommunicationDocumentConfigRelRec.CompanyCommunicationDocumentConfigRelInfo, false);
});

test('association copies retain only writable relation fields and retarget the version', () => {
  const layouts = copyDocumentLayouts([{
    CommunicationDocumentVersionConfigCommunicationLayoutConfigRelRec: {
      CommunicationDocumentVersionConfigCommunicationLayoutConfigRelInfo: { CommunicationLayoutConfigUuid: 'layout-1', LayoutRelIndex: 2, LayoutAlwaysTriggerInd: true, LayoutPlacement: 'Header' },
      Status: { Items: [{ StatusCode: 'Active' }] },
      CommunicationDocumentVersionConfigCommunicationLayoutConfigRelUuid: 'old-relation',
    },
  }], 'new-version', '90');
  const styles = copyDocumentStyles([{
    CommunicationDocumentVersionConfigCommunicationStyleConfigRelRec: {
      CommunicationDocumentVersionConfigCommunicationStyleConfigRelInfo: { CommunicationStyleConfigUuid: 'style-1', StyleRelIndex: 3, StyleClassName: 'body' },
      Status: { Items: [{ StatusCode: 'Active' }] },
    },
  }], 'new-version', '90');
  const layoutInfo = layouts[0].CommunicationDocumentVersionConfigCommunicationLayoutConfigRelRec.CommunicationDocumentVersionConfigCommunicationLayoutConfigRelInfo;
  const styleInfo = styles[0].CommunicationDocumentVersionConfigCommunicationStyleConfigRelRec.CommunicationDocumentVersionConfigCommunicationStyleConfigRelInfo;
  assert.deepEqual(layoutInfo, { CommunicationLayoutConfigUuid: 'layout-1', LayoutRelIndex: 2, LayoutAlwaysTriggerInd: true, LayoutPlacement: 'Header', CommunicationDocumentVersionConfigUuid: 'new-version', ConfigId: '90' });
  assert.deepEqual(styleInfo, { CommunicationStyleConfigUuid: 'style-1', StyleRelIndex: 3, StyleClassName: 'body', CommunicationDocumentVersionConfigUuid: 'new-version', ConfigId: '90' });
});

test('buildDocumentVersionUpdatePayload flattens status envelopes and strips display fields', () => {
  const created = {
    CommunicationDocumentConfigRec: {
      CommunicationDocumentConfigUuid: 'doc-1', CommunicationDocumentConfigInfo: { ShortName: 'new-doc' },
      Status: { Items: [{ StatusCode: 'In Progress' }, { StatusCode: 'Active' }] },
    },
    CommunicationDocumentVersionConfigRec: {
      CommunicationDocumentVersionConfigUuid: 'version-1', CommunicationDocumentVersionConfigInfo: { ShortName: '1.0', CommunicationDocumentConfigUuid: 'doc-1' },
      Status: { Items: [{ StatusCode: 'In Progress' }, { StatusCode: 'Active' }] },
    },
    CompanyCommunicationDocuments: [{
      CompanyCommunicationDocumentConfigRelRec: {
        CompanyCommunicationDocumentConfigRelUuid: 'company-rel-1',
        CompanyCommunicationDocumentConfigRelInfo: { CompanyUuid: 'company-1', OrgCompanyRole: 'Marketing', CommunicationDocumentConfigUuid: 'doc-1' },
      },
      ShortName: 'Display-only company name',
    }],
  };
  const payload = buildDocumentVersionUpdatePayload({ master: created, configId: '90', layouts: [], styles: [] });
  assert.deepEqual(payload.CommunicationDocumentConfigRec.Status, [{ StatusCode: 'In Progress', ConfigId: '90' }, { StatusCode: 'Active', ConfigId: '90' }]);
  assert.equal(payload.CompanyCommunicationDocuments[0].CompanyCommunicationDocumentConfigRelRec.CompanyCommunicationDocumentConfigRelUuid, 'company-rel-1');
  assert.equal('ShortName' in payload.CompanyCommunicationDocuments[0], false);
  assert.deepEqual(payload.CommunicationDocumentVersionLayouts, []);
  assert.deepEqual(payload.CommunicationDocumentVersionStyles, []);
});

test('document style CLI saves ordered additions, removals, and replacements under the selected open ConfigId', async (t) => {
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'occs-document-styles-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const docId = 'a'.repeat(32);
  const styleRel = 'CommunicationDocumentVersionConfigCommunicationStyleConfigRel';
  const layoutRel = 'CommunicationDocumentVersionConfigCommunicationLayoutConfigRel';
  const version = {
    CommunicationDocumentVersionConfigRec: {
      CommunicationDocumentVersionConfigInfo: { ShortName: '2.0', Desc: 'Existing version' },
      CommunicationDocumentVersionConfigUuid: 'version-2',
    },
  };
  const master = {
    ...version,
    CommunicationDocumentConfigRec: {
      CommunicationDocumentConfigInfo: { ShortName: 'Bill' },
      CommunicationDocumentConfigUuid: docId,
    },
    CommunicationDocumentVersionStyles: ['A', 'B', 'C'].map((id, index) => ({
      [styleRel + 'Rec']: {
        [styleRel + 'Uuid']: 'rel-' + id,
        [styleRel + 'Info']: { CommunicationStyleConfigUuid: id, StyleRelIndex: index, StyleClassName: id.toLowerCase() },
      },
    })),
    CommunicationDocumentVersionLayouts: [{
      [layoutRel + 'Rec']: {
        [layoutRel + 'Uuid']: 'layout-rel',
        [layoutRel + 'Info']: { CommunicationLayoutConfigUuid: 'layout', LayoutRelIndex: 1, LayoutAlwaysTriggerInd: true },
      },
    }],
    CommunicationDocumentVersionRoles: [{ role: 'existing' }],
    CompanyCommunicationDocuments: company,
  };
  const state = join(home, 'state.json');
  const file = join(home, 'styles.json');
  writeFileSync(state, JSON.stringify(master));

  function run(...args) {
    const script = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import axios from 'axios';
      import { saveSession } from './lib/session.js';
      const state = ${JSON.stringify(state)};
      for (const alias of ['np', 'prod']) {
        saveSession({
          customer: 'example', region: 'region', tenancy: alias,
          baseUrl: 'https://example.invalid/' + alias, token: 'synthetic',
        }, {sessionName: alias});
      }
      axios.defaults.adapter = async request => {
        const master = JSON.parse(fs.readFileSync(state));
        assert.ok(request.url.startsWith('https://example.invalid/np/'));
        let data;
        if (request.url.endsWith('/ConfigurationRec')) {
          assert.match(decodeURIComponent(request.params.whr), /"Open"/);
          data = {Items:[{ConfigurationId:'42', ConfigurationInfo:{ShortName:'Change'}}], HasMore:false};
        } else if (request.url.endsWith('/CommunicationStyleConfigRec')) {
          assert.notEqual(${JSON.stringify(args)}[3], 'set-styles');
          data = {Items:['D', 'E'].map(uuid => ({CommunicationStyleConfigRec:{
            CommunicationStyleConfigUuid: uuid, CommunicationStyleConfigInfo:{ShortName:uuid},
          }})), HasMore:false};
        } else if (['D', 'E'].some(id => request.url.endsWith('/CommunicationStyleConfigRec/' + id))) {
          data = {CommunicationStyleConfigRec:{CommunicationStyleConfigUuid:request.url.at(-1)}};
        } else if (request.url.endsWith('/CommunicationDocumentMasterConfig/${docId}')) {
          assert.equal(request.params.limit, 40);
          data = {...master, CommunicationDocumentMasterVersions:[${JSON.stringify(version)}]};
        } else {
          assert.ok(request.url.endsWith('/CommunicationDocumentVersionMasterConfig/version-2'));
          data = master;
          if (request.method === 'put') {
            assert.equal(request.headers.transactionconfigid, '42');
            data = JSON.parse(request.data);
            fs.writeFileSync(state, JSON.stringify(data));
          }
        }
        return {status:200, headers:{}, config:request, data};
      };
      process.argv = ['node', 'occs', ...${JSON.stringify(args)}, '--json'];
      await import('./bin/occs.js');
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 10000,
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    assert.ok(result.stdout, result.stderr);
    return { code: result.status, data: JSON.parse(result.stdout) };
  }

  const document = ['document', '--session', 'np'];
  const read = run(...document, 'styles', docId, '2.0', '--catalog');
  assert.equal(read.code, 0);
  assert.deepEqual(read.data.catalog.map(row => row.uuid), ['D', 'E']);
  const [a, , c] = read.data.styles;
  const input = { ...read.data, styles: [c, { ...a, styleUuid: 'D' }, { styleUuid: 'E', className: 'footer' }] };
  writeFileSync(file, JSON.stringify(input));
  const save = ['set-styles', docId, '2.0', '--file', file];
  assert.equal(run(...document, ...save, '--config-id', 'Closed').code, 1);
  assert.equal(run(...document, ...save, '--config-id', 'Change', '--dry-run').data.dryRun, true);
  assert.deepEqual(JSON.parse(readFileSync(state)), master);
  const result = run(...document, ...save, '--config-id', 'Change');
  assert.equal(result.code, 0, JSON.stringify(result.data));
  assert.deepEqual(result.data.styles.map(row => [row.styleUuid, row.className, row.index]), [
    ['C', 'c', 0], ['D', 'a', 1], ['E', 'footer', 2],
  ]);
  const saved = JSON.parse(readFileSync(state));
  assert.equal(saved.CommunicationDocumentVersionStyles[0][styleRel + 'Rec'][styleRel + 'Uuid'], 'rel-C');
  assert.equal(saved.CommunicationDocumentVersionStyles[1][styleRel + 'Rec'][styleRel + 'Uuid'], undefined);
  assert.equal(saved.CommunicationDocumentVersionLayouts[0][layoutRel + 'Rec'][layoutRel + 'Uuid'], 'layout-rel');
  assert.deepEqual(saved.CommunicationDocumentVersionRoles, master.CommunicationDocumentVersionRoles);
  assert.equal(saved.CompanyCommunicationDocuments.length, 1);
  assert.equal(saved.CommunicationDocumentVersionConfigRec.CommunicationDocumentVersionConfigInfo.Desc, 'Existing version');
  assert.equal(run(...document, ...save, '--config-id', 'Change').data.changed, false);
  writeFileSync(file, JSON.stringify({ ...input, styles: [] }));
  const stale = run(...document, ...save, '--config-id', 'Change');
  assert.equal(stale.code, 1);
  assert.match(stale.data.error.message, /changed after they were loaded/);
  writeFileSync(file, JSON.stringify({ ...result.data, styles: [] }));
  assert.deepEqual(run(...document, ...save, '--config-id', 'Change').data.styles, []);
});
