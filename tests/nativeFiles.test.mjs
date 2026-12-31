import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { checkFileSize, checkedCsv, MAX_CSV_BYTES, ownsPickerCopy, receiptFormat, shareOptions } from '../apps/mintea/lib/filePolicy.ts';
import { assistedBillRequestFile } from '../packages/core/src/domain/assistedBills.ts';
import { MAX_RECEIPT_PASTE_CHARS, MAX_RECEIPT_PASTE_LINES, readReceiptPaste } from '../packages/core/src/domain/splits.ts';
import { webConnectBank } from './support/webConnect.mjs';

// Keep the real adapters under test. Fake the OS picker, disk and share
// sheet so no test can access a developer's files or send a document.
const device = {
  storage: new Map(), directories: new Set(), shared: [], sequence: 0,
  picker: null, available: true, platform: { OS: 'ios', Version: 27 }, appState: { currentState: 'active' },
};
const root = 'file:///mock-device/cache/';
const join = (parts) => parts.map((part) => (typeof part === 'string' ? part : part.uri).replace(/\/+$/, '')).join('/');
class Directory {
  constructor(...parts) { this.uri = join(parts); }
  get name() { return this.uri.split('/').at(-1); }
  get exists() { return device.directories.has(this.uri); }
  list() {
    return Array.from(device.directories).filter((uri) => uri.startsWith(this.uri + '/')).map((uri) => new Directory(uri));
  }
  create() { device.directories.add(this.uri); }
  delete() {
    device.directories.delete(this.uri);
    for (const path of device.storage.keys()) if (path.startsWith(this.uri + '/')) device.storage.delete(path);
  }
}
class File {
  constructor(...parts) { this.uri = join(parts); }
  get exists() { return device.storage.has(this.uri); }
  get size() { return device.storage.get(this.uri)?.length ?? 0; }
  create() { device.storage.set(this.uri, ''); }
  write(content) { device.storage.set(this.uri, content); }
  delete() { device.storage.delete(this.uri); }
  text() { return Promise.resolve(this.textSync()); }
  textSync() { return device.storage.get(this.uri); }
  bytes() { return Promise.resolve(device.storage.get(this.uri)); }
}
Object.assign(device, { File, Directory, cache: { uri: root } });
device.privateShare = {
  async shareAsync(folder, filename) {
    const uri = root + 'mintea-exports/' + folder + '/' + filename;
    device.shared.push({ channel: 'android', folder, filename, uri, content: device.storage.get(uri) });
    if (device.failed) throw new Error('sensitive file path');
    await device.shareGate;
  },
};
const fakes = {
  expo: 'export const requireOptionalNativeModule = name => name === "MinteaPrivateShare" ? d.privateShare : null;',
  'expo-crypto': 'export const randomUUID = () => "00000000-0000-4000-8000-" + String(++d.sequence).padStart(12, "0");',
  'expo-sharing': `export const isAvailableAsync = () => d.availabilityGate ?? Promise.resolve(d.available);
    export const shareAsync = async (uri, options) => {
      d.shared.push({ channel: 'expo', uri, options, content: d.storage.get(uri) });
      if (d.failed) throw new Error("sensitive file path");
      await d.shareGate;
    };`,
  'expo-document-picker': 'export const getDocumentAsync = async (options) => { d.lastOptions = options; return d.picker; };',
  'expo-file-system': 'export const { File, Directory } = d; export const Paths = { cache: d.cache };',
  'expo-image-picker': `export const getCameraPermissionsAsync = async () => d.cameraStatus ?? { granted: false, canAskAgain: true };
    export const requestCameraPermissionsAsync = async () => {
      d.photoCalls?.push('camera permission'); return d.cameraPermissionReply ?? { granted: d.cameraGranted ?? false, canAskAgain: true };
    };
    export const launchCameraAsync = async (options) => { d.photoCalls.push(['camera', options]); return d.photoPicker; };
    export const launchImageLibraryAsync = async (options) => { d.photoCalls.push(['photos', options]); return d.photoPicker; };`,
  'expo-image-manipulator': `export const ImageManipulator = { manipulate: (source) => d.manipulate(source) };
    export const SaveFormat = { JPEG: 'jpeg' };`,
  'react-native': 'export const Platform = d.platform; export const AppState = d.appState;',
  '@mintea/core': `export const receiptFileSizeLimit = 5 * 1024 * 1024;
    export const MAX_RECEIPT_PASTE_CHARS = ${MAX_RECEIPT_PASTE_CHARS}, MAX_RECEIPT_PASTE_LINES = ${MAX_RECEIPT_PASTE_LINES};
    export const receiptFileTypes = { "image/jpeg": {}, "image/png": {}, "application/pdf": {} };`,
};
function mockNativeModules() {
  globalThis.minteaFileDevice = device;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(fakes, specifier)) {
        const source = 'const d = globalThis.minteaFileDevice;\n' + fakes[specifier];
        return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
      }
      if (specifier === '../../lib/nativeFiles' || specifier === '../components/reports/reportImage') {
        return nextResolve(specifier + '.ts', context);
      }
      if (['./filePolicy', './fileHandoff', './requestDeadline', './nativeFiles', './receiptCameraAccess', './webDownload', './webAuthStorage'].includes(specifier)) {
        return nextResolve(specifier + '.ts', context);
      }
      return nextResolve(specifier, context);
    },
  });
  return () => {
    hooks.deregister();
    delete globalThis.minteaFileDevice;
  };
}
const restoreNativeModules = mockNativeModules();
const { pickCsvFile, pickStatementFile } = await import('../apps/mintea/lib/pickCsvFile.ts');
const webCsv = await import('../apps/mintea/lib/pickCsvFile.web.ts');
const { saveTextFile } = await import('../apps/mintea/lib/saveFile.ts');
const { saveInvestmentStatement } = await import('../apps/mintea/components/holdings/saveInvestmentStatement.ts');
const { saveReportImage } = await import('../apps/mintea/lib/saveReportImage.ts');
const { pickReceiptFile, prepareReceiptView, saveReceiptFile } = await import('../apps/mintea/lib/receiptFile.ts');
const webReceipt = await import('../apps/mintea/lib/receiptFile.web.ts');
const { canReadReceiptImage, createReceiptTextReader, receiptTextFromRegions } = await import('../apps/mintea/lib/receiptScanData.ts');
restoreNativeModules();

function webFilePicker(t, selection) {
  const previous = globalThis.document;
  const mounted = new Set();
  const acceptedTypes = [];
  globalThis.document = {
    body: { appendChild: (element) => mounted.add(element) },
    createElement() {
      const selected = selection();
      return Object.assign(new EventTarget(), {
        files: selected ? [selected] : [],
        click() {
          acceptedTypes.push(this.accept.split(','));
          this.dispatchEvent(new Event(selected ? 'change' : 'cancel'));
        },
        remove() { mounted.delete(this); },
      });
    },
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
    assert.equal(mounted.size, 0);
  });
  return acceptedTypes;
}

test('web CSV selection rejects lossy bank exports and preserves UTF-8 payees on retry', async (t) => {
  const row = 'Date,Payee,Amount\n2026-01-05,Caf';
  let selected = new globalThis.File([row, Uint8Array.of(0xe9), ',-4.50'], 'bank.csv');
  webFilePicker(t, () => selected);
  await assert.rejects(webCsv.pickCsvFile(), /UTF-8/);
  selected = new globalThis.File(['\uFEFF', row, 'é 茶,-4.50'], 'bank.CSV');
  assert.deepEqual(await webCsv.pickCsvFile(), { name: 'bank.CSV', text: row + 'é 茶,-4.50' });
  selected = new globalThis.File([row, '\0,-4.50'], 'binary.csv');
  await assert.rejects(webCsv.pickCsvFile(), /UTF-8/);
  selected = new globalThis.File([], 'empty.csv');
  await assert.rejects(webCsv.pickCsvFile(), /with content/);
  selected = { name: 'huge.csv', size: 10 * 1024 * 1024 + 1 };
  await assert.rejects(webCsv.pickCsvFile(), /10 MB/);
  selected = undefined;
  assert.equal(await webCsv.pickCsvFile(), null);
});

const ofxWithEncodingComments = [
  '<!-- <?xml version="1.0" encoding="ISO-8859-1"?> --><OFX>Café</OFX>',
  '<?xml version="1.0" encoding="UTF-8"?>\r\n<!--\r\nCHARSET:1251\r\n<OFX>\r\n--><OFX>Café</OFX>',
  '<OFX>Café<!--\nCHARSET:1251\n--></OFX>',
];

