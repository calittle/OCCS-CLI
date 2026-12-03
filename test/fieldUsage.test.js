import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import { findFieldUsage } from '../lib/fieldUsage.js';
import { refreshFieldCache } from '../lib/fieldUsageCache.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'field-usage-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cache = path.join(root, 'cache');
  const put = (file, data) => {
    const full = path.join(cache, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof data === 'string' ? data : JSON.stringify(data));
  };
  for (const category of ['packages', 'documents', 'layouts', 'contents']) fs.mkdirSync(path.join(cache, category), { recursive: true });
  return { cache, put };
}

test('scans declarations, mapped JSONPath conditions, iteration mappings and standalone content; traces cycles and parents', t => {
  const {cache, put} = fixture(t);
  put('packages/P/versions/V1/AssemblyTemplate.json', {
    Fields: [{Name: 'Account', Path: '$.bill.account'}],
    Documents: [{'$$Id': 'Doc', Condition: '$[?(@.bill.account == 1)]', Layouts: [{'$$Id': 'L', Contents: [{'$$Id': 'Outer', Iteration: {Fields: [{Name:'Account', Path:'$.value'}]}}]}]}]
  });
  put('layouts/L/L.json', { CommunicationLayoutContents: [{ShortName:'Outer'}] });
  put('contents/Outer/versions/v1/a.blob', '<comms-cond>$Cond{"Condition":"flag == 1", "Content":"Inner"}</comms-cond>');
  put('contents/Inner/versions/v1/a.blob', '<comms-data>$Data{"Id":"Account"}</comms-data><comms-cond>$Cond{"Content":"Outer"}</comms-cond>');
  put('contents/Unattached/versions/v1/a.blob', '<comms-data>$Data{&quot;Id&quot;:&quot;Account&quot;}</comms-data>');
  const result = findFieldUsage(cache, 'Account');
  assert(result.matches.some(r => r.kind === 'declaration'));
  assert(result.matches.some(r => r.kind === 'condition' && r.owner === 'Document:Doc'));
  assert(result.matches.some(r => r.kind === 'iteration mapping'));
  assert(result.matches.some(r => r.resource === 'Unattached' && r.kind === 'output'));
  for (const resource of ['Content:Inner','Content:Outer','Layout:L','Document:Doc','Package:P']) assert(result.affectedResources.includes(resource), resource);
});

test('does not treat field declarations or longer IDs as actual references; reports every version', t => {
  const {cache, put} = fixture(t);
  put('packages/P/versions/v1/AssemblyTemplate.json', {Fields: [{Name:'Rate', Path:'$.rate'}]});
  put('contents/C/versions/v1/a.blob', '<comms-data>$Data{"Id":"RateExtra"}</comms-data><comms-cond>$Cond{"Condition":"RateExtra==1"}</comms-cond>');
  let result = findFieldUsage(cache, 'Rate');
  assert.equal(result.affectedResources.length, 0);
  put('contents/C/versions/v2/a.blob', '<comms-data>$Data{"Id":"Rate"}</comms-data>');
  put('contents/C/versions/v3/a.blob', '<comms-loop>$Loop{"Id":"Rate"}</comms-loop>');
  result = findFieldUsage(cache, 'Rate');
  assert.deepEqual(result.matches.filter(r => r.resourceType === 'Content').map(r => r.version).sort(), ['v2','v3']);
});

test('flags incomplete cache and malformed records; JSON command is machine-readable and offline', t => {
  const {cache, put} = fixture(t);
  put('contents/C/versions/v1/v1.json', '{bad');
  const report = findFieldUsage(cache, 'A+B');
  assert(report.warnings.some(w => w.includes('Unreadable JSON')));
  assert(report.warnings.some(w => w.includes('No Assembly')));
  assert(report.warnings.some(w => w.includes('No content blobs')));
  const cli = spawnSync(process.execPath, ['bin/occs.js','field-usage','A+B','--cache',cache,'--json'], {encoding:'utf8', cwd:path.resolve(import.meta.dirname, '..')});
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).field, 'A+B');
});

