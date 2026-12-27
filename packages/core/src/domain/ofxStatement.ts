type Element = { name: string; line: number; value: string; children: Element[] };

const malformed = () => new Error('This OFX, QFX or QBO statement is incomplete or malformed. Download it again from your bank.');
const unsupported = () => new Error('Choose one posted bank or credit card statement. Investment, pending and correction files are unsupported.');
const multiple = () => new Error('This file contains more than one statement. Export one account at a time.');
const tooMany = () => new Error('This statement has too many transactions. Export a shorter date range.');

const aggregates = new Set([
  'OFX', 'SIGNONMSGSRSV1', 'SONRS', 'STATUS', 'FI',
  'BANKMSGSRSV1', 'STMTTRNRS', 'STMTRS', 'BANKACCTFROM',
  'CREDITCARDMSGSRSV1', 'CCSTMTTRNRS', 'CCSTMTRS', 'CCACCTFROM',
  'BANKTRANLIST', 'STMTTRN', 'LEDGERBAL', 'AVAILBAL', 'CURRENCY', 'ORIGCURRENCY',
  'PAYEE', 'BANKACCTTO', 'CCACCTTO',
]);
const singleStatementTags: Record<string, string> = {
  STMTRS: 'statement', CCSTMTRS: 'statement', BANKACCTFROM: 'source', CCACCTFROM: 'source', BANKTRANLIST: 'transactions',
};

const maximumPrologLength = 4096;
const maximumTagLength = 64;

function xmlCommentEnd(text: string, start: number) {
  const end = text.indexOf('--', start + 4);
  if (end < 0 || text[end + 2] !== '>') throw malformed();
  return end + 3;
}