test('the web statement picker ignores encoding lookalikes in XML comments', async (t) => {
  let selected;
  webFilePicker(t, () => selected);
  for (const [index, format] of ['ofx', 'qfx', 'qbo'].entries()) {
    const text = ofxWithEncodingComments[index];
    selected = new globalThis.File([text], `bank.${format}`);
    assert.deepEqual(await webCsv.pickStatementFile(), { name: `statement.${format}`, format, text });
  }
  selected = new globalThis.File(['<?xml version="1.0" encoding="UTF-16"?><OFX>Fixture</OFX>'], 'bank.qfx');
  await assert.rejects(webCsv.pickStatementFile(), /Could not read the OFX, QFX or QBO text/);
});

test('web transaction statements read OFX, QFX and QBO with a generic filename', async (t) => {
  const text = '<OFX>Fixture</OFX>';
  let selected;
  const acceptedTypes = webFilePicker(t, () => selected);
  for (const format of ['ofx', 'qfx']) {
    selected = new globalThis.File([text], `Fixture checking 2026.${format.toUpperCase()}`, { type: 'application/octet-stream' });
    assert.deepEqual(await webCsv.pickStatementFile(), { name: `statement.${format}`, format, text });
  }
  const qbo = webConnectBank().replace('Maple market', 'Café');
  selected = new globalThis.File([Uint8Array.from(qbo, (letter) => letter.charCodeAt(0))],
    'Private checking 004455667788.QBO', { type: 'application/vnd.intu.qbo' });
  assert.deepEqual(await webCsv.pickStatementFile(), { name: 'statement.qbo', format: 'qbo', text: qbo });
  assert.ok(acceptedTypes.at(-1).includes('.qbo'));
  await assert.rejects(webCsv.pickCsvFile(), /readable UTF-8 CSV/);
  assert.deepEqual(acceptedTypes.at(-1), ['.csv', 'text/csv']);
  selected = { name: 'large.qbo', size: MAX_CSV_BYTES + 1 };
  await assert.rejects(webCsv.pickStatementFile(), /up to 10 MB/);
  selected = new globalThis.File([text], 'fixture.txt');
  await assert.rejects(webCsv.pickStatementFile(), /CSV, OFX, QFX, QBO or CAMT\.053/);
  selected = new globalThis.File(['%PDF-1.7'], 'monthly-statement.pdf', { type: 'application/pdf' });
  await assert.rejects(webCsv.pickStatementFile(), /Download or Export transactions.*app or website/);
});

test('web CAMT selection accepts .xml and .camt only in the reviewed statement picker', async (t) => {
  const text = '<?xml version="1.0" encoding="UTF-8"?><Document>Café 茶</Document>';
  let selected;
  const acceptedTypes = webFilePicker(t, () => selected);
  for (const [extension, type] of [['XML', 'application/xml'], ['camt', 'application/octet-stream']]) {
    selected = new globalThis.File(['\uFEFF', text], `private-bank-name.${extension}`, { type });
    assert.deepEqual(await webCsv.pickStatementFile(), { format: 'camt', name: 'statement.camt', text });
    assert.ok(acceptedTypes.at(-1).includes('.xml'));
    assert.ok(acceptedTypes.at(-1).includes('.camt'));
    await assert.rejects(webCsv.pickCsvFile(), /readable UTF-8 CSV/);
    assert.deepEqual(acceptedTypes.at(-1), ['.csv', 'text/csv']);
  }
  selected = new globalThis.File([Uint8Array.of(0xff)], 'damaged.camt');
  await assert.rejects(webCsv.pickStatementFile(), /Could not read this CAMT\.053 file as UTF-8/);
});

test('web receipt selection uses the bytes when the browser has no specific MIME type', async (t) => {
  let selected;
  webFilePicker(t, () => selected);
  for (const type of ['', 'application/octet-stream']) {
    selected = new globalThis.File(['%PDF-1.7'], 'fixture.pdf', { type });
    assert.deepEqual(await webReceipt.pickReceiptFile(), { file: selected, name: selected.name, contentType: 'application/pdf' });
  }
  selected = new globalThis.File(['%PDF-1.7'], 'fixture.png', { type: 'image/png' });
  await assert.rejects(webReceipt.pickReceiptFile(), /matches its file type/);
  selected = new globalThis.File(['unsupported'], 'fixture.pdf');
  await assert.rejects(webReceipt.pickReceiptFile(), /matches its file type/);
  selected = new globalThis.File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.pdf');
  await assert.rejects(webReceipt.pickReceiptFile(), /up to 5 MB/);
  selected = undefined;
  assert.equal(await webReceipt.pickReceiptFile(), null);
});

test('web receipt downloads verify the saved format before creating a browser URL', async (t) => {
  const urls = [];
  const createUrl = t.mock.method(URL, 'createObjectURL', (blob) => { urls.push(blob); return 'blob:receipt'; });
  const revokeUrl = t.mock.method(URL, 'revokeObjectURL', () => {});
  const file = new Blob(['%PDF-1.7'], { type: 'application/octet-stream' });
  await assert.rejects(webReceipt.saveReceiptFile('fixture.png', file, 'image/png'), /does not match/);
  await webReceipt.saveReceiptFile('fixture.pdf', file, 'application/pdf', () => false);
  assert.equal(createUrl.mock.callCount(), 0);

  const preview = await webReceipt.prepareReceiptView(file, 'application/pdf');
  assert.equal(preview.pdfFile.type, 'application/pdf');
  assert.equal(await preview.pdfFile.text(), '%PDF-1.7');
  assert.equal(preview.openDocument, undefined);
  assert.equal(preview.imageUri, undefined);
  assert.equal(createUrl.mock.callCount(), 0);
  const image = new Blob([Uint8Array.of(0xff, 0xd8, 0xff, 0x01)]);
  const picture = await webReceipt.prepareReceiptView(image, 'image/jpeg');
  assert.equal(picture.imageUri, 'blob:receipt');
  assert.equal(urls[0].type, 'image/jpeg');
  picture.dispose();
  assert.deepEqual(revokeUrl.mock.calls[0].arguments, ['blob:receipt']);
});

const region = (text, x = 0.1, y = 0.1) => ({ text, x, y, width: 0.1, height: 0.02 });

test('OCR joins aligned labels and prices while leaving ambiguous amounts to receipt review', () => {
  const text = receiptTextFromRegions([
    region('1.50', 0.8, 0.2), region(' COFFEE ', 0.1, 0.1), region('4.50', 0.8, 0.105),
    region('TEA 1.25', 0.1, 0.2), region('TOTAL 6.00', 0.1, 0.3), region('3.OO', 0.8, 0.4),
  ]);
  assert.equal(text, 'COFFEE 4.50\nTEA 1.25 1.50\nTOTAL 6.00\n3.OO');
  assert.deepEqual(readReceiptPaste(text, 'USD').items.map(({ name, price }) => [name, price]), [['COFFEE', '4.50']]);
  for (const response of [[{ ...region('Tea'), x: Infinity }], Array(301).fill(region('Tea')), [region('a'.repeat(16_001))]]) {
    assert.throws(() => receiptTextFromRegions(response), /Could not read item prices/);
  }
});

test('scanned totals with repeated nonbreaking spaces stay out of the item list', () => {
  for (const gap of ['\u00a0\u00a0', '\u202f\u202f', '\u00a0 \u202f']) {
    const text = receiptTextFromRegions([
      region('Books 12.34'),
      region('Grand' + gap + 'total 12.34', 0.1, 0.2),
    ]);
    assert.equal(text, 'Books 12.34\nGrand total 12.34');
    assert.deepEqual(readReceiptPaste(text, 'USD').items.map(({ name }) => name), ['Books']);
  }
});

test('native receipt regions retain exact amounts with nonbreaking thousands separators', () => {
  const text = receiptTextFromRegions([
    region(' Monitor\t1\u202f234,56 EUR '),
    region('2\u00a0345,67 EUR', 0.8, 0.2),
    region('Printer', 0.1, 0.2),
    region('Cable 12\u00a034,56 EUR', 0.1, 0.3),
    region('Paper 1\u202f\u202f234,56 EUR', 0.1, 0.4),
    region('Supplies 1', 0.1, 0.5),
    region('234,56 EUR', 0.8, 0.5),
  ]);
  const review = readReceiptPaste(text, 'EUR');

  assert.deepEqual(review.items, [
    { line: 1, name: 'Monitor', price: '1234.56', confirmSymbol: false },
    { line: 2, name: 'Printer', price: '2345.67', confirmSymbol: false },
  ]);
  assert.deepEqual(review.excluded, [
    { line: 3, text: 'Cable 12\u00a034,56 EUR', reason: 'unclear' },
    { line: 4, text: 'Paper 1\u202f\u202f234,56 EUR', reason: 'unclear' },
    { line: 5, text: 'Supplies 1 234,56 EUR', reason: 'unclear' },
  ]);
});

