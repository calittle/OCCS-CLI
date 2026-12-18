import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import test from 'node:test';

test('Configuration commands list and inspect open and closed configurations in the selected session', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'occs-preflight-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let fail = false;
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    response.setHeader('Content-Type', 'application/json');
    if (fail) { response.statusCode = 400; response.end('{}'); return; }
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/api/ConfigurationId/v1/ConfigurationRec') {
      const filter = JSON.parse(decodeURIComponent(url.searchParams.get('whr')));
      assert.deepEqual(filter.t.slice(0, 2), ['ConfigurationStatus.ConfigurationStatusCode', 'eq']);
      const status = filter.t[2];
      assert.ok(['Open', 'Closed'].includes(status));
      const id = status === 'Closed' ? '440' : '441';
      response.end(JSON.stringify({ Items: [{
        ConfigurationId: id,
        ConfigurationInfo: { ShortName: status === 'Closed' ? 'Archived' : 'Test' },
        ConfigurationStatus: { ConfigurationStatusCode: status },
      }], HasMore: false }));
    } else if (url.pathname.endsWith('/ConfigurationRec/id')) {
      const id = url.searchParams.get('value');
      assert.ok(['439', '440', '441'].includes(id));
      assert.equal(url.searchParams.get('registry'), 'true');
      response.end(JSON.stringify({
        ConfigurationRec: { ConfigurationId: id === '439' ? '440' : id },
        ConfigurationDomainRegistryRec: { Items: [
          { TopRecName: 'CommunicationStyleConfigRec', RecUuid: 'STYLE', Operation: 'UPDATE' },
        ] },
      }));
    } else {
      response.end(JSON.stringify({ CommunicationStyleConfigRec: { CommunicationStyleConfigInfo: { ShortName: 'Body' } } }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const store = JSON.stringify({ currentSessionKey: 'wrong', aliases: { np: 'source' }, sessions: {
    wrong: { customer: 'test', region: 'local', tenancy: 'wrong', token: 'local', baseUrl: 'http://127.0.0.1:1' },
    source: { customer: 'test', region: 'local', tenancy: 'source', token: 'local', baseUrl: `http://127.0.0.1:${server.address().port}` },
  } });
  fs.writeFileSync(path.join(home, '.occs-session.json'), store);
  const run = args => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['bin/occs.js', ...args, '--session', 'np', '--json'], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, HOME: home, USERPROFILE: home, OCCS_HTTP_DEBUG: '0' },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  const scan = (id, ...extra) => run(['preflight', '--config-id', id, '--list-attached', '--deep',
    '--show-blockers', '--verbose', '--output', path.join(home, 'reports'), ...extra]);
  let result = await scan('441');
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.deepEqual(report.session, { alias: 'np', sessionKey: 'source' });
  assert.equal(report.results[0].configurationId, '441');
  assert.equal(report.results[0].registryChanges[0].recUuid, 'STYLE');
  assert.equal(report.results[0].standaloneAssets[0].type, 'Style');
  assert.equal(fs.readFileSync(path.join(home, '.occs-session.json'), 'utf8'), store);
  assert.ok(requests.every(request => request.method === 'GET'));
  result = await run(['list-configs']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).configs.map(({ id }) => id), ['441']);
  result = await run(['list-configs', '--include-closed']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).configs.map(({ id, status }) => [id, status]), [
    ['441', 'Open'], ['440', 'Closed'],
  ]);

  result = await scan('440');
  assert.notEqual(result.code, 0);
  const beforeClosedScan = requests.length;
  result = await scan('440', '--include-closed');
  assert.equal(result.code, 0, result.stderr);
  const [closed] = JSON.parse(result.stdout).results;
  assert.equal(closed.configurationId, '440');
  assert.equal(closed.registryChanges[0].recUuid, 'STYLE');
  assert.ok(requests.slice(beforeClosedScan).every(({ url }) =>
    !new URL(url, 'http://localhost').pathname.endsWith('/ConfigurationRec')));
  result = await scan('439', '--include-closed');
  assert.notEqual(result.code, 0);
  assert.match(JSON.parse(result.stdout).error.message, /did not match ConfigID 439/);

  fail = true;
  result = await scan('441');
  assert.notEqual(result.code, 0);
  assert.equal(JSON.parse(result.stdout).ok, false);
});