test('refresh publishes all four categories, retains unrelated resources and records source', async t => {
  const {cache, put} = fixture(t);
  put('contents/old/versions/v1/a.blob', 'old');
  put('styles/keep.txt', 'keep');
  const commands = Object.fromEntries(['packages','documents','layouts','contents'].map(name => [name, async cmd => {
    assert.equal(cmd.session, 'chosen');
    fs.mkdirSync(cmd.output); fs.writeFileSync(path.join(cmd.output, 'new.txt'), name);
    return {ok:true, skipped:0};
  }]));
  await refreshFieldCache(cache, {session:'chosen'}, {commands, source:'customer.region/tenancy'});
  assert.equal(fs.readFileSync(path.join(cache,'styles/keep.txt'),'utf8'), 'keep');
  assert(!fs.existsSync(path.join(cache,'contents/old')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(cache,'field-usage-cache.json'))).source,'customer.region/tenancy');
  assert(!fs.existsSync(`${cache}.field-refresh.lock`));
});

test('failed or skipped download preserves existing cache; active lock prevents scanning', async t => {
  const {cache, put} = fixture(t);
  put('contents/old/versions/v1/a.blob', 'old');
  for (const result of [{ok:false},{ok:true,skipped:1}]) {
    await assert.rejects(refreshFieldCache(cache, {}, {source:'test', commands: {contents: async () => result}}), /Incomplete/);
    assert.equal(fs.readFileSync(path.join(cache,'contents/old/versions/v1/a.blob'),'utf8'),'old');
    assert(!fs.existsSync(`${cache}.field-refresh.lock`));
  }
  fs.writeFileSync(`${cache}.field-refresh.lock`, JSON.stringify({pid:process.pid}));
  t.after(() => fs.rmSync(`${cache}.field-refresh.lock`, {force:true}));
  assert.throws(() => findFieldUsage(cache,'X'), /in progress/);
  await assert.rejects(refreshFieldCache(cache), /in progress/);
});


test('publication failure rolls back folders already replaced', async t => {
  const {cache, put} = fixture(t);
  put('packages/old.txt', 'old package');
  put('contents/old.txt', 'old content');
  const commands = Object.fromEntries(['packages','contents'].map(name => [name, async cmd => {
    fs.mkdirSync(cmd.output); fs.writeFileSync(path.join(cmd.output, 'new.txt'), name); return {ok:true};
  }]));
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (source.endsWith('/contents') && source.includes('.field-cache-') && !source.includes('/previous/')) throw new Error('Simulated publication failure');
    return rename(source, target);
  });
  await assert.rejects(refreshFieldCache(cache, {}, {source:'test', commands}), /publication failure/);
  assert.equal(fs.readFileSync(path.join(cache,'packages/old.txt'),'utf8'),'old package');
  assert.equal(fs.readFileSync(path.join(cache,'contents/old.txt'),'utf8'),'old content');
  assert(!fs.existsSync(path.join(cache,'packages/new.txt')));
  assert(!fs.existsSync(`${cache}.field-refresh.lock`));
});


test('conditional content names and text literals are not data output IDs', t => {
  const {cache, put} = fixture(t);
  put('contents/C/versions/v1/a.blob', '<comms-data>$Data{"Id":"Other","Format":"Account"}</comms-data><comms-cond>$Cond{"Condition":"Other==1","Content":"Account"}</comms-cond>');
  assert.equal(findFieldUsage(cache,'Account').matches.length, 0);
});