test('receipt recognition receives only bounded JPEG or PNG bytes on the native bridge', async () => {
  const calls = [];
  const reader = createReceiptTextReader({ available: true, async recognize(bytes) {
    calls.push([...bytes]);
    return [region('Tea 4.00')];
  } });
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
  const pdf = Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d, 0x01);
  for (const image of [
    { file: pdf.buffer, contentType: 'application/pdf' },
    { file: new ArrayBuffer(5 * 1024 * 1024 + 1), contentType: 'image/jpeg' },
    { file: new ArrayBuffer(0), contentType: 'image/png' },
    { file: new Blob([jpeg]), contentType: 'image/jpeg' },
  ]) {
    assert.equal(canReadReceiptImage(image), false);
    await assert.rejects(reader.read(image), /JPEG or PNG/);
  }
  await assert.rejects(reader.read({ file: pdf.buffer, contentType: 'image/jpeg' }), /Could not read/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await reader.read({ file: jpeg.buffer, contentType: 'image/jpeg' }), { text: 'Tea 4.00' });
  assert.deepEqual(calls, [[...jpeg]]);
  assert.equal(createReceiptTextReader({ available: false }).available, false);
});

test('receipt OCR accepts a bounded JPEG reference from the native bridge and keeps text if it is invalid', async () => {
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00);
  const image = { file: png.buffer, contentType: 'image/png' };
  const validPicture = { base64: '/9j/4A==', width: 900, height: 2400 };
  let picture = validPicture;
  const reader = createReceiptTextReader({
    available: true,
    async recognize() { assert.fail('the legacy bridge ran'); },
    async recognizeWithPicture(bytes) {
      assert.deepEqual(bytes, png);
      return { regions: [region('Tea 4.00')], picture };
    },
  });
  assert.deepEqual(await reader.read(image), {
    text: 'Tea 4.00', picture: { uri: 'data:image/jpeg;base64,/9j/4A==', width: 900, height: 2400 },
  });
  for (picture of [
    undefined, { uri: 'https://example.com/source.jpg', width: 900, height: 2400 },
    { ...validPicture, width: 900.5 }, { ...validPicture, height: 2401 },
    { ...validPicture, base64: 'iVBORw0KGgo=' }, { ...validPicture, base64: '/9j/A=AA' },
    { ...validPicture, base64: '/9j/AAA\n' }, { ...validPicture, base64: '/9j/' + 'A'.repeat(2_796_200) },
  ]) assert.deepEqual(await reader.read(image), { text: 'Tea 4.00' });
});

test('the shared native receipt reader skips retired work and starts a replacement only after the active scan settles', async () => {
  const firstResult = Promise.withResolvers();
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
  const image = { file: jpeg.buffer, contentType: 'image/jpeg' };
  const calls = [];
  const reader = createReceiptTextReader({ available: true, recognize() {
    calls.push('read');
    return calls.length === 1 ? firstResult.promise : Promise.resolve([region('Tea 4.00')]);
  } });
  let firstCurrent = true;
  let abandonedCurrent = true;
  const first = reader.read(image, () => firstCurrent);
  await Promise.resolve();
  assert.deepEqual(calls, ['read']);
  firstCurrent = false;
  const abandoned = reader.read(image, () => abandonedCurrent);
  abandonedCurrent = false;
  const replacement = reader.read(image);
  await Promise.resolve();
  assert.deepEqual(calls, ['read']);
  firstResult.reject(new Error('Private details from a retired scan'));
  assert.equal(await first, null);
  assert.equal(await abandoned, null);
  assert.deepEqual(await replacement, { text: 'Tea 4.00' });
  assert.deepEqual(calls, ['read', 'read']);
});

function choose(copy, data, mimeType, name) {
  device.picker = { canceled: false, assets: [{ uri: copy, name, mimeType, size: 1 }] };
  device.storage.set(copy, data);
}

test('the native transaction picker validates unknown types and removes the private statement copy', async () => {
  const original = 'file:///mock-device/documents/statement.qfx';
  device.storage.set(original, 'unmodified');
  for (const [platform, format, mime] of [['ios', 'ofx'], ['android', 'qfx'], ['ios', 'qbo'], ['android', 'qbo', 'application/vnd.intu.qbo']]) {
    device.platform.OS = platform;
    const path = root + `DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.${format}`;
    const text = format === 'qbo' ? webConnectBank() : '<OFX>Fixture</OFX>';
    choose(path, new TextEncoder().encode(text), mime ?? 'application/octet-stream', `bank-fixture.${format.toUpperCase()}`);
    assert.deepEqual(await pickStatementFile(), { name: `statement.${format}`, format, text });
    assert.equal(device.storage.has(path), false);
    assert.equal(device.lastOptions.copyToCacheDirectory, true);
    if (mime) assert.ok(device.lastOptions.type.includes(mime));
    choose(path, Uint8Array.of(255), 'application/octet-stream', `damaged.${format}`);
    await assert.rejects(pickStatementFile(), /Could not read the OFX, QFX or QBO text/);
    assert.equal(device.storage.has(path), false);
    if (format === 'qbo') {
      choose(path, { length: MAX_CSV_BYTES + 1 }, 'application/octet-stream', 'large.qbo');
      await assert.rejects(pickStatementFile(), /up to 10 MB/);
      assert.equal(device.storage.has(path), false);
    }
  }
  device.platform.OS = 'ios';
  const pdfCopy = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.pdf';
  choose(pdfCopy, new TextEncoder().encode('%PDF-1.7'), 'application/pdf', 'monthly-statement.pdf');
  await assert.rejects(pickStatementFile(), /Download or Export transactions.*app or website/);
  assert.equal(device.storage.has(pdfCopy), false);
  assert.equal(device.storage.get(original), 'unmodified');
  device.storage.delete(original);
});

test('the native statement picker ignores encoding lookalikes and removes its private copy', async () => {
  for (const platform of ['ios', 'android']) {
    device.platform.OS = platform;
    const path = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.qbo';
    for (const text of ofxWithEncodingComments) {
      choose(path, new TextEncoder().encode(text), 'application/octet-stream', 'bank.qbo');
      assert.deepEqual(await pickStatementFile(), { name: 'statement.qbo', format: 'qbo', text });
      assert.equal(device.storage.has(path), false);
    }
    const invalid = '<?xml version="1.0" encoding="UTF-16"?><OFX>Fixture</OFX>';
    choose(path, new TextEncoder().encode(invalid), 'application/octet-stream', 'bank.qbo');
    await assert.rejects(pickStatementFile(), /Could not read the OFX, QFX or QBO text/);
    assert.equal(device.storage.has(path), false);
  }
  device.platform.OS = 'ios';
});

test('native CAMT selection reads UTF-8 from one private copy and leaves CSV-only routes intact', async () => {
  const text = '<?xml version="1.0"?><Document>Crème</Document>';
  for (const platform of ['ios', 'android']) {
    device.platform.OS = platform;
    for (const [extension, type] of [['xml', 'text/xml'], ['camt', 'application/octet-stream']]) {
      const path = root + `DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.${extension}`;
      choose(path, new TextEncoder().encode(text), type, `private account.${extension}`);
      assert.deepEqual(await pickStatementFile(), { format: 'camt', name: 'statement.camt', text });
      assert.equal(device.storage.has(path), false);
      assert.equal(device.lastOptions.copyToCacheDirectory, true);
      if (platform === 'android') assert.ok(device.lastOptions.type.includes('text/xml'));
      choose(path, text, type, `private account.${extension}`);
      await assert.rejects(pickCsvFile(), /readable UTF-8 CSV/);
      assert.equal(device.storage.has(path), false);
      assert.ok(!device.lastOptions.type.includes('text/xml'));
    }
  }
  device.platform.OS = 'ios';
});

