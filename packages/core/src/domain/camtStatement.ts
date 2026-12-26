import { isManualAccountCurrency } from './manualAccounts';

type Element = {
  name: string;
  line: number;
  value: string;
  currency?: string;
  children: Element[];
};

const malformed = () => new Error('This CAMT.053 statement is incomplete or malformed. Download it again from your bank.');
const unsupported = () => new Error('Choose a CAMT.053.001.08 or .10 statement for one bank account. Only booked entries without reversals or batches are supported.');
const multiple = () => new Error('This file contains more than one statement or account. Export one account at a time.');
const tooMany = () => new Error('This statement has too many transactions. Export a shorter date range.');
const wrongCurrency = () => new Error('This CAMT.053 statement uses mixed or unsupported currencies. Choose an export in one supported currency.');
const noDescription = () => new Error('A CAMT.053 entry has no usable transaction description. Export a statement with payee names or transaction descriptions.');

const namespacePattern = /^urn:iso:std:iso:20022:tech:xsd:camt\.053\.001\.(?:08|10)$/;
const schemaInstance = 'http://www.w3.org/2001/XMLSchema-instance';
const xmlWhitespace = /^[\t\r\n ]*$/;
const xmlNonWhitespace = /[^\t\r\n ]/;
const invalidXmlCharacter = /[^\t\r\n\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]|\uFFFD/u;
const xmlDeclaration = /^<\?xml[\t\r\n ]+version[\t\r\n ]*=[\t\r\n ]*(['"])1\.0\1(?:[\t\r\n ]+encoding[\t\r\n ]*=[\t\r\n ]*(['"])[Uu][Tt][Ff]-8\2)?(?:[\t\r\n ]+standalone[\t\r\n ]*=[\t\r\n ]*(['"])(?:yes|no)\3)?[\t\r\n ]*\?>/;
const qualifiedName = '[A-Za-z_][A-Za-z0-9._-]*(?::[A-Za-z_][A-Za-z0-9._-]*)?';
const startTag = new RegExp(`^<(${qualifiedName})(?=[\\t\\r\\n />])`);
const endTag = new RegExp(`^</(${qualifiedName})[\\t\\r\\n ]*>$`);
const attribute = new RegExp(`[\\t\\r\\n ]+(${qualifiedName})[\\t\\r\\n ]*=[\\t\\r\\n ]*(?:"([^"<]*)"|'([^'<]*)')`, 'y');
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(value: string) {
  return value.replace(/&(?:(amp|lt|gt|quot|apos);|#(\d+);|#x([0-9a-fA-F]+);)?/g, (_match, entity, decimal, hex) => {
    if (entity) return entities[entity]!;
    if (decimal || hex) {
      const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
      if (code <= 0x10ffff) {
        const character = String.fromCodePoint(code);
        if (!invalidXmlCharacter.test(character)) return character;
      }
    }
    throw malformed();
  });
}

function readAttributes(tag: string, start: number) {
  const attributes = new Map<string, string>();
  let cursor = start;
  attribute.lastIndex = cursor;
  for (let match = attribute.exec(tag); match; match = attribute.exec(tag)) {
    const name = match[1]!;
    if (attributes.has(name)) throw malformed();
    attributes.set(name, decodeXml((match[2] ?? match[3]!).replace(/[\t\n\r]/g, ' ')));
    cursor = attribute.lastIndex;
  }
  const ending = /^[\t\r\n ]*(\/?)>$/.exec(tag.slice(cursor));
  if (!ending) throw malformed();
  return { attributes, empty: ending[1] === '/' };
}

type OpenElement = { tag: string; node: Element };

