import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';
import { convertXmlWithXsd } from '../lib/xsdConverter.js';

test('converts XML locally using XSD occurrence rules', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'occs-xsd-'));
  const schemaPath = path.join(directory, 'message.xsd');
  fs.writeFileSync(schemaPath, `<?xml version="1.0"?>
    <xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
      <xs:element name="billPrint" type="BillPrint"/>
      <xs:complexType name="BillPrint"><xs:sequence>
        <xs:element name="billId" type="xs:string"/>
        <xs:element name="sequence" type="xs:string"/>
        <xs:element name="enabled" type="xs:boolean"/>
        <xs:element name="optional" type="xs:string" minOccurs="0"/>
        <xs:element name="line" maxOccurs="unbounded"><xs:complexType><xs:sequence>
          <xs:element name="amount" type="xs:decimal"/>
        </xs:sequence></xs:complexType></xs:element>
      </xs:sequence></xs:complexType>
    </xs:schema>`);

  const converted = convertXmlWithXsd(
    '<billPrint><billId>002051606115</billId><sequence>1</sequence><enabled>true</enabled><optional></optional><line><amount>12.50</amount></line></billPrint>',
    schemaPath,
  );

  assert.deepEqual(converted, {
    root: {
      billPrint: {
        billId: '002051606115',
        sequence: 1,
        enabled: true,
        line: [{ amount: 12.5 }],
      },
    },
  });
  fs.rmSync(directory, { recursive: true, force: true });
});

test('convertxml uses --xsd without loading an Oracle session', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'occs-xsd-cli-'));
  const schemaPath = path.join(directory, 'message.xsd');
  const xmlPath = path.join(directory, 'message.xml');
  const jsonPath = path.join(directory, 'message.json');
  fs.writeFileSync(schemaPath, '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="billPrint"><xs:complexType><xs:sequence><xs:element name="billId"/></xs:sequence></xs:complexType></xs:element></xs:schema>');
  fs.writeFileSync(xmlPath, '<billPrint><billId>001</billId></billPrint>');

  execFileSync(process.execPath, ['bin/occs.js', 'convertxml', '-i', xmlPath, '-o', jsonPath, '--xsd', schemaPath], {
    cwd: path.resolve(import.meta.dirname, '..'),
    stdio: 'pipe',
  });

  assert.deepEqual(JSON.parse(fs.readFileSync(jsonPath, 'utf8')), { billPrint: { billId: '001' } });
  fs.rmSync(directory, { recursive: true, force: true });
});

test('convertxml automatically reroots statement XML to statementPrint', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'occs-statement-xsd-'));
  const schemaPath = path.join(directory, 'statement.xsd');
  const xmlPath = path.join(directory, 'statement.xml');
  const jsonPath = path.join(directory, 'statement.json');
  fs.writeFileSync(schemaPath, '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="CM-StatementPrintRecord"><xs:complexType><xs:sequence><xs:element name="statementPrint"><xs:complexType><xs:sequence><xs:element name="statementDetails"><xs:complexType><xs:sequence><xs:element name="accountId" type="xs:string"/></xs:sequence></xs:complexType></xs:element></xs:sequence></xs:complexType></xs:element></xs:sequence></xs:complexType></xs:element></xs:schema>');
  fs.writeFileSync(xmlPath, '<root><CM-StatementPrintRecord><statementPrint><statementDetails><accountId>123</accountId></statementDetails></statementPrint></CM-StatementPrintRecord></root>');

  execFileSync(process.execPath, ['bin/occs.js', 'convertxml', '-i', xmlPath, '-o', jsonPath, '--xsd', schemaPath], {
    cwd: path.resolve(import.meta.dirname, '..'),
    stdio: 'pipe',
  });

  assert.deepEqual(JSON.parse(fs.readFileSync(jsonPath, 'utf8')), {
    statementPrint: { statementDetails: { accountId: '123' } },
  });
  fs.rmSync(directory, { recursive: true, force: true });
});