test('picker cancellation and CSV failures are harmless, and only temporary copies are deleted', async () => {
  device.picker = { canceled: true, assets: null };
  assert.equal(await pickCsvFile(), null);
  assert.equal(await pickReceiptFile(), null);
  const path = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.csv';
  choose(path, '\uFEFFDate,Amount\n2026-01-05,2', 'text/plain', 'credit.CSV');
  assert.deepEqual(await pickCsvFile(), { name: 'credit.CSV', text: 'Date,Amount\n2026-01-05,2' });
  assert.equal(device.storage.has(path), false);
  assert.equal(device.lastOptions.copyToCacheDirectory, true);
  choose(path, '\0not a csv', 'text/plain', 'credit.csv');
  await assert.rejects(pickCsvFile(), /UTF-8/);
  assert.equal(device.storage.has(path), false);
  choose(path, { length: 10 * 1024 * 1024 + 1 }, 'text/csv', 'large.csv');
  await assert.rejects(pickCsvFile(), /10 MB/);
  assert.equal(device.storage.has(path), false);
  assert.throws(() => checkedCsv('binary.xls', 'data'), /readable/);
  for (const uri of ['content://system/receipt', 'file:///mock-device/documents/1.pdf',
    root + 'other-user.pdf', root + 'DocumentPicker/../../secret', root + 'ImagePicker/%2Fescape']) {
    assert.equal(ownsPickerCopy(uri, root), false);
  }
});

test('Android reads the reviewer statement and removes its cache copy before foreground resumes', async (t) => {
  const original = { os: device.platform.OS, state: device.appState.currentState, picker: device.picker };
  const uri = root + 'DocumentPicker/2e48d0e0-5678-4779-9efd-86050e447ce0.csv';
  const text = readFileSync(new URL('../docs/store/apple-review-statement.csv', import.meta.url), 'utf8');
  const result = Promise.withResolvers();
  t.after(() => {
    device.platform.OS = original.os;
    device.appState.currentState = original.state;
    device.picker = original.picker;
    device.storage.delete(uri);
  });
  device.platform.OS = 'android';
  device.picker = result.promise;
  const file = pickStatementFile();
  device.appState.currentState = 'background';
  device.storage.set(uri, text);
  result.resolve({ canceled: false, assets: [{ uri, name: 'review.csv', mimeType: 'application/octet-stream' }] });
  assert.deepEqual(await file, { name: 'review.csv', text });
  assert.ok(device.lastOptions.type.includes('application/octet-stream'));
  assert.equal(device.lastOptions.copyToCacheDirectory, true);
  assert.equal(device.storage.has(uri), false);
  assert.equal(device.appState.currentState, 'background');
});

test('Android accepts a generic provider MIME type only for a valid CSV selection', async (t) => {
  const original = device.platform.OS;
  t.after(() => { device.platform.OS = original; });
  const uri = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.csv';
  const mime = 'application/octet-stream';
  const text = 'Date,Amount\n2026-01-05,2';
  device.platform.OS = 'android';
  choose(uri, text, mime, 'checking.CSV');
  assert.deepEqual(await pickCsvFile(), { name: 'checking.CSV', text });
  assert.ok(device.lastOptions.type.includes(mime));
  assert.equal(device.storage.has(uri), false);
  for (const [filename, data] of [['checking.exe', text], ['checking.csv', '\0binary']]) {
    choose(uri, data, mime, filename);
    await assert.rejects(pickCsvFile(), /readable UTF-8/);
    assert.equal(device.storage.has(uri), false);
  }
  device.platform.OS = 'ios';
  device.picker = { canceled: true };
  assert.equal(await pickCsvFile(), null);
  assert.ok(!device.lastOptions.type.includes(mime));
});

test('Expo document copies are cleaned when a picked filename has an unusual extension', async () => {
  const copy = root + 'DocumentPicker/D6B39E60-0794-46F4-9D38-76457A05887B';
  for (const suffix of ['.', '', '.c%C3%A9']) {
    const rejected = copy + suffix;
    choose(rejected, 'Date,Amount\n2026-01-01,1', 'text/plain', 'statement' + suffix);
    await assert.rejects(pickCsvFile(), /readable UTF-8/);
    assert.equal(device.storage.has(rejected), false, rejected);
  }
  for (const foreign of [copy + '.%2Fother', copy + '.%5Cother', copy + '.%252Fother',
    copy + '.csv%00', copy + '.%', copy + '.csv?other', root + 'DocumentPicker/original.csv']) {
    assert.equal(ownsPickerCopy(foreign, root), false, foreign);
  }
});

test('receipt bytes stay binary, are checked against file type and need explicit save', async () => {
  const bytes = new TextEncoder().encode('%PDF-1.7\n');
  const path = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.pdf';
  choose(path, bytes, 'application/pdf', 'order.pdf');
  const picked = await pickReceiptFile();
  assert.ok(picked.file instanceof ArrayBuffer);
  assert.deepEqual(new Uint8Array(picked.file), bytes);
  assert.equal(picked.contentType, 'application/pdf');
  assert.equal(device.storage.has(path), false);
  assert.equal(device.shared.length, 0);
  choose(path, bytes, 'image/jpeg', 'bad.jpg');
  await assert.rejects(pickReceiptFile(), /matches/);
  assert.equal(device.storage.has(path), false);
  assert.throws(() => checkFileSize(5 * 1024 * 1024 + 1, 5 * 1024 * 1024, 'receipt'), /5 MB/);
  assert.equal(receiptFormat(Uint8Array.from([0xff, 0xd8, 0xff, 1])), 'image/jpeg');
  assert.equal(receiptFormat(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0])), 'image/png');
  await assert.rejects(pickReceiptFile('camera'), /Camera access/);
  const file = new Blob([bytes]);
  assert.deepEqual(await prepareReceiptView(file, 'application/pdf'), { pdfFile: file });
  await assert.rejects(prepareReceiptView(new Blob([bytes]), 'image/png'), /does not match|selected receipt format/);
  await assert.rejects(saveReceiptFile('receipt.png', new Blob([bytes]), 'image/png'), /does not match/);
  await saveReceiptFile('receipt.pdf', new Blob([bytes]), 'application/pdf');
  assert.deepEqual(device.shared.at(-1).content, bytes);
  assert.equal(device.shared.at(-1).options.mimeType, 'application/pdf');
  assert.equal(device.storage.size, 0);
});

test('saved image preview supplies the original checked bytes through the native FileReader fallback', async (t) => {
  const bytes = Uint8Array.of(0xff, 0xd8, 0xff, 1);
  const file = new Blob([bytes], { type: 'image/jpeg' });
  const readBytes = file.arrayBuffer.bind(file);
  Object.defineProperty(file, 'arrayBuffer', { value: undefined });
  const operations = [];
  const original = globalThis.FileReader;
  globalThis.FileReader = class {
    readAsArrayBuffer(selected) {
      assert.equal(selected, file);
      operations.push('bytes');
      void readBytes().then((buffer) => { this.result = buffer; this.onload(); });
    }
    readAsDataURL(selected) {
      assert.equal(selected, file);
      operations.push('preview');
      this.result = 'data:image/jpeg;base64,/9j/AQ==';
      this.onload();
    }
  };
  t.after(() => { if (original === undefined) delete globalThis.FileReader; else globalThis.FileReader = original; });
  const preview = await prepareReceiptView(file, 'image/jpeg');
  assert.equal(preview.imageUri, 'data:image/jpeg;base64,/9j/AQ==');
  assert.deepEqual(operations, ['bytes', 'preview']);
  const image = await preview.loadScanImage();
  assert.deepEqual(new Uint8Array(image.file), bytes);
  assert.ok(canReadReceiptImage(image));
  assert.deepEqual(operations, ['bytes', 'preview', 'bytes']);
  assert.equal(device.storage.size, 0);
});

test('oversize and unexpected receipt photo selections release picker copies before decoding', async (t) => {
  t.after(() => { delete device.photoCalls; delete device.photoPicker; delete device.manipulate; });
  device.photoCalls = [];
  device.manipulate = () => assert.fail('an invalid selection must not be decoded');
  const first = root + 'ImagePicker/f30def12-a7a6-4b91-a954-efdd12345678.jpg';
  const second = root + 'ImagePicker/f30def12-a7a6-4b91-a954-efdd12345679.jpg';
  const original = 'file:///mock-device/documents/original.jpg';
  const photo = (uri, width = 1000, height = 800) => ({ uri, width, height, type: 'image' });
  for (const [assets, message] of [
    [[photo(first, 9000, 6000)], /too large to prepare/],
    [[photo(first, 13_000, 200)], /too large to prepare/],
    [[photo(first, 0, 0)], /Could not check this photo’s size/],
    [[photo(first), photo(second), photo(original)], /Choose one receipt photo/],
  ]) {
    for (const { uri } of assets) device.storage.set(uri, 'photo fixture');
    device.photoPicker = { canceled: false, assets };
    await assert.rejects(pickReceiptFile('photos'), message);
    assert.equal(device.storage.has(first), false);
    assert.equal(device.storage.has(second), false);
  }
  assert.equal(device.storage.get(original), 'photo fixture');
  device.storage.delete(original);
  assert.ok(device.photoCalls.every(([kind, options]) => kind === 'photos' && options.allowsMultipleSelection === false));
});