function readDocument(text: string, rowLimit: number) {
  if (text.length > 10 * 1024 * 1024 || invalidXmlCharacter.test(text)) throw malformed();
  if (!Number.isSafeInteger(rowLimit) || rowLimit < 0) throw tooMany();

  let cursor = 0;
  let line = 1;
  let elementCount = 0;
  let entryCount = 0;
  let root: Element | undefined;
  let prefix = '';
  const elementLimit = Math.min(160 * rowLimit + 2048, 500_000);
  const stack: OpenElement[] = [];

  function advance(end: number) {
    while (cursor < end) {
      const char = text.charCodeAt(cursor++);
      if (char === 10 || (char === 13 && text.charCodeAt(cursor) !== 10)) line++;
    }
  }

  const declaration = xmlDeclaration.exec(text);
  if (declaration) advance(declaration[0].length);

  while (cursor < text.length) {
    const parent = stack.at(-1)?.node;
    if (text[cursor] !== '<') {
      const next = text.indexOf('<', cursor);
      const end = next === -1 ? text.length : next;
      const raw = text.slice(cursor, end);
      if (raw.includes(']]>')) throw malformed();
      if (!parent || parent.children.length) {
        if (!xmlWhitespace.test(raw)) throw malformed();
      } else if (!xmlWhitespace.test(raw) || parent.value) {
        if (parent.value.length + raw.length > 65536) throw malformed();
        parent.value += decodeXml(raw);
      }
      advance(end);
      continue;
    }
    if (text.startsWith('<!--', cursor)) {
      const end = text.indexOf('--', cursor + 4);
      if (end < 0 || text[end + 2] !== '>') throw malformed();
      advance(end + 3);
      continue;
    }

    // No general declarations, processing instructions, DTDs or CDATA are needed.
    const end = text.indexOf('>', cursor + 1);
    if (end < 0 || end - cursor > 2048) throw malformed();
    const tag = text.slice(cursor, end + 1);
    if (tag.startsWith('</')) {
      const closing = endTag.exec(tag);
      if (!closing || closing[1] !== stack.pop()?.tag) throw malformed();
      advance(end + 1);
      continue;
    }

    const opening = startTag.exec(tag);
    if (!opening || ++elementCount > elementLimit || stack.length >= 32) throw malformed();
    const name = opening[1]!;
    const { attributes, empty } = readAttributes(tag, opening[0].length);
    if (!parent) {
      if (root) throw malformed();
      prefix = name.includes(':') ? name.slice(0, name.indexOf(':') + 1) : '';
      const declarationName = prefix ? `xmlns:${prefix.slice(0, -1)}` : 'xmlns';
      const namespace = attributes.get(declarationName) ?? '';
      if (name !== `${prefix}Document` || !namespacePattern.test(namespace) || /^(?:xml|xmlns|xsi):$/.test(prefix)) throw unsupported();
      const xsi = attributes.get('xmlns:xsi');
      if (xsi !== undefined && xsi !== schemaInstance) throw malformed();
      for (const key of attributes.keys()) {
        if (key !== declarationName && key !== 'xmlns:xsi' && !(key === 'xsi:schemaLocation' && xsi)) throw malformed();
      }
      const hint = attributes.get('xsi:schemaLocation')?.trim().split(/[\t\r\n ]+/);
      // The schema hint is inert and never fetched.
      if (hint && (hint.length !== 2 || hint[0] !== namespace)) throw malformed();
    } else {
      if (!name.startsWith(prefix) || name.slice(prefix.length).includes(':') || !xmlWhitespace.test(parent.value)) throw malformed();
      if (attributes.size && (attributes.size !== 1 || !attributes.has('Ccy') || !name.endsWith('Amt'))) throw malformed();
    }

    const localName = name.slice(prefix.length);
    if (localName === 'Ntry' && ++entryCount > rowLimit) throw tooMany();
    const element: Element = { name: localName, line, value: '', currency: attributes.get('Ccy'), children: [] };
    if (parent) parent.children.push(element);
    else root = element;
    if (!empty) stack.push({ tag: name, node: element });
    advance(end + 1);
  }

  if (!root || stack.length) throw malformed();
  return root;
}

function child(parent: Element, name: string) {
  const matches = parent.children.filter((element) => element.name === name);
  if (matches.length > 1) throw malformed();
  return matches[0];
}

function requiredChild(parent: Element, name: string) {
  const element = child(parent, name);
  if (!element) throw malformed();
  return element;
}

function value(element: Element) {
  if (element.children.length) throw malformed();
  const start = element.value.search(xmlNonWhitespace);
  if (start === -1) return '';
  let end = element.value.length;
  while (!xmlNonWhitespace.test(element.value[end - 1]!)) end--;
  return element.value.slice(start, end);
}

function field(parent: Element, name: string) {
  const element = child(parent, name);
  return element === undefined ? '' : value(element);
}

function checkChildren(parent: Element, allowed: string, repeated = '') {
  if (!xmlWhitespace.test(parent.value)) throw malformed();
  const options = new Set(allowed.split(' '));
  const repeatable = new Set(repeated.split(' '));
  const seen = new Set<string>();
  for (const element of parent.children) {
    if (!options.has(element.name)) throw unsupported();
    if (!repeatable.has(element.name) && seen.has(element.name)) throw malformed();
    seen.add(element.name);
  }
}