for (const recordTag of ['CM-StatementPrintRecord', 'C1-BillPrintRecord', 'statementPrint', 'billPrint']) {
  test(`convertxml extracts one ${recordTag} record by bill ID`, (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'occs-extract-xsd-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const schemaPath = path.join(directory, 'record.xsd');
    const xmlPath = path.join(directory, 'batch.xml');
    const jsonPath = path.join(directory, 'selected.json');
    const rootName = recordTag.includes('Statement') || recordTag === 'statementPrint' ? 'statementPrint' : 'billPrint';
    const record = (id, accountId = `account-${id}`) => {
      const contents = `<billId>${id}</billId><accountId>${accountId}</accountId>`;
      return recordTag === rootName
        ? `<${recordTag}>${contents}</${recordTag}>`
        : `<${recordTag}><${rootName}>${contents}</${rootName}></${recordTag}>`;
    };
    const fields = '<xs:complexType><xs:sequence><xs:element name="billId" type="xs:string"/><xs:element name="accountId" type="xs:string"/></xs:sequence></xs:complexType>';
    const declaration = recordTag === rootName ? fields
      : `<xs:complexType><xs:sequence><xs:element name="${rootName}">${fields}</xs:element></xs:sequence></xs:complexType>`;
    fs.writeFileSync(schemaPath, `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="${recordTag}">${declaration}</xs:element></xs:schema>`);
    const run = (id) => spawnSync(process.execPath, [
      'bin/occs.js', 'convertxml', '-i', xmlPath, '-o', jsonPath,
      '--extract', `billId=${id}`, '--xsd', schemaPath,
    ], { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8' });

    fs.writeFileSync(xmlPath, `<root>${record('001')}${record('002')}${record('003')}</root>`);
    const singleMatch = run('002');
    assert.equal(singleMatch.status, 0, singleMatch.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(jsonPath, 'utf8')), {
      [rootName]: { billId: '002', accountId: 'account-002' },
    });
    assert.deepEqual(fs.readdirSync(directory).filter((name) => name.endsWith('.json')), ['selected.json']);

    fs.unlinkSync(jsonPath);
    const noMatch = run('missing');
    assert.equal(noMatch.status, 1);
    assert.match(noMatch.stderr, /No XML record matched/);
    assert.equal(fs.existsSync(jsonPath), false);

    fs.writeFileSync(xmlPath, `<root>${record('001')}${record('002', 'first')}${record('002', 'second')}</root>`);
    const multipleMatches = run('002');
    assert.equal(multipleMatches.status, 0, multipleMatches.stderr);
    assert.match(multipleMatches.stderr, /Multiple XML records matched `billId==002` \(2 found\)\. Using the first match\./);
    assert.deepEqual(JSON.parse(fs.readFileSync(jsonPath, 'utf8')), {
      [rootName]: { billId: '002', accountId: 'first' },
    });
  });
}

test('convertxml appends bill IDs to single, selected, and batch output filenames', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'occs-bill-filenames-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const schemaPath = path.join(directory, 'bill.xsd');
  const xmlPath = path.join(directory, 'abc.xml');
  fs.writeFileSync(schemaPath, '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="billPrint"><xs:complexType><xs:sequence><xs:element name="billId" type="xs:string"/></xs:sequence></xs:complexType></xs:element></xs:schema>');
  const record = (billId) => `<billPrint><billId>${billId}</billId></billPrint>`;
  const run = (scenario, xml, billIds, extra = []) => {
    const output = path.join(directory, scenario);
    const folderInput = scenario === 'folder';
    fs.writeFileSync(xmlPath, xml);
    const result = execFileSync(process.execPath, [
      'bin/occs.js', 'convertxml', '-i', folderInput ? directory : xmlPath,
      '-o', folderInput ? output : path.join(output, 'abc.json'),
      '--xsd', schemaPath, '--append-bill-id', ...extra,
    ], { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8' });
    const filenames = billIds.map((id) => `abc-${id}.json`);
    assert.deepEqual(fs.readdirSync(output).sort(), filenames);
    for (const filename of filenames) assert.ok(result.includes(path.join(output, filename)));
  };

  const batch = `<root>${record('001')}${record('002')}</root>`;
  run('single', record('001'), ['001']);
  run('selected', batch, ['002'], ['--extract', 'billId=002']);
  run('all', batch, ['001', '002']);
  run('folder', record('001'), ['001']);
});