test('a captured receipt drops the original picker copy and both temporary JPEGs', async (t) => {
  t.after(() => {
    delete device.photoCalls; delete device.photoPicker; delete device.manipulate; delete device.cameraGranted;
  });
  const original = root + 'ImagePicker/f30def12-a7a6-4b91-a954-efdd12345678.jpg';
  const rendered = root + 'ImageManipulator/f30def12-a7a6-4b91-a954-efdd12345679.jpg';
  const thumb = root + 'ImageManipulator/f30def12-a7a6-4b91-a954-efdd12345670.jpg';
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
  device.storage.set(original, 'camera temporary data');
  device.photoCalls = [];
  device.cameraGranted = true;
  device.photoPicker = { canceled: false, assets: [{ uri: original, width: 4000, height: 3000, type: 'image' }] };
  const resizes = [];
  const released = [];
  const image = {
    width: 2400, height: 1800, release: () => released.push('image'),
    async saveAsync() { device.storage.set(rendered, jpeg); return { uri: rendered }; },
  };
  const thumbnail = {
    release: () => released.push('thumbnail'),
    async saveAsync() { device.storage.set(thumb, jpeg); return { uri: thumb, base64: 'fixture-preview' }; },
  };
  device.manipulate = (source) => {
    assert.ok(source === original || source === image);
    return {
      resize: (size) => resizes.push(size), renderAsync: () => Promise.resolve(source === original ? image : thumbnail),
      release: () => released.push(source === original ? 'source context' : 'thumbnail context'),
    };
  };
  const picked = await pickReceiptFile('camera');
  assert.deepEqual(new Uint8Array(picked.file), jpeg);
  assert.equal(picked.name, 'receipt.jpg');
  assert.equal(picked.thumbnail, 'data:image/jpeg;base64,fixture-preview');
  assert.deepEqual(resizes, [{ width: 2400 }, { width: 420 }]);
  assert.equal(device.photoCalls[0], 'camera permission');
  assert.equal(device.photoCalls[1][0], 'camera');
  assert.deepEqual(released, ['thumbnail', 'thumbnail context', 'image', 'source context']);
  assert.ok(![original, rendered, thumb].some((uri) => device.storage.has(uri)));
});

test('a canceled native photo picker still owns its request, and Files can be used in the meantime', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nativePicker = Promise.withResolvers();
  const photo = root + 'ImagePicker/f30def12-a7a6-4b91-a954-efdd12345678.jpg';
  const document = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.pdf';
  const selection = { canceled: false, assets: [{ uri: photo, width: 400, height: 300, type: 'image' }] };
  let decodes = 0;
  t.after(async () => {
    nativePicker.resolve(selection);
    await nextTurn();
    delete device.photoCalls;
    delete device.photoPicker;
    delete device.manipulate;
    device.storage.delete(photo);
    device.storage.delete(document);
  });
  device.photoCalls = [];
  device.photoPicker = nativePicker.promise;
  device.manipulate = () => { decodes++; throw new Error('Unexpected decode'); };
  device.storage.set(photo, 'temporary photo');
  const cancel = new AbortController();
  let returned = false;
  const picking = pickReceiptFile('photos', undefined, cancel.signal).finally(() => { returned = true; });
  t.mock.timers.tick(60_000);
  await nextTurn();
  assert.equal(returned, false);
  cancel.abort();
  assert.equal(await picking, null);
  await assert.rejects(pickReceiptFile('photos'), /still finishing/);
  await assert.rejects(pickReceiptFile('camera'), /still finishing/);
  assert.deepEqual(device.photoCalls.map(([source]) => source), ['photos']);

  choose(document, new TextEncoder().encode('%PDF-1.7\n'), 'application/pdf', 'receipt.pdf');
  assert.equal((await pickReceiptFile()).contentType, 'application/pdf');
  nativePicker.resolve(selection);
  await nextTurn();
  assert.equal(device.storage.has(photo), false);
  assert.equal(decodes, 0);
  device.photoPicker = { canceled: true };
  assert.equal(await pickReceiptFile('photos'), null);
  assert.deepEqual(device.photoCalls.map(([source]) => source), ['photos', 'photos']);
});

test('photo preparation times out after selection and releases the late image without encoding it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const render = Promise.withResolvers();
  const original = root + 'ImagePicker/f30def12-a7a6-4b91-a954-efdd12345678.jpg';
  const releases = [];
  const image = { release: () => releases.push('image'), saveAsync: () => { releases.push('encode'); } };
  t.after(async () => {
    render.resolve(image);
    await nextTurn();
    delete device.photoCalls;
    delete device.photoPicker;
    delete device.manipulate;
    device.storage.delete(original);
  });
  device.storage.set(original, 'temporary photo');
  device.photoCalls = [];
  device.photoPicker = { canceled: false, assets: [{ uri: original, width: 400, height: 300 }] };
  device.manipulate = () => ({ renderAsync: () => render.promise, release: () => releases.push('context') });
  const picking = pickReceiptFile('photos');
  const expired = assert.rejects(picking, /Preparing the receipt took too long/);
  await nextTurn();
  t.mock.timers.tick(30_000);
  await expired;
  assert.equal(device.storage.has(original), true);
  assert.deepEqual(releases, []);

  device.photoPicker = { canceled: true };
  await assert.rejects(pickReceiptFile('photos'), /still finishing/);
  await assert.rejects(pickReceiptFile('camera'), /still finishing/);
  const document = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.pdf';
  choose(document, new TextEncoder().encode('%PDF-1.7\n'), 'application/pdf', 'receipt.pdf');
  assert.equal((await pickReceiptFile()).contentType, 'application/pdf');
  assert.equal(device.storage.has(document), false);
  render.resolve(image);
  await nextTurn();
  assert.equal(device.storage.has(original), false);
  assert.deepEqual(releases, ['image', 'context']);
  assert.equal(await pickReceiptFile('photos'), null);
});

test('canceling during native JPEG encoding removes the late picker and JPEG copies', async (t) => {
  const encode = Promise.withResolvers();
  const encoding = Promise.withResolvers();
  const original = root + 'ImagePicker/f30def12-a7a6-4b91-a954-efdd12345678.jpg';
  const rendered = root + 'ImageManipulator/f30def12-a7a6-4b91-a954-efdd12345679.jpg';
  const releases = [];
  t.after(async () => {
    encode.resolve({ uri: rendered });
    await nextTurn();
    delete device.photoCalls;
    delete device.photoPicker;
    delete device.manipulate;
    device.storage.delete(original);
    device.storage.delete(rendered);
  });
  device.storage.set(original, 'temporary photo');
  device.photoCalls = [];
  device.photoPicker = { canceled: false, assets: [{ uri: original, width: 400, height: 300 }] };
  device.manipulate = (source) => {
    assert.equal(source, original);
    return {
      async renderAsync() {
        return { release: () => releases.push('image'), saveAsync: () => { encoding.resolve(); return encode.promise; } };
      },
      release: () => releases.push('context'),
    };
  };
  const cancel = new AbortController();
  const picking = pickReceiptFile('photos', undefined, cancel.signal);
  await encoding.promise;
  cancel.abort();
  assert.equal(await picking, null);
  await assert.rejects(pickReceiptFile('photos'), /still finishing/);
  await assert.rejects(pickReceiptFile('camera'), /still finishing/);
  device.storage.set(rendered, 'late JPEG');
  encode.resolve({ uri: rendered });
  await nextTurn();
  assert.deepEqual(releases, ['image', 'context']);
  assert.ok(!device.storage.has(original) && !device.storage.has(rendered));
});