function documentStart(text: string) {
  const prolog = text.slice(0, maximumPrologLength);
  let index = prolog.length - prolog.trimStart().length;
  if (/^OFXHEADER\s*:\s*100\b/i.test(prolog.slice(index))) {
    const root = /<OFX\s*>/i.exec(text);
    if (!root || root.index > maximumPrologLength) throw malformed();
    const fields = new Map<string, string>();
    for (const line of text.slice(0, root.index).trim().split(/\r\n?|\n/)) {
      if (!line.trim()) continue;
      const match = /^([A-Z]+):\s*([A-Z0-9._-]+)\s*$/i.exec(line);
      if (!match || fields.has(match[1]!.toUpperCase())) throw malformed();
      fields.set(match[1]!.toUpperCase(), match[2]!.toUpperCase());
    }
    if (fields.get('DATA') !== 'OFXSGML' || !/^1\d\d$/.test(fields.get('VERSION') ?? '') ||
        ['SECURITY', 'COMPRESSION'].some((field) => fields.has(field) && fields.get(field) !== 'NONE')) throw unsupported();
    return { index: root.index, sgml: true };
  }

  function skipCommentsAndWhitespace() {
    while (index < prolog.length) {
      if (/\s/.test(prolog[index]!)) index++;
      else if (prolog.startsWith('<!--', index)) index = xmlCommentEnd(prolog, index);
      else break;
    }
  }

  // The only recognized declarations are the XML and OFX headers.
  const xml = /^<\?xml\s+version\s*=\s*(['"])1\.[01]\1(?:\s+encoding\s*=\s*(['"])[A-Za-z0-9._-]+\2)?(?:\s+standalone\s*=\s*(['"])(?:yes|no)\3)?\s*\?>/i.exec(prolog.slice(index));
  index += xml?.[0].length ?? 0;
  skipCommentsAndWhitespace();
  const ofx = /^<\?OFX\s+(?:[A-Z]+\s*=\s*(?:"[A-Za-z0-9._-]+"|'[A-Za-z0-9._-]+')\s*)+\?>/i.exec(prolog.slice(index))?.[0];
  if (ofx) {
    if (!/\bOFXHEADER\s*=\s*['"]200['"]/i.test(ofx) || !/\bVERSION\s*=\s*['"]2\d\d['"]/i.test(ofx) ||
        (/\bSECURITY\s*=/i.test(ofx) && !/\bSECURITY\s*=\s*['"]NONE['"]/i.test(ofx))) throw unsupported();
    index += ofx.length;
    skipCommentsAndWhitespace();
  }
  if (!/^<OFX\s*>/.test(text.slice(index, index + maximumTagLength + 1))) throw malformed();
  return { index, sgml: false };
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function content(value: string, sgml: boolean) {
  // Legacy files may contain bare ampersands. XML accepts only predefined
  // entities and valid character references. Decoded text is never tokenized.
  if (!sgml && /&(?![a-zA-Z]+;|#\d+;|#x[0-9a-f]+;)/i.test(value)) throw malformed();
  return value.replace(/&([a-zA-Z]+|#\d+|#x[0-9a-f]+);/gi, (match, key: string) => {
    if (Object.hasOwn(entities, key)) return entities[key]!;
    if (key.startsWith('#')) {
      const hex = key[1]?.toLowerCase() === 'x';
      const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff))) {
        return String.fromCodePoint(code);
      }
    }
    if (sgml && !key.startsWith('#')) return match;
    throw malformed();
  });
}

function readDocument(text: string, rowLimit: number) {
  if (text.length > 10 * 1024 * 1024 || /[\x00-\x08\x0b\x0c\x0e-\x1f\uFFFD]/.test(text)) throw malformed();
  const { index, sgml } = documentStart(text);
  const stack: Element[] = [];
  let root: Element | undefined;
  let cursor = 0;
  let line = 1;
  let elements = 0;
  let transactions = 0;
  const seenStatementTags = new Set<string>();
  function advance(end: number) {
    while (cursor < end) {
      const next = text.charCodeAt(cursor++);
      if (next === 10 || (next === 13 && text.charCodeAt(cursor) !== 10)) line++;
    }
  }
  function readText(node: Element | undefined) {
    let value = '';
    for (;;) {
      const nextTag = text.indexOf('<', cursor);
      const end = nextTag === -1 ? text.length : nextTag;
      const segment = text.slice(cursor, end);
      if (segment.trim()) {
        if (!node || node.children.length || node.value || (sgml && aggregates.has(node.name))) throw malformed();
        // Decode each segment separately. A comment cannot join a broken
        // entity or turn the decoded characters into XML.
        value += content(segment, sgml);
      } else value += segment;
      advance(end);
      if (sgml || !text.startsWith('<!--', cursor)) return value.trim();
      advance(xmlCommentEnd(text, cursor));
    }
  }
  advance(index);
  while (cursor < text.length) {
    const node = stack.at(-1);
    const value = readText(node);
    if (node && value) node.value = value;
    if (cursor === text.length) break;

    const nameEnd = text.indexOf('>', cursor + 1);
    if (nameEnd < 0 || nameEnd - cursor > maximumTagLength) throw malformed();
    const tag = /^<(\/?)([A-Za-z][A-Za-z0-9._-]*)(\s*\/?)\s*>$/.exec(text.slice(cursor, nameEnd + 1));
    if (!tag) throw malformed();
    const [, closing, rawName, suffix] = tag;
    const name = rawName!.toUpperCase();
    if (!sgml && rawName !== name) throw malformed();
    if (name.startsWith('INVSTMT') || name === 'BANKTRANLISTP' || name === 'STMTTRNP') throw unsupported();
    const empty = suffix!.includes('/');
    const tagLine = line;
    advance(nameEnd + 1);
    if (sgml && node && !aggregates.has(node.name) && (!closing || node.name !== name)) stack.pop();
    if (closing) {
      if (empty || stack.pop()?.name !== name) throw malformed();
      continue;
    }
    if (++elements > 32 * rowLimit + 512 || stack.length >= 20) throw malformed();
    if (name === 'STMTTRN' && ++transactions > rowLimit) throw tooMany();
    if (Object.hasOwn(singleStatementTags, name)) {
      const kind = singleStatementTags[name]!;
      if (seenStatementTags.has(kind)) throw multiple();
      seenStatementTags.add(kind);
    }
    const element: Element = { name, line: tagLine, value: '', children: [] };
    const parent = stack.at(-1);
    if (parent) {
      if (parent.value) throw malformed();
      parent.children.push(element);
    } else {
      if (root || name !== 'OFX') throw malformed();
      root = element;
    }
    if (!empty) stack.push(element);
  }
  if (!root || stack.length) throw malformed();
  return root;
}

function child(parent: Element, name: string) {
  const matches = parent.children.filter((element) => element.name === name);
  if (matches.length > 1) throw malformed();
  return matches[0];
}

function field(parent: Element, name: string) {
  const element = child(parent, name);
  if (element?.children.length) throw malformed();
  return element?.value ?? '';
}

function checkStatus(element: Element) {
  const status = child(element, 'STATUS');
  if (!status) return;
  if (!/^0+$/.test(field(status, 'CODE'))) throw new Error('The bank returned an error in this statement. Download another export.');
}

const postedStatuses = new Set(['POSTED', 'SETTLED', 'COMPLETED', 'COMPLETE']);
const unpostedTypes = new Set(['PENDING', 'AUTHORIZED', 'AUTHORISED', 'HOLD', 'PROCESSING', 'VOID', 'VOIDED',
  'CANCELED', 'CANCELLED', 'DECLINED', 'FAILED', 'UNPOSTED', 'PREAUTHORIZED', 'PREAUTHORISED', 'REVERSED', 'REVERSAL']);

function verifyPosted(transaction: Element) {
  const type = field(transaction, 'TRNTYPE').toUpperCase();
  if (unpostedTypes.has(type)) throw unsupported();
  for (const name of ['TRNSTATUS', 'TXNSTATUS', 'TRANSACTIONSTATUS']) {
    if (child(transaction, name) && !postedStatuses.has(field(transaction, name).toUpperCase())) throw unsupported();
  }
  for (const name of ['PENDING', 'ISPENDING', 'IS_PENDING']) {
    if (child(transaction, name) && !['0', 'N', 'NO', 'FALSE'].includes(field(transaction, name).toUpperCase())) throw unsupported();
  }
  const status = child(transaction, 'STATUS');
  if (status && !postedStatuses.has(status.value.toUpperCase())) throw unsupported();
  return type;
}

function postedDate(value: string) {
  const match = /^([1-9]\d{3})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})(?:\.\d{1,9})?(?:\[([+-]?\d{1,2}(?:\.\d{1,2})?)(?::[A-Za-z0-9 +_-]{1,20})?\])?)?$/.exec(value);
  if (!match) throw malformed();
  const [, year, month, day, hour = '0', minute = '0', second = '0', offset = '0'] = match;
  const date = `${year}-${month}-${day}`;
  const parsed = new Date(date);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ||
      +hour > 23 || +minute > 59 || +second > 59 || Math.abs(Number(offset)) > 14) throw malformed();
  return date;
}