test('real Comms loops distinguish iterator and body usage; encoded chips are scanned once', t => {
  const {cache, put} = fixture(t);
  put('contents/C/versions/v1/a.blob', '<comms-loop><comms-data>$Data{"Id":"Lines"}</comms-data><b>Body</b><comms-data>$Data{"Id":"Account"}</comms-data></comms-loop>');
  assert.deepEqual(findFieldUsage(cache,'Lines').matches.map(r => r.kind), ['iteration']);
  assert.deepEqual(findFieldUsage(cache,'Account').matches.map(r => r.kind), ['output']);
  put('contents/D/versions/v1/a.blob', '&lt;comms-data&gt;$Data{&quot;Id&quot;:&quot;Literal&quot;}&lt;/comms-data&gt;');
  assert.equal(findFieldUsage(cache,'Literal').matches.length, 1);
  put('contents/E/versions/v1/a.blob', '&amp;lt;comms-data&amp;gt;$Data{&amp;quot;Id&amp;quot;:&amp;quot;DoubleEncoded&amp;quot;}&amp;lt;/comms-data&amp;gt;');
  assert.equal(findFieldUsage(cache,'DoubleEncoded').matches.length, 0);
});


test('CLI refresh selects explicit session for all categories, emits clean JSON and preserves old cache on API failure', async t => {
  const {cache, put} = fixture(t);
  const home = path.dirname(cache);
  let fail = false;
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url);
    assert.equal(request.method, 'GET');
    response.setHeader('Content-Type', 'application/json');
    response.statusCode = fail ? 400 : 200;
    response.end(JSON.stringify({Items: [], HasMore:false}));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const sessionFile = path.join(home,'.occs-session.json');
  const store = JSON.stringify({currentSessionKey:'wrong', aliases:{chosen:'right'}, sessions:{
    wrong:{baseUrl:'http://127.0.0.1:1',token:'test'},
    right:{baseUrl:`http://127.0.0.1:${server.address().port}`,token:'test'},
  }});
  fs.writeFileSync(sessionFile, store);
  const run = () => promisify(execFile)(process.execPath, ['bin/occs.js','field-usage','Account','--cache',cache,'--refresh','--session','chosen','--json'], {
    cwd:path.resolve(import.meta.dirname,'..'), env:{...process.env, HOME:home, USERPROFILE:home, OCCS_HTTP_DEBUG:'0'},
  });
  const result = await run();
  const report = JSON.parse(result.stdout);
  assert.equal(report.source,'right');
  assert(report.refreshedAt);
  for (const type of ['Package','Document','Layout','Content']) assert(requests.some(url => url.includes(`Communication${type}ConfigRec`)), type);
  assert.equal(fs.readFileSync(sessionFile,'utf8'),store);
  put('contents/preserved.txt','old snapshot');
  fail = true;
  await assert.rejects(run(), error => {
    assert.equal(JSON.parse(error.stdout).ok,false);
    return true;
  });
  assert.equal(fs.readFileSync(path.join(cache,'contents/preserved.txt'),'utf8'),'old snapshot');
  assert(!fs.existsSync(`${cache}.field-refresh.lock`));
});


test('encoded bill type conditions recover fields and nested rich-text data without false parse warnings', t => {
  const {cache, put} = fixture(t);
  const blob = fs.readFileSync(new URL('./fixtures/field-usage-bill-type-language.blob', import.meta.url), 'utf8');
  const file = 'contents/bill type language/versions/1.0/9A5042E94B0045D09C61405346CFA6C0.blob';
  put(file, blob);
  const report = findFieldUsage(cache, 'DC472');
  assert.equal(report.matches.filter(r => r.kind === 'condition').length, 6);
  assert.equal(report.matches.filter(r => r.kind === 'output').length, 1);
  assert(report.matches.every(r => r.location.includes('encoded tag')));
  assert(report.affectedResources.includes('Content:bill type language'));
  assert(!report.warnings.some(w => w.includes('Unparsed conditional')));
  const dc10 = findFieldUsage(cache, 'DC10');
  assert.equal(dc10.matches.length, 0);
  assert(!dc10.warnings.some(w => w.includes('Unparsed conditional')));
});