test('a receipt validated after 29 seconds has a separate, cancellable thumbnail deadline', async (test) => {
  for (const cancelDuringPreview of [false, true]) {
    await test.test(cancelDuringPreview ? 'Cancel stops waiting for the thumbnail' : 'The thumbnail times out without losing the receipt', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const read = Promise.withResolvers();
      const preview = Promise.withResolvers();
      const original = root + 'ImagePicker/f30def12-a7a6-4b91-a954-efdd12345678.jpg';
      const rendered = root + 'ImageManipulator/f30def12-a7a6-4b91-a954-efdd12345679.jpg';
      const thumb = root + 'ImageManipulator/f30def12-a7a6-4b91-a954-efdd12345670.jpg';
      const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
      const releases = [];
      t.mock.method(File.prototype, 'bytes', function () {
        assert.equal(this.uri, rendered);
        return read.promise;
      });
      t.after(async () => {
        read.resolve(jpeg);
        preview.resolve({ uri: thumb });
        await nextTurn();
        delete device.photoCalls;
        delete device.photoPicker;
        delete device.manipulate;
        for (const uri of [original, rendered, thumb]) device.storage.delete(uri);
      });
      device.storage.set(original, 'temporary photo');
      device.photoCalls = [];
      device.photoPicker = { canceled: false, assets: [{ uri: original, width: 400, height: 300 }] };
      const image = { width: 400, height: 300, release: () => releases.push('image'),
        async saveAsync() { device.storage.set(rendered, jpeg); return { uri: rendered }; } };
      device.manipulate = (source) => source === original ? {
        async renderAsync() { return image; },
        release: () => releases.push('context'),
      } : {
        resize() {},
        async renderAsync() {
          return { release: () => releases.push('thumbnail'), saveAsync: () => preview.promise };
        },
        release: () => releases.push('thumbnail context'),
      };
      const cancel = new AbortController();
      const picking = pickReceiptFile('photos', undefined, cancel.signal);
      let settled = false;
      const markSettled = () => { settled = true; };
      void picking.then(markSettled, markSettled);

      await nextTurn();
      t.mock.timers.tick(29_000);
      assert.equal(settled, false);
      read.resolve(jpeg);
      await nextTurn();
      t.mock.timers.tick(1_999);
      await nextTurn();
      assert.equal(settled, false);

      if (cancelDuringPreview) {
        cancel.abort();
        assert.equal(await picking, null);
        t.mock.timers.tick(1);
        await nextTurn();
      } else {
        t.mock.timers.tick(1);
        const picked = await picking;
        assert.deepEqual(new Uint8Array(picked.file), jpeg);
        assert.equal(picked.thumbnail, undefined);
        assert.deepEqual(releases, ['context']);
        assert.ok(!device.storage.has(original) && !device.storage.has(rendered));
      }
      // Repeated selections can be used without allocating another native
      // preview until the late thumbnail releases its reference.
      device.storage.set(original, jpeg);
      const next = await pickReceiptFile('photos');
      assert.equal(next.thumbnail, undefined);
      assert.deepEqual(new Uint8Array(next.file), jpeg);
      assert.deepEqual(releases, ['context', 'image', 'context']);
      assert.ok(!device.storage.has(original) && !device.storage.has(rendered));
      releases.splice(1);
      device.storage.set(thumb, 'late thumbnail');
      preview.resolve({ uri: thumb, base64: 'late-preview' });
      await nextTurn();
      assert.deepEqual(releases.sort(), ['context', 'image', 'thumbnail', 'thumbnail context']);
      assert.ok(![original, rendered, thumb].some((uri) => device.storage.has(uri)));
      device.storage.set(original, jpeg);
      assert.equal((await pickReceiptFile('photos')).thumbnail, 'data:image/jpeg;base64,late-preview');
    });
  }
});

test('a canceled document read allows a new file while the old copy awaits cleanup', async (t) => {
  const read = Promise.withResolvers();
  const original = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.pdf';
  const replacement = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345679.pdf';
  const pdf = new TextEncoder().encode('%PDF-1.7\n');
  t.mock.method(File.prototype, 'bytes', function () {
    return this.uri === original ? read.promise : Promise.resolve(device.storage.get(this.uri));
  });
  t.after(async () => {
    read.resolve(pdf);
    await nextTurn();
    device.storage.delete(original);
    device.storage.delete(replacement);
  });
  choose(original, pdf, 'application/pdf', 'first.pdf');
  const cancel = new AbortController();
  const picking = pickReceiptFile('file', undefined, cancel.signal);
  await nextTurn();
  cancel.abort();
  assert.equal(await picking, null);
  assert.equal(device.storage.has(original), true);
  choose(replacement, pdf, 'application/pdf', 'second.pdf');
  assert.equal((await pickReceiptFile()).name, 'second.pdf');
  assert.equal(device.storage.has(replacement), false);
  read.resolve(pdf);
  await nextTurn();
  assert.equal(device.storage.has(original), false);
});

test('the camera never prompts when permission is blocked and rechecks on a later explicit attempt', async (t) => {
  t.after(() => {
    delete device.cameraStatus; delete device.photoCalls; delete device.photoPicker;
  });
  device.photoCalls = [];
  device.cameraStatus = { granted: false, canAskAgain: false };
  await assert.rejects(pickReceiptFile('camera'), { canAskAgain: false });
  assert.deepEqual(device.photoCalls, []);
  device.cameraStatus = { granted: true, canAskAgain: true };
  device.photoPicker = { canceled: true };
  assert.equal(await pickReceiptFile('camera', () => 'canceled'), null);
  assert.deepEqual(device.photoCalls, []);
  assert.equal(await pickReceiptFile('camera'), null);
  assert.deepEqual(device.photoCalls.map(([kind]) => kind), ['camera']);
});

test('the camera waits for access verification after permission and cancels stale or timed-out requests', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  t.after(() => {
    delete device.cameraPermissionReply; delete device.photoCalls; delete device.photoPicker;
  });
  device.photoPicker = { canceled: true };
  for (const next of ['ready', 'canceled', 'waiting']) {
    device.photoCalls = [];
    const permission = Promise.withResolvers();
    device.cameraPermissionReply = permission.promise;
    let state = 'ready';
    const picking = pickReceiptFile('camera', () => state);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(device.photoCalls, ['camera permission']);
    state = 'waiting';
    permission.resolve({ granted: true, canAskAgain: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(device.photoCalls, ['camera permission']);

    state = next;
    t.mock.timers.tick(next === 'waiting' ? 10_000 : 100);
    assert.equal(await picking, null);
    assert.deepEqual(device.photoCalls.slice(1).map(([kind]) => kind), next === 'ready' ? ['camera'] : []);
  }
});

test('an unexpected multiple-file picker response discards only the temporary copies', async () => {
  const first = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345678.csv';
  const second = root + 'DocumentPicker/f30def12-a7a6-4b91-a954-efdd12345679.csv';
  const original = 'file:///mock-device/documents/original.csv';
  for (const path of [first, second, original]) device.storage.set(path, 'date,amount');
  device.picker = { canceled: false, assets: [first, second, original].map((uri) => ({ uri, name: 'file.csv' })) };
  await assert.rejects(pickCsvFile(), /Choose one file/);
  assert.equal(device.storage.has(first), false);
  assert.equal(device.storage.has(second), false);
  assert.equal(device.storage.get(original), 'date,amount');
  device.storage.delete(original);
});

test('native handoff validates names, limits exposure to a single file, and cleans up after errors', async () => {
  assert.throws(() => shareOptions('mintea-../../secrets.json', 'application/json'));
  assert.throws(() => shareOptions('mintea-account.csv', 'application/json'));
  assert.throws(() => shareOptions('mintea-export.js', 'text/javascript'));
  for (const [name, mime] of [['mintea-accounts.csv', 'text/csv'],
    ['mintea-business-statement-USD-2026-01-01-to-2026-01-31.csv', 'text/csv'], ['mintea-archive.json', 'application/json'],
    ['mintea-bill-reminders-2026-01-05.ics', 'text/calendar']]) {
    await saveTextFile(name, 'sample', mime);
    assert.equal(device.shared.at(-1).content, 'sample');
    assert.equal(device.shared.at(-1).options.mimeType, mime);
    assert.equal(device.storage.size, 0);
  }
  device.failed = true;
  await assert.rejects(saveTextFile('mintea-accounts.csv', 'private'), /Check storage space/);
  assert.equal(device.storage.size, 0);
  device.failed = false;
  device.available = false;
  await assert.rejects(saveTextFile('mintea-accounts.csv', 'private'), /sharing availability/);
  assert.equal(device.storage.size, 0);
  device.available = true;
});

test('native bill request templates reach the share sheet as plain text and remove their temporary copies', async (t) => {
  assert.throws(() => shareOptions('cancellation-request.txt', 'text/plain'), /Invalid export filename/);
  assert.throws(() => shareOptions('mintea-../lower-price-request.txt', 'text/plain'), /Invalid export filename/);
  assert.throws(() => shareOptions('mintea-cancellation-request.csv', 'text/plain'), /Invalid export filename/);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    for (const platform of ['ios', 'android']) {
      device.platform.OS = platform;
      for (const [kind, filename] of [['cancel', 'mintea-cancellation-request.txt'], ['negotiate', 'mintea-lower-price-request.txt']]) {
        const content = assistedBillRequestFile(kind);
        assert.equal(await saveTextFile(filename, content, 'text/plain'), true);
        const shared = device.shared.at(-1);
        assert.ok(shared.uri.endsWith(`/${filename}`));
        assert.equal(shared.content, content);
        if (platform === 'android') {
          assert.equal(shared.channel, 'android');
          assert.equal(device.storage.get(shared.uri), content);
          t.mock.timers.tick(60_001);
        } else {
          assert.equal(shared.channel, 'expo');
          assert.equal(shared.options.mimeType, 'text/plain');
          assert.equal(shared.options.UTI, 'public.plain-text');
        }
        assert.equal(device.storage.size, 0);
      }
    }
  } finally {
    device.platform.OS = 'ios';
  }
});