const structuralParents: Record<string, string> = {
  BkToCstmrStmt: 'Document',
  Stmt: 'BkToCstmrStmt',
  Acct: 'Stmt',
  Ntry: 'Stmt',
  NtryDtls: 'Ntry',
  TxDtls: 'NtryDtls',
};

function checkCurrencyAndStructure(element: Element, currency: string, parent?: Element) {
  if (Object.hasOwn(structuralParents, element.name) && structuralParents[element.name] !== parent?.name) throw malformed();
  if (['Btch', 'CcyXchg', 'CntrValAmt', 'SplmtryData'].includes(element.name)) throw unsupported();
  if (element.currency !== undefined && (element.currency !== currency || element.children.length)) throw wrongCurrency();
  if (['Ccy', 'SrcCcy', 'TrgtCcy', 'UnitCcy'].includes(element.name) && value(element) !== currency) throw wrongCurrency();
  for (const node of element.children) checkCurrencyAndStructure(node, currency, element);
}

function isoDate(text: string, dateTime: boolean) {
  const date = text.slice(0, 10);
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) throw malformed();
  const parsed = new Date(date);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw malformed();
  if (dateTime) {
    const time = /^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,12})?(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)?$/.exec(text.slice(10));
    if (!time) throw malformed();
  } else if (text !== date) {
    throw malformed();
  }
  return date;
}

function entryDate(element: Element) {
  checkChildren(element, 'Dt DtTm');
  if (element.children.length !== 1) throw malformed();
  const date = element.children[0]!;
  return isoDate(value(date), date.name === 'DtTm');
}

function verifyPagination(pagination: Element | undefined) {
  if (!pagination) return;
  checkChildren(pagination, 'PgNb LastPgInd');
  if (field(pagination, 'PgNb') !== '1' || !['true', '1'].includes(field(pagination, 'LastPgInd'))) throw unsupported();
}

function decimalCents(element: Element) {
  const match = /^(\d{1,18})(?:\.(\d{1,2})0{0,3})?$/.exec(value(element));
  if (!match) throw malformed();
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

function readAmount(element: Element, currency: string) {
  if (element.currency !== currency) throw wrongCurrency();
  const cents = decimalCents(element);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw malformed();
  return cents;
}

type Totals = { count: number; cents: bigint };

// The summary is optional. A supplied count or sum must describe all booked
// entries in this file, including rows the ledger might later mark as duplicates.
function checkSummary(statement: Element, debit: Totals, credit: Totals) {
  const summary = child(statement, 'TxsSummry');
  if (!summary) return;
  const mismatch = () => new Error('The CAMT.053 totals do not match the transactions. Export a complete statement and try again.');
  function checkTotal(group: Element | undefined, total: Totals) {
    if (!group) return;
    const count = child(group, 'NbOfNtries');
    const sum = child(group, 'Sum');
    if (count && (!/^\d{1,15}$/.test(value(count)) || Number(value(count)) !== total.count)) throw mismatch();
    if (sum && decimalCents(sum) !== total.cents) throw mismatch();
  }
  const all = child(summary, 'TtlNtries');
  checkTotal(all, { count: debit.count + credit.count, cents: debit.cents + credit.cents });
  checkTotal(child(summary, 'TtlCdtNtries'), credit);
  checkTotal(child(summary, 'TtlDbtNtries'), debit);
  const net = all && child(all, 'TtlNetNtry');
  if (net) {
    const amount = decimalCents(requiredChild(net, 'Amt'));
    const sign = field(net, 'CdtDbtInd');
    if ((sign !== 'DBIT' && sign !== 'CRDT') || (sign === 'DBIT' ? -amount : amount) !== credit.cents - debit.cents) {
      throw mismatch();
    }
  }
}

// Only opening and closing *booked* balances describe the posted ledger.
// Available, interim, subtyped and multi-period balances can have different
// cutoffs. Never use these amounts to change the destination's balance.
function checkBookedBalances(statement: Element, currency: string, rows: string[][], delta: bigint) {
  const opening: Element[] = [];
  const closing: Element[] = [];
  for (const balance of statement.children) {
    if (balance.name !== 'Bal') continue;
    const type = child(balance, 'Tp');
    if (!type || child(type, 'SubTp')) continue;
    const code = child(type, 'CdOrPrtry');
    const kind = code && field(code, 'Cd');
    if (kind === 'OPBD') opening.push(balance);
    if (kind === 'CLBD') closing.push(balance);
  }
  if (opening.length !== 1 || closing.length !== 1) return;
  function booked(balance: Element) {
    const direction = field(balance, 'CdtDbtInd');
    if (direction !== 'DBIT' && direction !== 'CRDT') throw malformed();
    const amount = readAmount(requiredChild(balance, 'Amt'), currency);
    return { date: entryDate(requiredChild(balance, 'Dt')), cents: direction === 'DBIT' ? -amount : amount };
  }
  const start = booked(opening[0]!);
  const end = booked(closing[0]!);
  if (start.date > end.date || rows.some(([date], i) => i > 0 && (date! < start.date || date! > end.date)) ||
      end.cents - start.cents !== delta) {
    throw new Error('The CAMT.053 booked balances do not match the transactions. Export a complete statement and try again.');
  }
}

function checkAmountDetails(parent: Element, currency: string, cents: bigint) {
  const details = child(parent, 'AmtDtls');
  if (!details) return;
  checkChildren(details, 'InstdAmt TxAmt');
  if (!details.children.length) throw malformed();
  for (const amount of details.children) {
    checkChildren(amount, 'Amt');
    if (readAmount(requiredChild(amount, 'Amt'), currency) !== cents) throw unsupported();
  }
}

function verifyAccount(account: Element) {
  checkChildren(account, 'Id Tp Ccy Nm Prxy Svcr');

  const id = requiredChild(account, 'Id');
  checkChildren(id, 'IBAN Othr');
  if (id.children.length !== 1) throw malformed();
  const iban = child(id, 'IBAN');
  if (iban) {
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{1,30}$/.test(value(iban))) throw malformed();
  } else {
    const other = requiredChild(id, 'Othr');
    checkChildren(other, 'Id SchmeNm Issr');
    const identifier = value(requiredChild(other, 'Id'));
    if (!identifier || identifier.length > 35) throw malformed();
  }
  const type = child(account, 'Tp');
  if (type) {
    checkChildren(type, 'Cd Prtry');
    if (type.children.length !== 1 || !['CACC', 'SVGS'].includes(field(type, 'Cd'))) throw unsupported();
  }
}