test('nested data in Condition preserves Content edges, exact names and entity layers', t => {
  const {cache, put} = fixture(t);
  const raw = '<comms-cond>$Cond{"Condition":"<comms-data>$Data{"Id":"DC10","Type":"String"}</comms-data> == 1","Content":"Inner &amp;literal;"}</comms-cond>';
  const encoded = raw.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&#34;');
  put('contents/Outer/versions/v1/a.blob', encoded);
  put('contents/Inner &amp;literal;/versions/v1/a.blob', '<comms-data>$Data{"Id":"Target"}</comms-data>');
  const report = findFieldUsage(cache, 'Target');
  assert(report.affectedResources.includes('Content:Outer'));
  assert(!report.warnings.some(w => w.includes('Unparsed conditional')));
  assert(findFieldUsage(cache,'DC10').matches.some(r => r.resource === 'Outer' && r.kind === 'condition'));
  assert.equal(findFieldUsage(cache,'DC1').matches.length,0);
});

test('invalid and truncated conditional payloads still warn, without hiding valid neighboring references', t => {
  const {cache, put} = fixture(t);
  put('contents/C/versions/v1/a.blob', '<comms-cond>$Cond{"Condition":bad,"Content":"Bad"}</comms-cond><comms-cond>$Cond{"Condition":"DC10==1","Content":"Good"}</comms-cond><comms-cond>$Cond{"Condition":"unterminated</comms-cond>');
  const report = findFieldUsage(cache,'DC10');
  assert(report.warnings.some(w => w.includes('Unparsed conditional')));
  assert(report.matches.some(r => r.kind === 'condition'));
});


test('rich-text transform attributes, smart delimiters and nonbreaking syntax whitespace retain dependencies', t => {
  const {cache, put} = fixture(t);
  const raw = '<comms-cond>$Cond{"Condition": \u00a0"DC10 > 0", "Content":"Inner\u00a0name &amp;literal;", "Text":"<comms-transform type="substring" start="1" length="6"></comms-transform>"}</comms-cond><comms-cond>$Cond{”Condition”:”DC10==1”,”Text”:”Allowed”}</comms-cond>';
  const encoded = raw.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&#34;');
  put('contents/Outer/versions/v1/a.blob', encoded);
  put('contents/Inner\u00a0name &amp;literal;/versions/v1/a.blob', '<comms-data>$Data{"Id":"Target"}</comms-data>');
  const report = findFieldUsage(cache,'Target');
  assert(report.affectedResources.includes('Content:Outer'));
  assert(!report.warnings.some(w => w.includes('Unparsed conditional')));
  assert.equal(findFieldUsage(cache,'DC10').matches.filter(r => r.kind === 'condition').length,2);
});


test('JSON-escaped nested data is recognized alongside legacy unescaped rich text', t => {
  const {cache, put} = fixture(t);
  const nested = '<comms-data>$Data' + JSON.stringify({Id:'Quoted "field"'}) + '</comms-data>';
  const blob = '<comms-cond>$Cond' + JSON.stringify({Condition:'DC10 == 1',Text:nested}) + '</comms-cond>';
  put('contents/C/versions/v1/a.blob', blob);
  const report = findFieldUsage(cache,'Quoted "field"');
  assert(report.matches.some(r => r.kind === 'output'));
  assert(!report.warnings.some(w => w.includes('Unparsed conditional')));
});