test('native export validation runs after availability and before any private file is staged', async () => {
  const availability = Promise.withResolvers();
  device.availabilityGate = availability.promise;
  const count = device.shared.length;
  let checked = false;
  try {
    const pending = saveTextFile('mintea-accounts.csv', 'synthetic', 'text/csv', () => true, async () => {
      checked = true;
      assert.equal(device.storage.size, 0);
      throw new Error('Transactions changed. Prepare the export again.');
    });
    assert.equal(checked, false);
    availability.resolve(true);
    await assert.rejects(pending, /Prepare the export again/);
    assert.equal(checked, true);
    assert.equal(device.shared.length, count);
    assert.equal(device.storage.size, 0);
  } finally {
    delete device.availabilityGate;
  }
});

test('canceling or timing out native export verification releases sharing even when the read ignores abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const end of ['cancel', 'timeout']) {
    const original = new AbortController();
    const verifying = Promise.withResolvers();
    const late = Promise.withResolvers();
    const sharesBefore = device.shared.length;
    const waiting = saveTextFile('mintea-accounts.csv', 'stale', 'text/csv', () => true, (signal) => {
      verifying.resolve(signal);
      return late.promise;
    }, { signal: original.signal, timeoutMs: 30_000, onHandoff: () => assert.fail('Retired export handed off') });
    const signal = await verifying.promise;
    const stopped = assert.rejects(waiting, end === 'cancel' ? /export check ended/ : /took too long/);
    if (end === 'cancel') original.abort();
    else t.mock.timers.tick(30_000);
    await stopped;
    assert.equal(signal.aborted, true);
    assert.equal(device.shared.length, sharesBefore);
    assert.equal(device.storage.size, 0);

    const chooser = Promise.withResolvers();
    const handoff = Promise.withResolvers();
    const retry = new AbortController();
    device.shareGate = chooser.promise;
    try {
      const sharing = saveTextFile('mintea-accounts.csv', 'fresh', 'text/csv', () => true, async () => {}, {
        signal: retry.signal, timeoutMs: 30_000, onHandoff: handoff.resolve,
      });
      await handoff.promise;
      t.mock.timers.tick(60_000);
      late.resolve();
      assert.equal(device.shared.length, sharesBefore + 1);
      assert.equal(device.shared.at(-1).content, 'fresh');
      assert.equal(device.storage.size, 1);
      await assert.rejects(saveTextFile('mintea-accounts.csv', 'another'), /Close the current share sheet/);
      chooser.resolve();
      assert.equal(await sharing, true);
      assert.equal(device.storage.size, 0);
    } finally {
      delete device.shareGate;
    }
  }
});

test('a CSV handoff checks the caller and foreground again after sharing availability resolves', async () => {
  const shares = device.shared.length;
  try {
    for (const retired of ['route', 'app']) {
      let current = true;
      const availability = Promise.withResolvers();
      device.availabilityGate = availability.promise;
      const waiting = saveTextFile('mintea-accounts.csv', 'private', 'text/csv', () => current);
      if (retired === 'route') current = false;
      else device.appState.currentState = 'background';
      availability.resolve(true);
      const handedOff = await waiting;
      assert.equal(device.shared.length, shares);
      assert.equal(device.storage.size, 0);
      assert.equal(handedOff, false);
      device.appState.currentState = 'active';
    }
  } finally {
    delete device.availabilityGate;
    device.appState.currentState = 'active';
  }
});

test('a transient failed native check cannot skip verification and then present the file', async () => {
  const shares = device.shared.length;
  let checks = 0;
  const original = Object.getOwnPropertyDescriptor(device.appState, 'currentState');
  Object.defineProperty(device.appState, 'currentState', { get: () => ++checks === 2 ? 'inactive' : 'active' });
  let verified = 0;
  const verify = async () => { verified++; };
  try {
    assert.equal(await saveTextFile('mintea-accounts.csv', 'retired', 'text/csv', undefined, verify), false);
    assert.equal(device.shared.length, shares);
    assert.equal(device.storage.size, 0);
    assert.equal(verified, 0);
  } finally {
    Object.defineProperty(device.appState, 'currentState', original);
  }

  assert.equal(await saveTextFile('mintea-accounts.csv', 'fresh', 'text/csv', undefined, verify), true);
  assert.equal(verified, 1);
  assert.equal(device.shared.at(-1).content, 'fresh');
});

