import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

for (const mode of ['success', 'read-failure', 'missing-collection', 'duplicate-relations']) {
test(`package save resolves missing relationship IDs: ${mode}`, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'occs-package-order-'));
  try {
    const original = {
      CommunicationPackageVersionDocuments: [
        ['doc-a', 'relation-a', 2, true],
        ['doc-b', 'relation-b', 1, false],
      ].map(([document, relation, position, always]) => ({
        CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec: {
          CommunicationPackageVersionConfigCommunicationDocumentConfigRelUuid: relation,
          CommunicationPackageVersionConfigCommunicationDocumentConfigRelInfo: {
            CommunicationDocumentConfigUuid: document,
            CommunicationPackageVersionConfigUuid: 'target-version',
            DocumentRelIndex: position,
            DocumentAlwaysTriggerInd: always,
            ConfigId: '384',
          },
        },
      })),
    };
    original.CommunicationPackageVersionDocuments.push({
      CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec: {
        CommunicationPackageVersionConfigCommunicationDocumentConfigRelInfo: {
          CommunicationDocumentConfigUuid: 'new-document',
          CommunicationPackageVersionConfigUuid: 'target-version',
          DocumentRelIndex: 3,
          DocumentAlwaysTriggerInd: false,
        },
      },
    });
    const live = structuredClone(original);
    live.CommunicationPackageVersionDocuments.pop(); // The third association is genuinely new.
    live.CommunicationPackageVersionDocuments[0].CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec
      .CommunicationPackageVersionConfigCommunicationDocumentConfigRelInfo.ConfigId = '455';
    live.CommunicationPackageVersionDocuments[0].CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec
      .CommunicationPackageVersionConfigCommunicationDocumentConfigRelInfo.DocumentRelIndex = 1;
    live.CommunicationPackageVersionDocuments[0].CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec
      .CommunicationPackageVersionConfigCommunicationDocumentConfigRelInfo.DocumentAlwaysTriggerInd = false;
    delete original.CommunicationPackageVersionDocuments[0].CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec
      .CommunicationPackageVersionConfigCommunicationDocumentConfigRelUuid;
    delete original.CommunicationPackageVersionDocuments[0].CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec
      .CommunicationPackageVersionConfigCommunicationDocumentConfigRelInfo.ConfigId;
    for (const [name, value] of Object.entries({
      'occs-package.json': {
        schemaVersion: 'occs-package-bundle/v1', package: {shortName: 'Target'},
        version: {shortName: '3.0', uuid: 'target-version'},
        api: {versionMaster: '/api/CommunicationPackage/v1/CommunicationPackageVersionMasterConfig/target-version'},
      },
      'assembly-template.json': {Documents: [{$$Id: 'DocB'}, {$$Id: 'DocA'}]},
      'version-master.json': original,
    })) fs.writeFileSync(path.join(home, name), JSON.stringify(value));
    const script = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import axios from 'axios';
      import { saveSession } from './lib/session.js';
      import { packageSaveCommand } from './lib/packageMaintenance.js';
      saveSession({customer:'example',region:'region',tenancy:'non-prod',baseUrl:'https://example.invalid/non-prod',token:'synthetic'}, {sessionName:'np'});
      let puts = 0;
      let masterReads = 0;
      const original = ${JSON.stringify(original)};
      const live = ${JSON.stringify(live)};
      const mode = ${JSON.stringify(mode)};
      axios.defaults.adapter = async config => {
        if (config.method === 'get') {
          if (config.url.includes('/CommunicationPackageVersionMasterConfig/')) {
            masterReads++;
            if (mode === 'read-failure') throw new Error('Target read failed');
            let data = live;
            if (mode === 'missing-collection') data = {};
            if (mode === 'duplicate-relations') data = {...live, CommunicationPackageVersionDocuments: [...live.CommunicationPackageVersionDocuments, live.CommunicationPackageVersionDocuments[0]]};
            return {status:200, headers:{}, config, data};
          }
          assert.ok(config.url.includes('/api/ConfigurationId/'));
          return {status:200, headers:{}, config, data:{Items:[{ConfigurationId:'459', ConfigurationInfo:{ShortName:'Current'}}], HasMore:false}};
        }
        fs.appendFileSync(${JSON.stringify(path.join(home, 'writes.log'))}, 'put\\n');
        assert.equal(config.method, 'put');
        assert.equal(config.headers.transactionconfigid, '459');
        if (puts++ === 0) {
          const payload = JSON.parse(config.data);
          const rows = payload.CommunicationPackageVersionDocuments;
          assert.equal(rows.length, 3);
          for (const [index, row] of rows.entries()) {
            const actual = row.CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec;
            const expected = structuredClone(original.CommunicationPackageVersionDocuments[index].CommunicationPackageVersionConfigCommunicationDocumentConfigRelRec);
            if (index === 0) {
              expected.CommunicationPackageVersionConfigCommunicationDocumentConfigRelUuid = 'relation-a';
              expected.CommunicationPackageVersionConfigCommunicationDocumentConfigRelInfo.ConfigId = '455';
            }
            assert.deepEqual(actual, expected);
          }
        } else {
          assert.ok(config.url.endsWith('/DocumentJSONPathAssemblyTemplate'));
        }
        return {status:200, headers:{}, config, data:{}};
      };
      const opts = {session:'np', configId:'459', json:true};
      await packageSaveCommand(${JSON.stringify(home)}, {...opts, dryRun:true});
      assert.equal(puts, 0, 'dry run never writes');
      await packageSaveCommand(${JSON.stringify(home)}, opts);
      assert.equal(puts, 2, 'master and assembly template uploaded');
      assert.equal(masterReads, 2, 'verify existing associations during dry run and again before publish');
      assert.deepEqual(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(home, 'version-master.json'))}, 'utf8')), original, 'local snapshot stays unchanged');
      await packageSaveCommand(${JSON.stringify(home)}, {...opts, dryRun:true});
      assert.equal(puts, 2, 'no additional writes for unchanged bundle');
    `;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: new URL('..', import.meta.url), encoding:'utf8',
      env: {...process.env, HOME:home, USERPROFILE:home},
    });
    if (mode !== 'success') {
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.equal(fs.existsSync(path.join(home, 'writes.log')), false, 'failed verification never writes');
      const failure = JSON.parse(run.stdout.trim());
      assert.equal(failure.ok, false);
      const expected = {'read-failure': /Target read failed/, 'missing-collection': /Could not verify existing document associations/, 'duplicate-relations': /duplicate document associations/};
      assert.match(failure.error.message, expected[mode]);
      return;
    }
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const receipts = run.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(receipts.length, 3);
    assert.deepEqual(receipts[2].changes, {assemblyTemplate:false, versionMaster:false});
  } finally {
    fs.rmSync(home, {recursive:true, force:true});
  }
});
}