test('latest versions exclude historical fields, paths, warnings and master dependencies with numeric ordering', t => {
  const {cache, put} = fixture(t);
  const master = (type, versions) => ({[`Communication${type}MasterVersions`]: versions.map(([name, content]) => ({
    [`Communication${type}VersionConfigRec`]: {[`Communication${type}VersionConfigInfo`]: {ShortName:name}, Contents:[{ShortName:content}]}
  }))});
  put('packages/P/versions/1.9/AssemblyTemplate.json', {Fields:[{Name:'Account',Path:'$.obsolete'}],Documents:[{'$$Id':'OldDoc'}]});
  put('packages/P/versions/1.10/AssemblyTemplate.json', {Fields:[],Documents:[{'$$Id':'NewDoc'}]});
  put('packages/P/P_master.json', master('Package',[['1.9','C'],['1.10','Unrelated']]));
  put('documents/Doc/versions/1.9.json', {Condition:'Account==1'});
  put('documents/Doc/versions/1.10.json', {Condition:'Other==1'});
  put('contents/C/versions/1.9/a.blob', '<comms-data>$Data{"Id":"Account"}</comms-data>');
  put('contents/C/versions/1.10/a.blob', '<comms-data>$Data{"Id":"Other"}</comms-data>');
  put('contents/Bad/versions/1.9/a.blob', '<comms-cond>$Cond{"Condition":bad}</comms-cond>');
  put('contents/Bad/versions/1.10/a.blob', '<p>Current</p>');
  put('contents/Live/versions/v2/a.blob', '<comms-data>$Data{"Id":"Account"}</comms-data>');
  put('contents/Live/versions/v10/a.blob', '<comms-data>$Data{"Id":"Account"}</comms-data>');
  put('layouts/L/L.json', {Condition:'@.obsolete==1'});
  const all = findFieldUsage(cache,'Account');
  assert(all.matches.some(r => r.version === '1.9'));
  assert(all.warnings.some(w => w.includes('Unparsed conditional')));
  const latest = findFieldUsage(cache,'Account',{latestVersion:true});
  assert.deepEqual(latest.matches.map(r => [r.resource,r.version]), [['Live','v10']]);
  assert.equal(latest.versionSelection,'latest');
  assert(latest.scope.includes('Latest cached'));
  assert(!latest.warnings.some(w => w.includes('Unparsed conditional')));
  assert(!latest.affectedResources.includes('Package:P'));
  assert(latest.selectedVersions.some(r => r.resource === 'Package:P' && r.version === '1.10'));
  assert.equal(latest.coverage.contents.blobs,3);
  // With current field usage, historical master relationships still cannot add P.
  put('contents/C/versions/1.10/a.blob', '<comms-data>$Data{"Id":"Account"}</comms-data>');
  assert(!findFieldUsage(cache,'Account',{latestVersion:true}).affectedResources.includes('Package:P'));
});

test('latest CLI report records version scope in JSON and Markdown', t => {
  const {cache, put} = fixture(t);
  put('contents/C/versions/1.9/a.blob','<comms-data>$Data{"Id":"Account"}</comms-data>');
  put('contents/C/versions/1.10/a.blob','<p>Removed</p>');
  const cli = spawnSync(process.execPath,['bin/occs.js','field-usage','Account','--cache',cache,'--latest-version','--json'],{encoding:'utf8',cwd:path.resolve(import.meta.dirname,'..')});
  assert.equal(cli.status,0,cli.stderr);
  const report = JSON.parse(cli.stdout);
  assert.equal(report.matches.length,0);
  assert.equal(report.versionSelection,'latest');
  assert(report.markdown.includes('Latest cached version per resource'));
  assert(report.markdown.includes('Impact relationships (latest cached versions)'));
});


test('selected version identities use resource short names rather than sanitized cache folders', t => {
  const {cache, put} = fixture(t);
  put('contents/C_safe/C_safe_master.json', {CommunicationContentConfigRec:{CommunicationContentConfigInfo:{ShortName:'C safe'}}});
  put('contents/C_safe/versions/1/a.blob','<comms-data>$Data{"Id":"Account"}</comms-data>');
  put('contents/C_safe/versions/2/a.blob','<comms-data>$Data{"Id":"Account"}</comms-data>');
  const report=findFieldUsage(cache,'Account',{latestVersion:true});
  assert.deepEqual(report.selectedVersions,[{resource:'Content:C safe',version:'2'}]);
  assert.equal(report.matches[0].resource,'C safe');
});