test('Android disables the sole-app shortcut on the system chooser and grants only the selected file for reading', () => {
  const module = new URL('../apps/mintea/modules/private-share/', import.meta.url);
  const read = path => readFileSync(new URL(path, module), 'utf8');
  const android = 'android/src/main/';
  const sources = android + 'java/expo/modules/privateexport/';
  const config = JSON.parse(read('expo-module.config.json'));
  assert.deepEqual(config.platforms, ['android']);
  assert.deepEqual(config.android.modules, ['expo.modules.privateexport.PrivateShareModule']);
  assert.doesNotMatch(read(android + 'AndroidManifest.xml'), /permission|queries|provider|activity/i);
  const bridge = read(sources + 'PrivateShareModule.kt');
  const chooser = read(sources + 'PrivateShare.kt');
  assert.match(bridge, /Name\("MinteaPrivateShare"\)/);
  assert.match(bridge, /Lifecycle\.State\.RESUMED/);
  const launch = /ActivityCompat\.startActivityForResult\(activity, PrivateShare\.chooser\(activity, folder, filename\), requestCode, null\)/;
  assert.match(bridge, launch);
  assert.doesNotMatch(bridge.replace(launch, '') + chooser, /startActivity|\.launch\(/);
  assert.match(chooser, /Intent\.createChooser\(send, [^)]+\)\s*\.putExtra\("android\.intent\.extra\.AUTO_LAUNCH_SINGLE_CHOICE", false\)/);
  assert.match(chooser, /FileProvider\.getUriForFile\(context, context\.packageName \+ "\.SharingFileProvider", file\)/);
  assert.match(chooser, /putExtra\(Intent\.EXTRA_STREAM, uri\)/);
  assert.match(chooser, /ClipData\.Item\(uri\)/);
  assert.match(chooser, /addFlags\(Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/);
  assert.doesNotMatch(bridge + chooser, /grantUriPermission|queryIntentActivities|packageManager|setPackage|FLAG_GRANT_(WRITE|PERSISTABLE|PREFIX)/);
  const formats = [...chooser.matchAll(/"(\w+)" -> "([^"]+)"/g)];
  assert.equal(formats.length, 7);
  for (const [, extension, mime] of formats) assert.equal(shareOptions('mintea-test.' + extension, mime).mimeType, mime);
});

test('the Android chooser waits for its own result across Activity replacement', () => {
  const sources = new URL('../apps/mintea/modules/private-share/android/src/main/java/expo/modules/privateexport/', import.meta.url);
  const bridge = readFileSync(new URL('PrivateShareModule.kt', sources), 'utf8');
  assert.match(bridge, /OnActivityResult\s*\{\s*_,\s*\(requestCode\)\s*->\s*requests\.returned\(requestCode\)/);
  assert.match(bridge, /requests\.present\s*\{ requestCode ->[^{}]*Lifecycle\.State\.RESUMED\)\s*ActivityCompat\.startActivityForResult/);
  assert.doesNotMatch(bridge, /RegisterActivityContracts|OnActivityEntersForeground|withTimeout|delay\(/);
});

test('all Android exports use the explicit chooser, including before the API 29 public constant', async (t) => {
  const original = { ...device.platform };
  t.after(() => Object.assign(device.platform, original));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  device.platform.OS = 'android';
  for (const api of [26, 28, 29, 36]) {
    device.platform.Version = api;
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 1);
    const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0);
    const report = Buffer.from(png).toString('base64');
    for (const [filename, content, save] of [
      ['mintea-accounts.csv', 'a', () => saveTextFile('mintea-accounts.csv', 'a')],
      ['mintea-archive.json', '{}', () => saveTextFile('mintea-archive.json', '{}', 'application/json')],
      ['mintea-reminders.ics', 'b', () => saveTextFile('mintea-reminders.ics', 'b', 'text/calendar')],
      ['mintea-cancellation-request.txt', 'c', () => saveTextFile('mintea-cancellation-request.txt', 'c', 'text/plain')],
      ['mintea-recorded-sales-2026.csv', 'd', () => saveInvestmentStatement('mintea-recorded-sales-2026.csv', 'd', () => true)],
      ['mintea-receipt-aabbccdd.pdf', pdf, () => saveReceiptFile('mintea-receipt-aabbccdd.pdf', new Blob([pdf]), 'application/pdf')],
      ['mintea-receipt-aabbccdd.jpg', jpeg, () => saveReceiptFile('mintea-receipt-aabbccdd.jpg', new Blob([jpeg]), 'image/jpeg')],
      ['mintea-receipt-aabbccdd.png', png, () => saveReceiptFile('mintea-receipt-aabbccdd.png', new Blob([png]), 'image/png')],
      ['mintea-report.png', report, () => saveReportImage('', { toDataURL: done => done(report) }, () => true)],
    ]) {
      const before = device.shared.length;
      await save();
      assert.equal(device.shared.length, before + 1);
      const sent = device.shared.at(-1);
      assert.equal(sent.channel, 'android');
      assert.match(sent.folder, /^\d+-[a-f0-9-]{36}$/);
      assert.equal(sent.filename, filename);
      assert.deepEqual(sent.content, content);
      t.mock.timers.tick(60_000);
      assert.equal(device.storage.size, 0);
    }
  }
});

test('Android rejects a missing or failing chooser without a fallback, file leak or stuck lock', async (t) => {
  const chooser = device.privateShare;
  const original = { ...device.platform };
  t.after(() => {
    device.privateShare = chooser;
    device.failed = false;
    Object.assign(device.platform, original);
  });
  Object.assign(device.platform, { OS: 'android', Version: 26 });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const before = device.shared.length;
  const staged = device.sequence;
  for (const missing of [null, {}]) {
    device.privateShare = missing;
    await assert.rejects(saveTextFile('mintea-accounts.csv', 'fictional'), /sharing availability/);
    assert.equal(device.shared.length, before);
    assert.equal(device.sequence, staged);
  }
  device.privateShare = chooser;
  device.failed = true;
  await assert.rejects(saveTextFile('mintea-accounts.csv', 'fictional'), /Check storage space/);
  assert.equal(device.shared.length, before + 1);
  assert.equal(device.shared.at(-1).channel, 'android');
  assert.equal(device.storage.size, 0);
  device.failed = false;
  assert.equal(await saveTextFile('mintea-accounts.csv', 'retry'), true);
  assert.equal(device.shared.at(-1).content, 'retry');
  t.mock.timers.tick(60_000);
});

test('Android cannot open a destination or stage bytes after verification loses access, focus or time', async (t) => {
  const original = { ...device.platform };
  t.after(() => {
    device.appState.currentState = 'active';
    Object.assign(device.platform, original);
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  Object.assign(device.platform, { OS: 'android', Version: 26 });
  const before = device.shared.length;
  const staged = device.sequence;
  for (const end of ['account', 'background', 'cancel', 'timeout']) {
    let current = true;
    const controller = new AbortController();
    const verifying = Promise.withResolvers();
    const late = Promise.withResolvers();
    const pending = saveTextFile('mintea-accounts.csv', 'fictional', 'text/csv', () => current, (signal) => {
      verifying.resolve(signal);
      return late.promise;
    }, { signal: controller.signal, timeoutMs: 30_000, onHandoff: () => assert.fail('Unexpected handoff') });
    const signal = await verifying.promise;
    assert.equal(device.storage.size, 0);
    if (end === 'cancel' || end === 'timeout') {
      const rejected = assert.rejects(pending, end === 'cancel' ? /export check ended/ : /took too long/);
      if (end === 'cancel') controller.abort();
      else t.mock.timers.tick(30_000);
      await rejected;
      assert.equal(signal.aborted, true);
      late.resolve();
      await nextTurn();
    } else {
      if (end === 'account') current = false;
      else device.appState.currentState = 'background';
      late.resolve();
      assert.equal(await pending, false);
      device.appState.currentState = 'active';
    }
    assert.equal(device.sequence, staged);
    assert.equal(device.shared.length, before);
    assert.equal(device.storage.size, 0);
  }
});

test('Android removes the staged copy after the read window following chooser dismissal', async (t) => {
  device.platform.OS = 'android';
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await saveTextFile('mintea-business-statement-USD-2026-01-01-to-2026-01-31.csv', 'contents');
  const { uri } = device.shared.at(-1);
  assert.equal(device.storage.get(uri), 'contents');
  t.mock.timers.tick(60_001);
  assert.equal(device.storage.has(uri), false);
  device.platform.OS = 'ios';
});

test('a long Android chooser session still gets its full handoff window when a second share opens', async (t) => {
  device.platform.OS = 'android';
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  let finish;
  device.shareGate = new Promise((resolve) => { finish = resolve; });
  const waiting = saveTextFile('mintea-accounts.csv', 'first');
  await new Promise((resolve) => setImmediate(resolve));
  const firstUri = device.shared.at(-1).uri;
  t.mock.timers.tick(90_000);
  finish();
  await waiting;
  device.shareGate = undefined;
  await saveTextFile('mintea-accounts.csv', 'second');
  const secondUri = device.shared.at(-1).uri;
  assert.equal(device.storage.get(firstUri), 'first');
  assert.equal(device.storage.get(secondUri), 'second');
  t.mock.timers.tick(60_000);
  assert.equal(device.storage.has(firstUri), false);
  assert.equal(device.storage.has(secondUri), false);
  device.platform.OS = 'ios';
});

test('relaunch schedules cleanup of younger abandoned exports without another share', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const recent = root + 'mintea-exports/980000-00000000-0000-4000-8000-000000000001';
  const stale = root + 'mintea-exports/900000-00000000-0000-4000-8000-000000000002';
  const unrelated = root + 'mintea-exports/900000-unrelated';
  device.directories.add(root + 'mintea-exports');
  for (const folder of [recent, stale, unrelated]) {
    device.directories.add(folder);
    device.storage.set(folder + '/mintea-accounts.csv', 'sample');
  }
  const restore = mockNativeModules();
  try {
    await import('../apps/mintea/lib/nativeFiles.ts?relaunch');
  } finally {
    restore();
  }
  assert.equal(device.directories.has(stale), false);
  assert.equal(device.directories.has(recent), true);
  t.mock.timers.tick(40_000);
  assert.equal(device.directories.has(recent), false);
  assert.equal(device.directories.has(unrelated), true);
  new Directory(unrelated).delete();
});

test('Android gives a completed handoff its remaining read window after process restart', async (t) => {
  device.platform.OS = 'android';
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const chooser = Promise.withResolvers();
  device.shareGate = chooser.promise;
  try {
    const sharing = saveTextFile('mintea-accounts.csv', 'account export');
    await new Promise((resolve) => setImmediate(resolve));
    const { uri } = device.shared.at(-1);
    t.mock.timers.tick(90_000);
    chooser.resolve();
    await sharing;

    // A new process has no scheduledRemoval set or old timers. It can only
    // recover the handoff time from the cache.
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_100_000 });
    const restore = mockNativeModules();
    try {
      await import('../apps/mintea/lib/nativeFiles.ts?android-process-restart');
    } finally {
      restore();
    }
    assert.equal(device.storage.get(uri), 'account export');
    t.mock.timers.tick(49_999);
    assert.equal(device.storage.get(uri), 'account export');
    t.mock.timers.tick(1);
    assert.equal(device.storage.has(uri), false);
  } finally {
    device.shareGate = undefined;
    device.platform.OS = 'ios';
  }
});