const identifierSeparators = /[^\p{L}\p{N}]+/gu;
const foldIdentifier = (text: string) => text.normalize('NFKC').toLowerCase();
const identifierKey = (text: string) => foldIdentifier(text).replace(identifierSeparators, '');

function privateIdentifiers(element: Element, insidePrivateField = false, keys = new Set<string>(), references = new Set<string>()) {
  const reference = /(?:Id|Ref)$/.test(element.name);
  const privateField = insidePrivateField || reference ||
    ['IBAN', 'Othr', 'Refs', 'PstlAdr', 'Svcr', 'DbtrAcct', 'CdtrAcct', 'RltdAgts', 'Prxy'].includes(element.name);
  // A country code in a postal address is shared by many ordinary names
  // (for instance, a German address and a merchant containing "de").
  if (!element.children.length && privateField && element.value.length <= 512 &&
      !['Ctry', 'CtryOfRes', 'Ccy', 'Cd'].includes(element.name)) {
    const key = identifierKey(element.value);
    if (key) {
      keys.add(key);
      if (reference) references.add(key);
    }
  }
  for (const node of element.children) privateIdentifiers(node, privateField, keys, references);
  return { keys, references };
}

// An identifier from one entry may be copied into another entry's label.
// Index the whole statement once. Dropping longer keys with a known prefix
// lets us find a match using one binary search per character of a narration,
// instead of scanning every transaction reference for every row.
function narrationFilter({ keys, references }: ReturnType<typeof privateIdentifiers>) {
  const embedded: string[] = [];
  for (const key of [...keys].sort()) {
    // A single digit is sensitive even when adjacent to letters. Numeric
    // references use complete digit runs below, so a short prefix cannot
    // hide a longer mixed identifier or match an unrelated larger number.
    if (key.length < 2 || /^\p{Nd}+$/u.test(key)) continue;
    // Short address fragments and initials are common in ordinary names.
    // Keep actual bank identifiers and mixed references in the index.
    if (key.length < 4 && !references.has(key) && !/\p{Nd}/u.test(key)) continue;
    const previous = embedded.at(-1);
    if (!previous || !key.startsWith(previous)) embedded.push(key);
  }
  const hasNumericReference = (text: string) => text.match(/\p{Nd}+/gu)?.some((run) => keys.has(run));
  return (text: string) => {
    const words = foldIdentifier(text).split(identifierSeparators);
    const normalized = words.join('');
    // Digits can touch letters or be split by punctuation in a bank memo.
    // Compare entire runs so a reference such as 07 does not match 107.
    if (keys.has(normalized) || hasNumericReference(normalized)) return true;
    for (const word of words) {
      if (keys.has(word) || hasNumericReference(word)) return true;
    }
    for (let start = 0; start <= normalized.length - 2; start++) {
      const suffix = normalized.slice(start);
      let lo = 0;
      let hi = embedded.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (embedded[mid]! <= suffix) lo = mid + 1;
        else hi = mid;
      }
      if (lo && suffix.startsWith(embedded[lo - 1]!)) return true;
    }
    return false;
  };
}

