import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

for (const mode of ['saved', 'saved-with-invalid-env', 'env-fallback']) {
  test(`convertxml uses the selected session credentials (${mode})`, () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'occs-convert-session-'));
    try {
      const xmlPath = path.join(home, 'input.xml');
      const jsonPath = path.join(home, 'output.json');
      fs.writeFileSync(xmlPath, '<billPrint><billId>001</billId></billPrint>');
      const saved = mode !== 'env-fallback';
      fs.writeFileSync(path.join(home, '.occs.env'), mode === 'saved-with-invalid-env'
        ? 'OCCS_USERNAME=wrong-user\nOCCS_PASSWORD_ENC=invalid\nOCCS_PASSWORD_KEY=wrong-key\n'
        : 'OCCS_USERNAME=env-user\nOCCS_PASSWORD=env-password\n');
      const script = `
        import assert from 'node:assert/strict';
        import axios from 'axios';
        import { saveSession } from './lib/session.js';
        import { convertXmlCommand } from './lib/preview.js';
        const baseUrl = 'https://example.invalid/non-prod';
        saveSession({customer:'example',region:'region',tenancy:'non-prod',baseUrl,token:'initial',
          ...(${saved} ? {username:'saved-user',password:'saved-password'} : {})}, {sessionName:'np'});
        saveSession({customer:'example',region:'region',tenancy:'prod',baseUrl:'https://example.invalid/prod',
          token:'other',username:'other-user',password:'other-password'}, {sessionName:'prod'});
        let logins = 0;
        let conversions = 0;
        axios.defaults.adapter = async config => {
          const body = JSON.parse(config.data);
          let data;
          if (config.url === baseUrl + '/api/oauth2/v1/access') {
            assert.deepEqual(body, ${JSON.stringify(saved
              ? { User: 'saved-user', Password: 'saved-password' }
              : { User: 'env-user', Password: 'env-password' })});
            logins++;
            data = {AccessToken:'fresh-token'};
          } else {
            assert.equal(config.url, baseUrl + '/api/CommunicationFileTransfer/v1/XmlToJsonConverter');
            assert.equal(config.headers.Authorization, 'Bearer fresh-token');
            assert.match(body.XmlData, /001/);
            conversions++;
            data = {billPrint:{billId:'001'}};
          }
          return {status:200,headers:{},config,data};
        };
        await convertXmlCommand({input:${JSON.stringify(xmlPath)},output:${JSON.stringify(jsonPath)},session:'np',verbose:true});
        assert.equal(logins, 2);
        assert.equal(conversions, 1);
      `;
      const env = Object.fromEntries(Object.entries(process.env)
        .filter(([key]) => !/^(OCCS_|CCS_)/.test(key)));
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: new URL('..', import.meta.url), encoding: 'utf8',
        env: { ...env, HOME: home, USERPROFILE: home },
      });
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.deepEqual(JSON.parse(fs.readFileSync(jsonPath, 'utf8')), {billPrint:{billId:'001'}});
      assert.match(run.stdout, saved
        ? /Credential source \(password\): encrypted session/
        : /Credential source \(password\): environment file/);
    } finally {
      fs.rmSync(home, {recursive:true, force:true});
    }
  });
}