function signedAmount(value: string) {
  const match = /^([+-]?)(\d{1,14})(?:\.(\d{1,2})0{0,6})?$/.exec(value);
  if (!match) throw malformed();
  const [, sign, whole, fraction = ''] = match;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents === 0) throw malformed();
  return `${sign === '-' ? '-' : ''}${whole}.${fraction.padEnd(2, '0')}`;
}

function removeAccountReferences(account: Element) {
  const references = ['ACCTID', 'BANKID', 'BRANCHID', 'ACCTKEY', 'ROUTINGNUM'].flatMap((name) => {
    const value = field(account, name);
    if (!value) return [];
    if (value.length > 255) throw malformed();
    const digits = value.replace(/[\s\p{Pd}]/gu, '');
    if (/^\d{4,}$/.test(digits)) return [new RegExp(`(^|\\D)${[...digits].join('[\\s\\p{Pd}]*')}(?=\\D|$)`, 'gu')];
    if (value.length < 4) return [];
    return [new RegExp(`(^|[^a-z0-9])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^a-z0-9]|$)`, 'gi')];
  });
  return (text: string) => references.reduce((value, pattern) => value.replace(pattern, '$1[removed]'), text)
    .replace(/[\t\r\n]+/g, ' ').trim();
}

/** Convert one downloaded bank/card statement to the reviewed ledger import shape. */
export function parseOfxStatement(text: string, rowLimit: number) {
  const root = readDocument(text.replace(/^\uFEFF/, ''), rowLimit);
  const messages = root.children.filter(({ name }) => name !== 'SIGNONMSGSRSV1');
  if (messages.length > 1) throw multiple();
  const [message] = messages;
  if (!message || !['BANKMSGSRSV1', 'CREDITCARDMSGSRSV1'].includes(message.name)) throw unsupported();
  const signOn = child(root, 'SIGNONMSGSRSV1');
  const signOnReply = signOn && child(signOn, 'SONRS');
  if (signOnReply) checkStatus(signOnReply);

  const accountType = message.name === 'BANKMSGSRSV1' ? 'bank' : 'credit-card';
  if (message.children.length > 1) throw multiple();
  const reply = child(message, accountType === 'bank' ? 'STMTTRNRS' : 'CCSTMTTRNRS');
  if (!reply) throw malformed();
  checkStatus(reply);
  const statementName = accountType === 'bank' ? 'STMTRS' : 'CCSTMTRS';
  const statement = child(reply, statementName);
  if (!statement) throw malformed();
  const account = child(statement, accountType === 'bank' ? 'BANKACCTFROM' : 'CCACCTFROM');
  const list = child(statement, 'BANKTRANLIST');
  const currency = field(statement, 'CURDEF').toUpperCase();
  if (!account || !list || !field(account, 'ACCTID') || !/^[A-Z]{3}$/.test(currency)) throw malformed();
  if (accountType === 'bank' && !['CHECKING', 'SAVINGS', 'MONEYMRKT', 'CD'].includes(field(account, 'ACCTTYPE'))) {
    throw new Error('This bank account type is unsupported. Choose a checking, savings, money market, CD or credit card statement.');
  }
  const redact = removeAccountReferences(account);
  const ids = new Set<string>();
  const grid = [['Date', 'Description', 'Amount', 'Currency', 'Original description']];
  const lines = [1];
  const transferLines: number[] = [];
  let lastLine = 1;
  for (const transaction of list.children) {
    if (transaction.name === 'DTSTART' || transaction.name === 'DTEND') {
      if (transaction.children.length) throw malformed();
      postedDate(transaction.value);
      continue;
    }
    if (transaction.name !== 'STMTTRN') throw malformed();
    const type = verifyPosted(transaction);
    if (transaction.children.some(({ name }) => ['CORRECTFITID', 'CORRECTACTION', 'REVERSALFITID', 'CURRENCY'].includes(name))) throw unsupported();
    const id = field(transaction, 'FITID');
    const payee = child(transaction, 'PAYEE');
    const name = field(transaction, 'NAME') || (payee && field(payee, 'NAME')) || '';
    const memo = field(transaction, 'MEMO');
    if (!id || id.length > 255 || ids.has(id) || name.length > 1024 || memo.length > 4096) throw malformed();
    ids.add(id);
    const date = postedDate(field(transaction, 'DTPOSTED'));
    const amount = signedAmount(field(transaction, 'TRNAMT'));
    lastLine = Math.max(transaction.line, lastLine + 1);
    // A statement describes this account's side of the transfer. It cannot
    // establish the other Mintea account or whether its entry already exists.
    if (type === 'XFER' || child(transaction, 'BANKACCTTO') || child(transaction, 'CCACCTTO')) {
      transferLines.push(lastLine);
      continue;
    }
    if (!name && !memo) throw malformed();
    const description = redact(name || memo);
    const memoText = name && memo ? redact(memo) : '';
    // The matcher prefers the original description. A generic bank memo
    // must not erase the payee when comparing equal amounts on the same day.
    const original = memoText && memoText !== description ? `${description} · ${memoText}` : '';
    grid.push([date, description, amount, currency, original]);
    lines.push(lastLine);
  }
  if (!ids.size) throw new Error('There are no posted transactions in this statement. Export a date range with activity.');
  return { grid, lines, currency, accountType, transferLines } as const;
}