type HasIdentifier = ReturnType<typeof narrationFilter>;

function safeNarration(raw: string, hasIdentifier: HasIdentifier) {
  if (raw.length > 512) return '';
  const text = raw.replace(/\s+/gu, ' ').trim();
  if (!text || !/^[\p{L}\p{M}\p{Nd} .,'’&()\p{Pd}]+$/u.test(text) ||
      (text.match(/\p{Nd}/gu)?.length ?? 0) > 3 ||
      /\b(?:IBAN|SWIFT|BIC|routing|account|acct|reference|ref|sort code|transaction id|payment id|trace number|mandate|SSN)\b/i.test(text)) return '';
  const candidate = identifierKey(text);
  if (!/\p{L}/u.test(candidate) || /^(?:na|none|notprovided|nonref|unknown|credit|debit)$/.test(candidate)) return '';
  return hasIdentifier(text) ? '' : text;
}

function entryDescription(entry: Element, detail: Element | undefined, direction: string, hasIdentifier: HasIdentifier) {
  const related = detail && child(detail, 'RltdPties');
  const counterparty = related && child(related, direction === 'DBIT' ? 'Cdtr' : 'Dbtr');
  const party = counterparty && child(counterparty, 'Pty');
  if (party && counterparty && child(counterparty, 'Nm')) throw malformed();
  const named = party ?? counterparty;
  // Keep a structured merchant name usable without copying its branch code.
  // Do not apply this transformation to free-form notes or reference fields.
  const merchant = named ? field(named, 'Nm')
    .replace(/\s+(?:(?:store|branch|location)\s*#?\s*|#)\d{1,6}$/iu, '')
    .replace(/(\p{L})\s*\*\s*(?=\p{L})/gu, '$1 ') : '';
  // Only the label shown in the review can leave the device. An otherwise
  // usable memo is a fallback, never a hidden second description.
  const description = [merchant, detail ? field(detail, 'AddtlTxInf') : '', field(entry, 'AddtlNtryInf')]
    .map((text) => safeNarration(text, hasIdentifier)).find(Boolean);
  if (!description) throw noDescription();
  return description;
}

/** Convert one booked CAMT.053.001.08 or .10 bank statement to the ledger import grid. */
export function parseCamtStatement(text: string, rowLimit: number) {
  const root = readDocument(text.replace(/^\uFEFF/, ''), rowLimit);
  checkChildren(root, 'BkToCstmrStmt');
  const message = requiredChild(root, 'BkToCstmrStmt');
  checkChildren(message, 'GrpHdr Stmt', 'Stmt');
  const header = child(message, 'GrpHdr');
  if (header) verifyPagination(child(header, 'MsgPgntn'));
  const statements = message.children.filter(({ name }) => name === 'Stmt');
  if (statements.length > 1) throw multiple();
  const statement = requiredChild(message, 'Stmt');
  checkChildren(statement, 'Id StmtPgntn ElctrncSeqNb RptgSeq LglSeqNb CreDtTm FrToDt CpyDplctInd RptgSrc Acct RltdAcct Intrst Bal TxsSummry Ntry AddtlStmtInf', 'Acct Intrst Bal Ntry');
  if (statement.children.filter(({ name }) => name === 'Acct').length > 1 || child(statement, 'RltdAcct')) throw multiple();
  if (child(statement, 'CpyDplctInd')) throw unsupported();
  verifyPagination(child(statement, 'StmtPgntn'));
  const account = requiredChild(statement, 'Acct');
  verifyAccount(account);
  const entries = statement.children.filter(({ name }) => name === 'Ntry');
  if (!entries.length) throw new Error('There are no posted transactions in this statement. Export a date range with activity.');

  const accountCurrency = child(account, 'Ccy');
  const currency = accountCurrency ? value(accountCurrency) : requiredChild(entries[0]!, 'Amt').currency ?? '';
  if (!isManualAccountCurrency(currency)) throw wrongCurrency();
  checkCurrencyAndStructure(root, currency);
  const accountKeys = privateIdentifiers(root);
  const accountName = identifierKey(field(account, 'Nm'));
  if (accountName) accountKeys.keys.add(accountName);
  const hasIdentifier = narrationFilter(accountKeys);

  const totals = { DBIT: { count: 0, cents: 0n }, CRDT: { count: 0, cents: 0n } };
  const entryIds = new Set<string>();
  const servicerIds = new Set<string>();
  const grid = [['Date', 'Description', 'Amount', 'Currency']];
  const lines = [1];
  for (const entry of entries) {
    checkChildren(entry, 'NtryRef Amt CdtDbtInd RvslInd Sts BookgDt ValDt AcctSvcrRef Avlbty BkTxCd ComssnWvrInd AddtlInfInd AmtDtls Chrgs TechInptSrc Intrst CardTx NtryDtls AddtlNtryInf', 'Avlbty NtryDtls');
    const entryStatus = requiredChild(entry, 'Sts');
    checkChildren(entryStatus, 'Cd Prtry');
    if (entryStatus.children.length !== 1 || field(entryStatus, 'Cd') !== 'BOOK') throw unsupported();
    const reversal = child(entry, 'RvslInd');
    if (reversal && !['false', '0'].includes(value(reversal))) throw unsupported();
    const direction = field(entry, 'CdtDbtInd');
    if (direction !== 'DBIT' && direction !== 'CRDT') throw malformed();
    const cents = readAmount(requiredChild(entry, 'Amt'), currency);
    if (cents === 0n) throw malformed();
    totals[direction].count++;
    totals[direction].cents += cents;
    const date = entryDate(requiredChild(entry, 'BookgDt'));
    const valuation = child(entry, 'ValDt');
    if (valuation) entryDate(valuation);
    checkAmountDetails(entry, currency, cents);

    const detailGroups = entry.children.filter(({ name }) => name === 'NtryDtls');
    if (detailGroups.length > 1) throw unsupported();
    const [details] = detailGroups;
    let detail: Element | undefined;
    if (details) {
      checkChildren(details, 'TxDtls', 'TxDtls');
      if (details.children.length !== 1) throw unsupported();
      detail = details.children[0]!;
      checkChildren(detail, 'Refs Amt CdtDbtInd AmtDtls Avlbty BkTxCd Chrgs Intrst RltdPties RltdAgts LclInstrm Purp RltdRmtInf RmtInf RltdDts RltdPric RltdQties FinInstrmId Tax RtrInf CorpAct CshDpst CardTx AddtlTxInf', 'Avlbty RltdRmtInf');
      if (child(detail, 'RtrInf') || child(detail, 'FinInstrmId') || child(detail, 'CorpAct')) throw unsupported();
      const detailAmount = child(detail, 'Amt');
      const detailDirection = child(detail, 'CdtDbtInd');
      if ((detailAmount && readAmount(detailAmount, currency) !== cents) ||
          (detailDirection && value(detailDirection) !== direction)) throw unsupported();
      checkAmountDetails(detail, currency, cents);
    }
    const detailRefs = detail && child(detail, 'Refs');
    // The entry number and account servicer reference have separate issuers.
    // A servicer may repeat the same reference in the nested transaction.
    for (const [seen, fields] of [
      [entryIds, [child(entry, 'NtryRef')]],
      [servicerIds, [child(entry, 'AcctSvcrRef'), detailRefs && child(detailRefs, 'AcctSvcrRef')]],
    ] as const) {
      const values = new Set(fields.flatMap((ref) => ref ? [value(ref)] : []));
      for (const reference of values) {
        if (!reference || reference.length > 35 || seen.has(reference)) throw malformed();
        seen.add(reference);
      }
    }

    const description = entryDescription(entry, detail, direction, hasIdentifier);
    const amount = `${direction === 'DBIT' ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
    grid.push([date, description, amount, currency]);
    lines.push(Math.max(entry.line, lines.at(-1)! + 1));
  }
  checkSummary(statement, totals.DBIT, totals.CRDT);
  checkBookedBalances(statement, currency, grid, totals.CRDT.cents - totals.DBIT.cents);
  return { grid, lines, currency, accountType: 'bank' } as const;
}
