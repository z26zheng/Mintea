/**
 * Reading a bank's CSV export.
 *
 * Every bank formats differently and none of them tell you how, so almost all
 * of the work here is refusing to guess wrong:
 *
 *  - `03/04/2026` is March 4th or April 3rd depending on the bank's country,
 *    and picking the wrong one silently moves a transaction by a month. The
 *    order is inferred from the file when the data proves it and reported as
 *    ambiguous when it does not.
 *  - amounts arrive as `$1,234.56`, `(45.00)`, `45.00-`, or split across
 *    separate debit and credit columns, each with its own sign convention.
 *  - a description can contain the delimiter, quotes, or a line break.
 *
 * Runtime dependencies use exported package paths so Node's type stripping
 * can exercise the same helpers as the app.
 */
import { maskPaymentCardLabel } from '@mintea/core/domain/paymentCardText';
import type { CategoryGroupRow, CategoryRow } from '../types/database';

/** Strips a byte-order mark, which otherwise corrupts the first header. */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * RFC 4180 parse.
 *
 * Handles quoted fields containing the delimiter, doubled quotes, and embedded
 * line breaks. Accepts CRLF or LF, since exports vary.
 */
export function parseCsvFile(text: string, delimiter = ','): { grid: string[][]; lines: number[] } {
  const grid: string[][] = [];
  const lines: number[] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let quoteClosed = false;
  let started = false;
  let line = 1;
  let rowStart = 1;

  const source = stripBom(text);

  const endField = () => {
    row.push(field);
    field = '';
    quoteClosed = false;
  };
  const endRow = () => {
    endField();
    if (row.some((cell) => cell.trim() !== '')) {
      grid.push(row);
      lines.push(rowStart);
    }
    row = [];
    started = false;
  };

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]!;

    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else {
        field += char;
        if (char === '\n' || (char === '\r' && source[i + 1] !== '\n')) line += 1;
      }
      continue;
    }

    if (!quoteClosed && char === '"' && field === '') {
      quoted = true;
      started = true;
      continue;
    }

    if (char === delimiter) {
      endField();
      started = true;
      continue;
    }

    if (char === '\r' || char === '\n') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      // A trailing newline should not produce a phantom empty row.
      if (started || field !== '' || row.length > 0) endRow();
      line += 1;
      rowStart = line;
      continue;
    }

    if (quoteClosed && (char === ' ' || char === '\t')) continue;
    if (quoteClosed || char === '"') throw new Error(`Invalid CSV quote on line ${line}.`);
    field += char;
    started = true;
  }

  if (quoted) throw new Error(`Unclosed quote on line ${rowStart}.`);
  if (started || field !== '' || row.length > 0) endRow();

  return { grid, lines };
}

export function parseCsv(text: string, delimiter = ','): string[][] {
  return parseCsvFile(text, delimiter).grid;
}

export type ColumnRole = 'date' | 'description' | 'amount' | 'debit' | 'credit' | 'direction' | 'currency'
  | 'pending' | 'status' | 'hidden' | 'splitOf' | 'accountId' | 'sourceAccount' | 'originalDescription';

const POSTED_DATE_HEADERS = ['posted date', 'post date', 'posting date', 'date posted', 'clearing date'];
const TRANSACTION_DATE_HEADERS = ['transaction date', 'trans date'];
const ACCOUNT_NUMBER_HEADERS = ['account number', 'account mask', 'account #', 'account no', 'account no.'];
const ACCOUNT_NAME_HEADERS = ['source account', 'account name', 'account', 'bank account', 'financial account'];
const INSTITUTION_HEADERS = ['institution name', 'financial institution', 'institution', 'bank name'];
// A baseline of ISO codes gives consistent results across runtimes with different
// currency data and on native runtimes that omit Intl.supportedValuesOf.
const baselineCurrencyCodes = (
  'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD ' +
  'CAD CDF CHF CLP CNY COP CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD ' +
  'GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT ' +
  'LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR ' +
  'NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS SRD ' +
  'SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD ' +
  'XCG XDR XOF XPF XSU YER ZAR ZMW ZWG ZWL'
).split(' ');
const currencyCodes = new Set([...baselineCurrencyCodes, ...(Intl.supportedValuesOf?.('currency') ?? [])]);
const amountHeaderAnnotations = new Set(['AMT', 'FEE', 'NET', 'TAX']);
const currencyWords = new Set(['ALL', 'BAM', 'BOB', 'COP', 'CUP', 'GEL', 'MAD', 'MOP', 'PEN', 'TOP', 'TRY']);
const symbolCurrencies = { '€': 'EUR', '£': 'GBP', '¥': 'JPY CNY', '$': 'USD CAD AUD NZD SGD HKD MXN TWD ARS CLP COP' };

function currencySymbols(text: string) {
  return [...text].filter((symbol): symbol is keyof typeof symbolCurrencies => Object.hasOwn(symbolCurrencies, symbol));
}

export function csvCurrencySymbolsMatch(symbols: readonly (keyof typeof symbolCurrencies)[], currency: string) {
  return symbols.every((symbol) => symbolCurrencies[symbol].split(' ').includes(currency));
}

export function csvAmountHeaderCurrency(heading: string, fieldNames: readonly string[] = ['amount', 'transaction amount']) {
  const isBareCurrency = (word: string) => currencyCodes.has(word) && !currencyWords.has(word);
  const labels = new Set(heading.split(/[^a-z]/i).filter(isBareCurrency));
  // Accept mixed case next to an explicit amount heading. Codes that are also words need brackets.
  const normalized = normalizedHeader(heading);
  const [, precedingField, trailingCode] = /^(.+?) (?:in )?([a-z]{3})$/.exec(normalized) ?? [];
  const [, leadingCode, followingField] = /^([a-z]{3}) (.+)$/.exec(normalized) ?? [];
  const adjacent = fieldNames.includes(precedingField ?? '') ? trailingCode : fieldNames.includes(followingField ?? '') ? leadingCode : undefined;
  const adjacentCode = adjacent?.toUpperCase();
  if (adjacentCode && isBareCurrency(adjacentCode)) labels.add(adjacentCode);
  const bracketed = heading.matchAll(/\(\s*([a-z]{3})\s*\)|\[\s*([a-z]{3})\s*\]/gi);
  for (const [match, parenthesized, squareBracketed] of bracketed) {
    const code = (parenthesized ?? squareBracketed ?? '').toUpperCase();
    if (code && !amountHeaderAnnotations.has(code) && (currencyCodes.has(code) || heading.trimEnd().endsWith(match))) labels.add(code);
  }
  const symbols = currencySymbols(heading);
  for (const symbol of symbols) {
    const code = symbolCurrencies[symbol];
    if (!code.includes(' ')) labels.add(code);
  }
  return { labels: [...labels], symbols };
}

/** Header names seen across common bank exports, lowercased. */
const HEADER_HINTS: Record<ColumnRole, string[]> = {
  date: [...POSTED_DATE_HEADERS, 'date', ...TRANSACTION_DATE_HEADERS],
  description: ['description', 'name', 'payee', 'merchant', 'memo', 'details', 'transaction'],
  amount: ['amount', 'transaction amount', 'value'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'money out', 'paid out'],
  credit: ['credit', 'deposit', 'deposits', 'money in', 'paid in'],
  direction: ['direction', 'transaction direction', 'debit/credit', 'credit/debit', 'transaction type'],
  currency: ['currency', 'currency code', 'transaction currency', 'transaction currency code', 'amount currency', 'amount currency code',
    'account currency', 'account currency code', 'statement currency', 'statement currency code'],
  pending: ['pending', 'is pending'],
  status: ['transaction status', 'posting status', 'status'],
  hidden: ['hidden', 'is hidden'],
  splitOf: ['split of'],
  accountId: ['account id', 'accountid', 'account identifier', 'account uuid'],
  sourceAccount: [...ACCOUNT_NUMBER_HEADERS, ...ACCOUNT_NAME_HEADERS],
  originalDescription: ['original description', 'original statement'],
};

export type ColumnMapping = Partial<Record<ColumnRole, number>>;

const PROTECTED_ROLES = ['pending', 'status', 'hidden', 'splitOf', 'accountId', 'originalDescription'] as const;
const MINTEA_LEDGER_HEADERS = ['Ledger amount', 'ID', 'Linked transfer'];
const SAFETY_COLUMN_NAMES = {
  pending: 'pending',
  status: 'status',
  currency: 'currency',
  hidden: 'Hidden',
  splitOf: 'Split of',
  accountId: 'Account ID',
} as const;
const normalizedHeader = (cell: string) => cell.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');

function isCardNumberHeader(heading: string) {
  const label = heading.replace(/[()[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:masked )?(?:(?:credit|debit) )?card (?:number|no\.?|#|mask|suffix)(?: (?:last )?(?:4|four)(?: digits)?)?$/.test(label) ||
    /^(?:(?:credit|debit) )?card (?:last |ending (?:in )?)?(?:4|four)(?: digits)?$/.test(label) ||
    /^last (?:4|four)(?: digits)? of (?:the )?(?:(?:credit|debit) )?card$/.test(label);
}

export function isCsvAccountNumberHeader(heading: string) {
  const label = normalizedHeader(heading);
  return ACCOUNT_NUMBER_HEADERS.includes(label) || isCardNumberHeader(label);
}

/** Only a single, recognized currency annotation may qualify an exact field name. */
export function matchesCsvAmountHeader(heading: string, fieldNames: readonly string[]) {
  const cell = normalizedHeader(heading);
  if (fieldNames.includes(cell)) return true;
  if (!fieldNames.some((field) => cell.length <= field.length + ' in (USD)'.length)) return false;
  const { labels, symbols } = csvAmountHeaderCurrency(heading, fieldNames);
  const annotations = [...labels.filter((code) => currencyCodes.has(code)).map((code) => code.toLowerCase()), ...symbols];
  return annotations.some((unit) => [unit, '(' + unit + ')', '[' + unit + ']'].some((annotation) =>
    fieldNames.some((field) => cell === field + ' ' + annotation || cell === annotation + ' ' + field ||
      cell === field + ' in ' + annotation)));
}

export function isMinteaTransactionExport(header: string[]) {
  const normalized = header.map(normalizedHeader);
  return normalized.includes('ledger amount') && normalized.includes('account id') &&
    normalized.some((column) => HEADER_HINTS.hidden.includes(column)) &&
    (normalized.includes('split of') || normalized.includes('id'));
}

function minteaExportText(raw: string) {
  return raw.startsWith("'") ? raw.slice(1) : raw;
}

function isDetailedRocketStatement(headings: readonly string[]) {
  return ['original date', 'account type', 'account number', 'name', 'description'].every((heading) => headings.includes(heading));
}

function rocketIdentityConflict(headings: readonly string[]) {
  const fields = [
    { label: 'account number', aliases: ACCOUNT_NUMBER_HEADERS },
    { label: 'account name', aliases: ACCOUNT_NAME_HEADERS },
    { label: 'account type', aliases: ['account type'] },
    { label: 'institution', aliases: INSTITUTION_HEADERS },
  ];
  return fields.find(({ aliases }) => headings.filter((heading) => aliases.includes(heading)).length > 1)?.label;
}

/** Detailed exports can include a custom name, a merchant name and the bank's text. */
function statementNames(headers: readonly string[]) {
  const name = headers.indexOf('name');
  const custom = headers.indexOf('custom name');
  const bank = headers.indexOf('description');
  const hasStandardAccountHeadings = headers.includes('account name') && headers.includes('institution name');
  if (name === -1 || bank === -1 || (!hasStandardAccountHeadings && !isDetailedRocketStatement(headers)) ||
      (custom === -1 && !headers.includes('original date'))) return null;
  return { display: custom === -1 ? name : custom, name, bank };
}

/** Best-guess mapping from a header row. Callers may override any of it. */
export function detectColumns(header: string[]): ColumnMapping {
  const normalized = header.map(normalizedHeader);
  const mapping: ColumnMapping = {};

  for (const [role, hints] of Object.entries(HEADER_HINTS) as Array<
    [ColumnRole, string[]]
  >) {
    // Exact match first; a column literally called "Amount" should win over
    // one called "Amount in account currency" matched by prefix.
    // When both dates are present, use the day the bank posted the ledger entry.
    let index = role === 'date' ? normalized.findIndex((cell) => POSTED_DATE_HEADERS.includes(cell)) : -1;
    if (index === -1) {
      index = role === 'sourceAccount' ? hints.map((hint) => normalized.indexOf(hint)).find((position) => position !== -1) ?? -1
        : normalized.findIndex((cell) => hints.includes(cell));
    }
    // A card column can identify a card statement. It may also be blank or vary by purchase in a ledger export.
    if (index === -1 && role === 'sourceAccount') index = normalized.findIndex(isCardNumberHeader);
    if (index === -1 && ['date', 'description', 'amount', 'debit', 'credit'].includes(role)) {
      index = normalized.findIndex((cell) =>
        !isCsvAccountNumberHeader(cell) &&
        (role !== 'amount' || !/\b(debit|credit|withdrawal|deposit|outflow|inflow|available|balance|ledger|limit|original|rate)\b/.test(cell)) &&
        (role !== 'description' || !/\b(date|original|account|currency|status|category|pending|institution)\b/.test(cell)) &&
        (role !== 'debit' && role !== 'credit' ||
          !/\b(account|card|type|direction|available|balance|limit|date|rate|number)\b|\//.test(cell)) &&
        hints.some((hint) => cell.includes(hint)),
      );
    }
    if (index !== -1) mapping[role] = index;
  }

  // "Debit"/"Credit" also match the word "amount" in some files; if a real
  // amount column exists, prefer it and ignore the pair.
  if (mapping.amount !== undefined) {
    delete mapping.debit;
    delete mapping.credit;
  }
  const names = statementNames(normalized);
  if (names) {
    mapping.description = names.display;
    mapping.originalDescription ??= names.bank;
  }
  if (mapping.description === undefined && mapping.originalDescription !== undefined) mapping.description = mapping.originalDescription;

  return mapping;
}

const csvDelimiters = [',', ';', '\t'];

function parseCsvWithDelimiter(text: string, matchesHeader?: (fields: string[]) => boolean) {
  const header = /^(?:[^\S\r\n]*(?:\r\n?|\n))*([^\r\n]*)/.exec(stripBom(text))?.[1] ?? '';
  const candidates = csvDelimiters.flatMap((delimiter) => {
    try {
      const fields = parseCsvFile(header, delimiter).grid[0] ?? [];
      return fields.length > 1 ? [{ delimiter, mapped: matchesHeader?.(fields) }] : [];
    } catch {
      return [];
    }
  });
  const mapped = candidates.filter(({ mapped }) => mapped);
  const delimiter = mapped.length === 1 ? mapped[0]!.delimiter
    : candidates.length === 1 ? candidates[0]!.delimiter : ',';
  return { ...parseCsvFile(text, delimiter), delimiter };
}

export function parseDelimitedCsvFile(text: string) {
  return parseCsvWithDelimiter(text);
}

export function parseTransactionCsvFile(text: string) {
  return parseCsvWithDelimiter(text, (fields) => importColumnProblem(detectColumns(fields), fields) === null);
}

const statementTitle = /^(?:account statement|(?:bank )?statement|(?:account )?transaction (?:history|report)|transactions)$/i;
const statementPeriodTitle = /^(?:(?:bank )?statement|transactions) for (.+)$/i;
const statementMonth = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i;

function isStatementPeriod(value: string) {
  // Accept common date and range formats without dropping arbitrary words
  // that can change the status or unit of all transactions below the title.
  if (!value || value.length > 90 || !/^[a-z0-9, ./\u2013\u2014-]+$/i.test(value)) return false;
  const parts = value.split(/[^a-z0-9]+/i).filter(Boolean);
  return parts.some((part) => /\d/.test(part) || statementMonth.test(part)) &&
    parts.every((part) => /^\d{1,4}$/.test(part) || statementMonth.test(part) || /^(?:to|through)$/i.test(part));
}

function isStatementMetadata(cells: string[]) {
  const [first, ...rest] = cells.map((cell) => cell.trim());
  if (!first) return false;
  const values = rest.filter(Boolean);
  if (values.length > 1) return false;
  if (!values.length) {
    if (statementTitle.test(first)) return true;
    const period = statementPeriodTitle.exec(first);
    if (period) return isStatementPeriod(period[1]!);
  }
  const colon = first.indexOf(':');
  if (values.length === 0 && colon === -1) return false;
  const label = values.length ? first : first.slice(0, colon).trim();
  const value = values[0] ?? first.slice(colon + 1).trim();
  if (!value || value.length > 90) return false;
  if (/^(?:statement (?:date|period)|date range|period(?: (?:start|end))?|start date|end date|generated(?: on)?)$/i.test(label)) {
    return isStatementPeriod(value);
  }
  if (/^(?:opening|closing) balance$/i.test(label)) return /^[+-]?\d[\d, .-]*$/.test(value);
  if (!/^account(?: (?:name|number|type))?$/i.test(label)) return false;
  const words = value.split(/[\s;#.:/-]+/).filter(Boolean);
  return words.length > 0 && words.every((part) =>
    /^(?:checking|chequing|savings|current|credit|debit|card|account|private|personal|business|ending|in|[x*•\d]+)$/i.test(part));
}

function hasTransactionColumns(columns: ColumnMapping) {
  const { date, description, amount, debit, credit } = columns;
  return date !== undefined && description !== undefined && date !== description &&
    [amount, debit, credit].some((column) => column !== undefined && column !== date && column !== description);
}

const statementLabel = /^(?:(?:(?:account|statement|base|reporting|transaction|amount) )?currency(?: code)?|account|(?:bank |account )?statement|transactions?)\s*[:=]?$/i;
const scopedStatementLabel = /^(?:account(?: (?:name|number|type))?|(?:bank |account )?statement|transactions?|export|report)\s*[:=]\s*/i;
const statusLabel = /^(?:(?:transaction|posting)[ _-]+)?status\s*[:=]?$/i;
const inlineStatus = /^(?:(transaction|posting)[ _-]+)?status\s*[:=]\s*(.+)$/i;
const currencyLabel = /^(?:(?:account|statement|base|reporting|transaction|amount) )?currency(?: code)?\s*[:=]?$/i;
const statementCurrencyLabel = /^(?:account|statement|base|reporting) currency\b/i;
const statusValue = /^(?:pending|unposted|uncleared|processing|authori[sz]ed|posted|cleared|settled|completed?|void(?:ed)?|cancelled|canceled|declined|failed)$/i;
const pendingSectionTitle = /^(?:only )?(?:pending|unposted|uncleared|processing|authori[sz]ed)(?: only)? transactions?(?: only)?$/i;
const barePendingSectionTitle = /^(?:pending|unposted|uncleared)(?:\s*[:.!?;]+)?$/i;
const referenceHeader = /^(?:(?:transaction|bank|payment) )?ref(?:erence)?(?: (?:number|no\.?|#|id|code))?$/i;

function statementStatusKind(value: string) {
  const words = value.replace(/[\s_:\u2013\u2014-]+/g, ' ').replace(/[.!?;]+ *$/, '').trim();
  if (pendingSectionTitle.test(words)) return 'section';
  const status = words.replace(/^only | only$/gi, '');
  if (!statusValue.test(status)) return null;
  return status === words ? 'row' : 'section';
}

// Look for declarations even when the table uses unfamiliar column names.
// A label such as "Pending" is a valid column. "Pending only" changes the
// meaning of every row and must never be mapped as a column.
function hasStatementDeclaration(cells: string[], tableHeader: boolean, datedRow = false) {
  const fields = cells.map((cell) => cell.trim().replace(/\s+/g, ' ')).filter(Boolean);
  // A dated purchase may mention "Currency: EUR" in its memo. A section
  // starting with a declaration can itself include a date and a reference.
  for (const field of datedRow ? fields.slice(0, 1) : fields) {
    const value = field.replace(scopedStatementLabel, '');
    const status = inlineStatus.exec(value)?.[2] ?? '';
    if (/^(?:pending|unposted|uncleared|processing|authori[sz]ed)\b/i.test(status) ||
        /^(?:(?:account|statement|base|reporting|transaction|amount) )?currency(?: code)?\s*[:=]\s*\S/i.test(value)) return true;
    const title = value.replace(/^(?:statement|transactions?|export|report) (?:for )?/i, '').replace(/[-_]/g, ' ');
    if ((pendingSectionTitle.test(title) || /^(?:only )?(?:pending|unposted|uncleared|processing|authori[sz]ed)(?: only)?$/i.test(title)) &&
        (field !== title || /\b(?:only|transactions?)\b/i.test(title))) return true;
  }

  const [first = ''] = fields;
  if (/^(?:account |bank )?statement for\b/i.test(first)) return !isStatementMetadata(fields);
  // A balance amount with its own units is statement metadata even when
  // the following table uses unfamiliar names. It must not become a header.
  if (!datedRow && /^(?:opening|closing) balance(?:\s*[:=]|$)/i.test(first) &&
      fields.some((field) => /\d/u.test(field))) return true;
  if (tableHeader || isStatementMetadata(fields)) return false;
  // A label followed by a value above the actual table can use a currency
  // name in any language. Do not rely on a list of English names or symbols.
  if (/^account(?: (?:name|number|type))?\s*[:=]/i.test(first)) return true;
  return (statementLabel.test(first) || statusLabel.test(first)) && fields.length > 1;
}

function hasCsvDate(cells: string[]) {
  return cells.some(cell => isCsvDateField(cell.trim()));
}

function hasStatementRowDate(row: string[], columns: ColumnMapping, headings: readonly string[]) {
  if (columns.date === undefined) return hasCsvDate(row);
  const date = row[columns.date]?.trim() ?? '';
  if (date) return isCsvDateField(date);
  // A pending transaction may have a transaction date before it has a posted date.
  if (row.length !== headings.length || !POSTED_DATE_HEADERS.includes(normalizedHeader(headings[columns.date] ?? '')) ||
      !readCsvRowState(row, columns).pending) return false;
  return headings.some((heading, index) => TRANSACTION_DATE_HEADERS.includes(normalizedHeader(heading)) &&
    (parseCsvDate(row[index] ?? '', 'mdy') || parseCsvDate(row[index] ?? '', 'dmy')));
}

function hasCsvAmount(value: string) {
  return parseCsvAmount(value) !== null || parseCsvAmount(value, 'decimal-comma') !== null;
}

function isStatementCurrencyValue(value: string) {
  return currencyCodes.has(value.toUpperCase()) || /^\p{Sc}$/u.test(value);
}

function explicitSectionHeading(label: string) {
  // These explicit section headings can carry a numeric reference in an amount column.
  if (pendingSectionTitle.test(label.replace(/[-_]/g, ' '))) return true;
  if (scopedStatementLabel.test(label) && hasStatementDeclaration([label], true)) return true;
  // Explicit account-level units can be written out in any language. A
  // reference in the amount position does not make this a purchase.
  const statementCurrency = /^(?:account|statement|base|reporting) currency(?: code)?\s*[:=]\s*\S/i;
  if (statementCurrency.test(label)) return true;
  const [, qualifier, postingStatus] = inlineStatus.exec(label) ?? [];
  const kind = postingStatus && statementStatusKind(postingStatus);
  return kind === 'section' || (!!qualifier && kind === 'row');
}

// The caller visits labels in column order. Reuse the next candidate across
// labels so each kind of declaration scans the row at most once.
function followingStatementValue(fields: readonly string[], accepts: (field: string, index: number) => boolean) {
  let next = -1;
  return (labelIndex: number) => {
    if (next <= labelIndex) {
      next = labelIndex + 1;
      while (next < fields.length && !accepts(fields[next]!, next)) next++;
    }
    return next < fields.length ? next : -1;
  };
}

function isStatementSection(row: string[], columns?: ColumnMapping, headings?: readonly string[]) {
  const dated = columns && headings ? hasStatementRowDate(row, columns, headings) : hasCsvDate(row);
  const fields = row.map((cell) => cell.trim().replace(/\s+/g, ' '));
  const first = fields.findIndex(Boolean);
  if (barePendingSectionTitle.test(fields[first] ?? '') && fields.slice(first + 1).every((field) => !field)) return true;
  if ([columns?.status, columns?.pending].some((index) =>
    index !== undefined && statementStatusKind(fields[index] ?? '') === 'section')) return true;
  const memoColumns = [columns?.description, columns?.originalDescription];
  const mappedColumns = Object.values(columns ?? {});
  const amountColumns = [columns?.amount, columns?.debit, columns?.credit];
  const dateAndAmountColumns = [columns?.date, ...amountColumns];
  const hasMappedAmount = () => amountColumns.some((index) => {
    const amount = fields[index ?? -1] ?? '';
    return Boolean(parseCsvAmount(amount) || parseCsvAmount(amount, 'decimal-comma'));
  });
  const hasMoneyNotation = () => (columns ? amountColumns.map((index) => fields[index ?? -1] ?? '') : fields)
    .some((field) => /[^0-9]/.test(field) && hasCsvAmount(field));
  if (!dated) {
    // A missing date is a row error when a mapped memo and amount still
    // describe a purchase. Keep checking explicitly scoped declarations.
    const declaration = hasMappedAmount() ? fields.map((field, index) =>
      memoColumns.includes(index) && /^status\s*[:=]/i.test(field) && !explicitSectionHeading(field)
        ? '' : field) : fields;
    if (hasStatementDeclaration(declaration, false)) return true;
  }
  const leading = fields.findIndex((field) => field && !isCsvDateField(field));
  const hasIndependentPurchase = (labelIndex: number) => dated && !mappedColumns.includes(labelIndex) &&
    memoColumns.some((index) => index !== undefined && Boolean(fields[index])) && hasMappedAmount();
  const pairValue = (field: string) => Boolean(field) && !isCsvDateField(field) && !hasCsvAmount(field);
  const currencyValue = (field: string) => /[\p{L}\p{Sc}]/u.test(field) && pairValue(field);
  const nextValueAfter = followingStatementValue(fields, pairValue);
  const nextCurrencyAfter = followingStatementValue(fields, currencyValue);
  const nextScopedStatusAfter = followingStatementValue(fields, (field, index) => pairValue(field) &&
    (!referenceHeader.test(normalizedHeader(headings?.[index] ?? '')) || !!statementStatusKind(field)));

  return fields.some((label, labelIndex) => {
    if (!label) return false;
    const mappedMemo = memoColumns.includes(labelIndex);
    // An inline notice in an auxiliary note must not override a purchase's
    // own description. A split declaration can appear after a date or reference.
    if (explicitSectionHeading(label)) {
      if (hasIndependentPurchase(labelIndex)) return false;
      if (!columns || mappedMemo || labelIndex === leading) return true;
    }
    const status = statusLabel.test(label);
    const currency = currencyLabel.test(label);
    if (!status && !currency) {
      return labelIndex === first && labelIndex === leading && !mappedMemo && hasStatementDeclaration(row, false, true);
    }

    // A bank reference can separate a posting-status label from its value.
    // Only cross known reference columns. Ordinary prose ends the pair.
    const scopedStatus = status && !/^status\b/i.test(label);
    const accountCurrency = currency && statementCurrencyLabel.test(label);
    if (!columns && accountCurrency && isStatementCurrencyValue(fields[labelIndex - 1] ?? '')) return true;
    const nextValue = accountCurrency ? nextCurrencyAfter(labelIndex)
      : scopedStatus ? nextScopedStatusAfter(labelIndex) : nextValueAfter(labelIndex);
    // Some exports place the mapped status or currency column before the memo.
    const priorMappedValue = (status ? [columns?.status, columns?.pending] : [columns?.currency])
      .find((index) => index !== undefined && index < labelIndex && fields[index]);
    // A statement can also put the currency name before its label, with the
    // date and numeric reference between them.
    let priorCurrency = -1;
    if (accountCurrency && nextValue === -1 && priorMappedValue === undefined && !dateAndAmountColumns.includes(labelIndex)) {
      for (let index = labelIndex - 1; index >= 0; index--) {
        if (!dateAndAmountColumns.includes(index) && currencyValue(fields[index] ?? '')) {
          priorCurrency = index;
          break;
        }
      }
    }
    const valueIndex = nextValue === -1 ? priorMappedValue ?? priorCurrency : nextValue;
    const value = fields[valueIndex] ?? '';
    const independentPair = !mappedColumns.includes(valueIndex) && hasIndependentPurchase(labelIndex);
    if (status) {
      const kind = statementStatusKind(value);
      return kind === 'section' || (kind === 'row' && !independentPair &&
        (!dated || (valueIndex !== columns?.status && valueIndex !== columns?.pending) ||
          (scopedStatus && !hasMappedAmount())));
    }
    if (!/[\p{L}\p{Sc}]/u.test(value)) return false;
    if (accountCurrency && dated && mappedMemo && columns?.currency !== undefined && fields[columns.currency] &&
        hasMappedAmount() && hasMoneyNotation()) return false;
    if (dated && columns && valueIndex === columns.currency) {
      // A bare "Currency" can be a merchant even on a row with a bad amount.
      // An explicit account-level label can supply units for the entire
      // table. An unsigned integer here could just be the account reference.
      return accountCurrency && (!hasMappedAmount() || !hasMoneyNotation());
    }
    if (priorCurrency !== -1) {
      // A dated purchase may put a currency-related note after the merchant.
      const hasPurchase = columns ? hasIndependentPurchase(labelIndex) : dated;
      return !independentPair && !(hasPurchase && hasMoneyNotation());
    }
    // A leading currency label can put its written-out value in the
    // description column, with a date and numeric reference beside it.
    const currencyInMemo = !mappedMemo && labelIndex === leading && memoColumns.includes(valueIndex) &&
      fields.every((field, index) => !field || index === labelIndex || mappedColumns.includes(index));
    return accountCurrency || (!independentPair && (isStatementCurrencyValue(value) || currencyInMemo));
  });
}

function hasAlternateStatementSection(line: string, tableDelimiter: string) {
  return csvDelimiters.some((delimiter) => {
    if (delimiter === tableDelimiter || !line.includes(delimiter)) return false;
    try {
      const row = parseCsvFile(line, delimiter).grid[0];
      return !!row && row.length > 1 && isStatementSection(row);
    } catch {
      return false;
    }
  });
}

// A date in a separate cell is sometimes a statement's as-of date. Require
// full column names here, since detectColumns also guesses from memo text.
function hasTransactionLabels(cells: string[]) {
  if (cells.length < 3 || !cells.some(cell => /date/i.test(cell) && HEADER_HINTS.date.includes(normalizedHeader(cell)))) return false;
  const labels = cells.map(normalizedHeader);
  return labels.some(label => HEADER_HINTS.description.includes(label) || HEADER_HINTS.originalDescription.includes(label)) &&
    cells.some(cell => matchesCsvAmountHeader(cell, HEADER_HINTS.amount) ||
      matchesCsvAmountHeader(cell, HEADER_HINTS.debit) || matchesCsvAmountHeader(cell, HEADER_HINTS.credit));
}

function hasPurchaseFields(row: string[], columns: ColumnMapping) {
  return [columns.description, columns.originalDescription].some(index => index !== undefined && row[index]?.trim()) &&
    [columns.amount, columns.debit, columns.credit].some(index => index !== undefined && hasCsvAmount(row[index] ?? ''));
}

type CsvHeaderReview = ReturnType<typeof parseTransactionCsvFile> & { headerLine: number };

function inspectTransactionCsvHeader(
  text: string,
  parsed?: ReturnType<typeof parseTransactionCsvFile>,
  mapped?: ColumnMapping,
): CsvHeaderReview | { blockedLine: number } | null {
  const source = stripBom(text);
  const physicalLines = source.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g);
  // A mapped first row needs no recovery. Still check the rest of the file
  // for another table that would inherit the first one's units or status.
  let rowIndex = mapped ? 1 : 0;
  let headerLine = 0;
  let safePreamble = !mapped;
  let provisionalEmptyRows = 0;
  let emptyRowDelimiters = csvDelimiters;
  let selected: { delimiter: string; columns: ColumnMapping } | undefined;

  for (const match of physicalLines) {
    const [, line = ''] = match;
    headerLine++;
    if (headerLine > 16 || (match.index ?? 0) + match[0]!.length > 16_384) safePreamble = false;
    if (!line.trim()) continue;
    // A physical line inside a quoted field is not a second header.
    if (parsed && parsed.lines[rowIndex] !== headerLine) continue;
    // A comma-separated phrase in an unquoted semicolon-delimited memo
    // can resemble a header. Check the selected delimiter before trying others.
    const row = parsed?.grid[rowIndex];
    if (rowIndex > 0 && row && (hasCsvDate(row) || (mapped && hasPurchaseFields(row, mapped))) &&
        (!safePreamble || !isStatementMetadata(row)) && !hasTransactionLabels(row)) {
      // Even a short row or one without a date can contain a memo that
      // looks like a header in another delimiter. Section notices still
      // go through isStatementSection before we offer column mapping.
      safePreamble = false;
      rowIndex++;
      continue;
    }
    const interpretations = csvDelimiters.flatMap((delimiter) => {
      // Reuse the logical row for the chosen delimiter. A quoted heading
      // such as "Amount (EUR)" can span more than one physical line.
      if (row && delimiter === parsed?.delimiter) return [{ delimiter, cells: row }];
      // Once the preamble is unsafe, only a line with at least three fields
      // can establish that the file contains a recognizable later header.
      if (!safePreamble && line.indexOf(delimiter) === line.lastIndexOf(delimiter)) return [];
      try {
        const cells = parseCsvFile(line, delimiter).grid[0] ?? [];
        return [{ delimiter, cells }];
      } catch {
        return [];
      }
    });
    const headers = interpretations.flatMap(({ delimiter, cells }) => {
      // The mapper tolerates partial header words. A purchase like "Date
      // night" can otherwise turn an ordinary transaction into a heading.
      if (cells.length < 3 || (hasCsvDate(cells) && !hasTransactionLabels(cells))) return [];
      const columns = detectColumns(cells);
      return hasTransactionColumns(columns) ? [{ delimiter, cells, columns }] : [];
    });
    if (headers.length) {
      const [header] = headers;
      if (!rowIndex && safePreamble) return null;
      if (!safePreamble || headers.length !== 1 || !header || hasStatementDeclaration(header.cells, true) ||
          importColumnProblem(header.columns, header.cells)) return { blockedLine: headerLine };
      selected = { delimiter: header.delimiter, columns: header.columns };
      break;
    }
    const emptyIn = interpretations.filter(({ cells }) => cells.length === 0).map(({ delimiter }) => delimiter);
    if (safePreamble && emptyIn.length) {
      // The initial parse can count a delimiter-only record as text. Each
      // such record must be empty in the recovered table's delimiter.
      emptyRowDelimiters = emptyRowDelimiters.filter((delimiter) => emptyIn.includes(delimiter));
      provisionalEmptyRows++;
      rowIndex++;
      continue;
    }
    // A longer interpretation may contain transaction fields in a different delimiter.
    // Check it before accepting a shorter interpretation of the same physical line.
    const widest = Math.max(...interpretations.map(({ cells }) => cells.length));
    // A decimal balance or statement date can contain a comma without
    // forming a comma-delimited metadata row. Revalidate it after recovery.
    const decimalBalance = widest === 2 && interpretations.some(({ delimiter, cells }) =>
      delimiter !== ',' && cells.length === 2 && /^(?:opening|closing) balance$/i.test(cells[0]!.trim()) &&
      /^[+-]?\d[\d. ]*,\d{1,3}$/.test(cells[1]!.trim()) && isStatementMetadata(cells));
    const dateTitle = interpretations.some(({ delimiter, cells }) => delimiter !== ',' && cells.length === 1 &&
      statementPeriodTitle.test(cells[0]!.trim()) && isStatementMetadata(cells));
    if (!interpretations.length || interpretations.some(({ delimiter, cells }) =>
      cells.length === widest && !((decimalBalance || dateTitle) && delimiter === ',') && !isStatementMetadata(cells))) safePreamble = false;
    rowIndex++;
  }
  if (!selected) return null;

  const { columns, delimiter } = selected;
  const blocked = { blockedLine: headerLine };
  try {
    const { grid, lines } = parseCsvFile(text, delimiter);
    const index = lines.indexOf(headerLine);
    if (!emptyRowDelimiters.includes(delimiter) || index !== rowIndex - provisionalEmptyRows || index + 1 >= grid.length) return blocked;
    if (grid.slice(0, index).some((row) => !isStatementMetadata(row))) return blocked;
    const width = grid[index]!.length;
    // Recovery requires one continuous transaction table. Another header or a
    // section footer must never become a silently skipped transaction row.
    for (const row of grid.slice(index + 1)) {
      if (row.length !== width || !hasStatementRowDate(row, columns, grid[index]!) ||
          hasTransactionLabels(row) || isStatementSection(row, columns, grid[index])) return blocked;
    }
    return { grid: grid.slice(index), lines: lines.slice(index), delimiter, headerLine };
  } catch {
    return blocked;
  }
}

/** Recover one header after a short, recognizable statement preamble for explicit review. */
export function recoverTransactionCsvHeader(text: string) {
  const result = inspectTransactionCsvHeader(text);
  return result && 'grid' in result ? result : null;
}

export function parseTransactionCsvForReview(text: string): ReturnType<typeof parseTransactionCsvFile> & { headerLine?: number } {
  let csv: ReturnType<typeof parseTransactionCsvFile> | undefined;
  let failure: unknown;
  try {
    csv = parseTransactionCsvFile(text);
  } catch (error) {
    // An introductory line can hide the correct delimiter from the first parse.
    failure = error;
  }
  const firstHeader = csv?.grid[0];
  const columns = firstHeader && detectColumns(firstHeader);
  const firstRowIsDatedSection = !!firstHeader && hasCsvDate(firstHeader) && isStatementSection(firstHeader);
  const firstRowIsHeader = !!columns && !!firstHeader && !firstRowIsDatedSection && !hasStatementDeclaration(firstHeader, true) &&
    !importColumnProblem(columns, firstHeader);
  const result = inspectTransactionCsvHeader(text, csv, firstRowIsHeader ? columns : undefined);
  if (result && 'blockedLine' in result) {
    throw new Error(`Mintea couldn’t safely use the statement header on line ${result.blockedLine}. Export one table with column names first. Keep currency and pending status in the table.`);
  }
  if (result) return result;
  if (csv) {
    const next = csv.grid[1];
    let physicalLines: string[] | undefined;
    for (const [index, row] of csv.grid.entries()) {
      if (!index && firstRowIsHeader) continue;
      const customHeader = index === 0 && !hasCsvDate(row) && !!next && hasCsvDate(next) && !isStatementMetadata(next);
      const section = index === 0 ? firstRowIsDatedSection || isStatementMetadata(row) || hasStatementDeclaration(row, customHeader)
        : isStatementSection(row, firstRowIsHeader ? columns : undefined, firstHeader);
      // A mapped purchase memo can resemble another delimiter's notice even
      // with an empty date. A nonempty invalid date can itself be a notice.
      const purchaseWithoutDate = index > 0 && firstRowIsHeader && columns.date !== undefined && !row[columns.date]?.trim() &&
        row.length === firstHeader.length && hasPurchaseFields(row, columns);
      const dated = firstRowIsHeader ? hasStatementRowDate(row, columns, firstHeader) : hasCsvDate(row);
      const line = csv.lines[index]!;
      const alternate = !section && !purchaseWithoutDate && !dated && row.some((field) =>
        csvDelimiters.some((delimiter) => delimiter !== csv.delimiter && field.includes(delimiter))) &&
        hasAlternateStatementSection((physicalLines ??= stripBom(text).split(/\r\n?|\n/))[line - 1] ?? '', csv.delimiter);
      if (section || alternate) {
        throw new Error(`Check the statement details on line ${line}. Export one table with column names first. Keep currency and pending status in the table.`);
      }
    }
    return csv;
  }
  throw failure;
}

export type CsvSourceAccount = {
  value: string; label: string; count: number; institution?: string; accountNumber?: string; ambiguous?: boolean;
};

const accountDigits = (text: string) => text.replace(/[^\p{Nd}]/gu, '');

export function maskCsvAccountNumber(value: string) {
  const ending = [...accountDigits(maskPaymentCardLabel(value))].slice(-4).join('');
  return ending ? `•••• ${ending}` : '••••';
}

/** Mask numeric account or card references in displayed CSV text. Keep date-shaped values readable. */
export function maskCsvAccountText(text: string, knownNumber?: string) {
  const knownDigits = accountDigits(knownNumber ?? '');
  return maskPaymentCardLabel(text).replace(/\p{Nd}(?:[\s\p{Pd}\u200B-\u200F\u2060−./]*\p{Nd})+/gu, (value) => {
    const digits = accountDigits(value);
    if (digits.length <= 4) return value;
    if (digits === knownDigits) return maskCsvAccountNumber(value);
    if (digits.length < 8 || parseCsvDate(value, 'mdy') || parseCsvDate(value, 'dmy') || /^\p{Nd}+\.\p{Nd}{1,2}$/u.test(value)) return value;
    return maskCsvAccountNumber(value);
  });
}

export function csvSourceAccountLabel(group: CsvSourceAccount) {
  const display = (text: string) => maskCsvAccountText(text.trim(), group.accountNumber);
  const number = group.accountNumber ? maskCsvAccountNumber(group.accountNumber) : undefined;
  const label = number && group.label.trim() === group.accountNumber ? number : display(group.label);
  const bank = group.institution ? display(group.institution) : undefined;
  const institution = bank !== label ? bank : undefined;
  const detail = number ? (label.includes(number) || institution?.includes(number) ? undefined : number)
    : group.label !== group.value && group.value.trim() !== group.institution ? display(group.value).slice(-10)
      : group.value !== group.value.trim() ? `${group.value.length} characters, including spaces` : undefined;
  return [label, detail, institution].filter(Boolean).join(' · ');
}

export function csvSourceAccounts(grid: string[][], mapping: ColumnMapping) {
  const [header, ...body] = grid;
  const detected = detectColumns(header ?? []);
  const column = detected.accountId ?? mapping.accountId ?? mapping.sourceAccount ?? detected.sourceAccount;
  if (column === undefined || !header || column < 0 || column >= header.length) return null;
  const headings = header.map(normalizedHeader);
  const isMinteaExport = isMinteaTransactionExport(header);
  const nameColumn = ACCOUNT_NAME_HEADERS.includes(headings[column]!) ? column
    : headings.findIndex((name) => ACCOUNT_NAME_HEADERS.includes(name));
  const numberColumn = isCsvAccountNumberHeader(headings[column]!) ? column : headings.findIndex(isCsvAccountNumberHeader);
  const institutionColumn = headings.findIndex((name) => INSTITUTION_HEADERS.includes(name));
  const protectedIdentifier = detected.accountId === column;
  const rocketNumberColumn = headings.indexOf('account number');
  const requiresRocketAccountDetails = !protectedIdentifier && isDetailedRocketStatement(headings);
  const conflictingRocketHeaders = requiresRocketAccountDetails && rocketIdentityConflict(headings);
  const readSource = (cells: readonly string[]) => cells.length === header.length && cells[column]?.trim() ? cells[column] : undefined;
  function rocketAccountDetails(cells: readonly string[]) {
    if (conflictingRocketHeaders) return undefined;
    const number = cells[rocketNumberColumn];
    const name = cells[nameColumn]?.trim();
    const institution = cells[institutionColumn]?.trim();
    return number?.trim() && name && institution ? [number, name, institution] : undefined;
  }
  function sourceValue(cells: readonly string[]) {
    const value = readSource(cells);
    if (!value || !requiresRocketAccountDetails) return value;
    // A masked number can refer to an account with no other rows in the file.
    const details = rocketAccountDetails(cells);
    if (!details) return undefined;
    return column === rocketNumberColumn ? JSON.stringify(details) : value;
  }
  // A protected ID already identifies the account. Other selections must
  // agree with every available name, masked number, institution and Rocket account type.
  const identityHeaders = new Set([...ACCOUNT_NAME_HEADERS, ...ACCOUNT_NUMBER_HEADERS, ...INSTITUTION_HEADERS]);
  if (requiresRocketAccountDetails) identityHeaders.add('account type');
  const qualifiers = headings.flatMap((name, index) => identityHeaders.has(name) || isCardNumberHeader(name) ? [index] : []);
  const values = new Map<string, { labels: Map<number, Set<string>>; count: number }>();
  let unassigned = 0;
  let missingAccountDetails = 0;
  for (const cells of body) {
    const value = sourceValue(cells);
    if (value === undefined) {
      unassigned++;
      if (requiresRocketAccountDetails && cells.length === header.length && !rocketAccountDetails(cells)) missingAccountDetails++;
      continue;
    }
    const group = values.get(value) ?? { labels: new Map<number, Set<string>>(), count: 0 };
    for (const qualifier of qualifiers) {
      const raw = cells[qualifier] ?? '';
      const label = (isMinteaExport ? minteaExportText(raw) : raw).trim();
      if (!label) continue;
      const labels = group.labels.get(qualifier) ?? new Set<string>();
      labels.add(label);
      group.labels.set(qualifier, labels);
    }
    group.count++;
    values.set(value, group);
  }
  const groups: CsvSourceAccount[] = [...values].map(([value, { labels, count }]) => {
    const names = labels.get(nameColumn);
    const institutions = labels.get(institutionColumn);
    const ambiguous = !protectedIdentifier && qualifiers.some((index) => index !== column && (labels.get(index)?.size ?? 0) > 1);
    const institution = institutions?.size === 1 ? [...institutions][0] : undefined;
    const numbers = labels.get(numberColumn);
    const accountNumber = numbers?.size === 1 ? [...numbers][0] : undefined;
    return { value, label: names?.size === 1 ? [...names][0]! : value, count,
      ...(institution ? { institution } : {}), ...(accountNumber ? { accountNumber } : {}),
      ...(ambiguous ? { ambiguous: true } : {}) };
  });
  // Offer individual review only for an incomplete detailed Rocket row
  // with two fields that agree with exactly one complete source in the file.
  // A matching pair only makes a row eligible to verify against a statement.
  const possibleSources = new Map<string, CsvSourceAccount | null>();
  if (missingAccountDetails && !conflictingRocketHeaders && column === rocketNumberColumn) {
    for (const group of groups) {
      const details = [group.accountNumber?.trim(), group.label.trim(), group.institution?.trim()];
      for (const missing of details.keys()) {
        const key = JSON.stringify(details.map((value, index) => index === missing ? '' : value));
        possibleSources.set(key, possibleSources.has(key) || group.ambiguous ? null : group);
      }
    }
  }
  function rocketReviewSource(cells: readonly string[]) {
    if (!possibleSources.size || cells.length !== header!.length) return undefined;
    const details = [cells[rocketNumberColumn]?.trim(), cells[nameColumn]?.trim(), cells[institutionColumn]?.trim()];
    if (details.filter(Boolean).length !== 2) return undefined;
    const group = possibleSources.get(JSON.stringify(details.map((value) => value ?? '')));
    if (!group) return undefined;
    // Preserve additional source evidence, such as a card column.
    const labels = values.get(group.value)?.labels;
    return qualifiers.every((index) => index === rocketNumberColumn || index === nameColumn ||
      index === institutionColumn || !cells[index]?.trim() || labels?.get(index)?.has(cells[index]!.trim()))
      ? group.value : undefined;
  }
  return { column, groups, unassigned, missingAccountDetails, sourceValue, rocketReviewSource };
}

/** Only an unambiguous, fully assigned single-source statement may be selected automatically. */
export function defaultCsvSourceAccount(scope: ReturnType<typeof csvSourceAccounts>) {
  const source = scope?.groups.length === 1 && scope.unassigned === 0 ? scope.groups[0] : undefined;
  return source && !source.ambiguous ? source.value : undefined;
}

export function importColumnProblem(mapping: ColumnMapping, header?: string[]): string | null {
  if (mapping.date === undefined || mapping.description === undefined) return 'Choose a date and description column.';
  if (mapping.amount === undefined && mapping.debit === undefined && mapping.credit === undefined) {
    return 'Choose an amount column or at least one debit or credit column.';
  }
  if (mapping.amount !== undefined && (mapping.debit !== undefined || mapping.credit !== undefined)) {
    return 'Choose either a signed amount or separate debit and credit columns.';
  }
  if (header) {
    // A second safety column can contradict the first even after manual mapping.
    const names = header.map(normalizedHeader);
    for (const [role, label] of Object.entries(SAFETY_COLUMN_NAMES) as Array<[keyof typeof SAFETY_COLUMN_NAMES, string]>) {
      if (names.filter((name) => HEADER_HINTS[role].includes(name)).length > 1) {
        return `This file has multiple ${label} columns. Keep one verified ${label} column before importing.`;
      }
    }
    if (isDetailedRocketStatement(names) && !names.some((name) => HEADER_HINTS.accountId.includes(name))) {
      const conflict = rocketIdentityConflict(names);
      if (conflict) return `This file has multiple ${conflict} columns. Keep one verified ${conflict} column before importing.`;
    }
    if (isMinteaTransactionExport(header)) {
      for (const column of MINTEA_LEDGER_HEADERS) {
        if (names.filter((name) => name === column.toLowerCase()).length > 1) {
          return `This Mintea export has multiple ${column} columns. Use the original export or keep one verified ${column} column.`;
        }
      }
    }
  }
  const assigned = Object.entries(mapping).flatMap(([role, index]) =>
    role === 'originalDescription' && index === mapping.description ? [] : [index]);
  if (assigned.some((index) => !Number.isInteger(index) || index < 0 || (header && index >= header.length))) {
    return 'Choose columns from this file’s header.';
  }
  if (new Set(assigned).size !== assigned.length) return 'Choose a different column for each field.';
  return null;
}

/**
 * Money from a bank's text, in cents.
 *
 * Returns null rather than 0 for anything unparseable — a silent zero would
 * import a transaction with the wrong amount, which is worse than skipping it.
 */
export type CsvAmountFormat = 'decimal-point' | 'decimal-comma';
export function parseCsvAmount(raw: string, format: CsvAmountFormat = 'decimal-point'): number | null {
  let text = raw.trim().replaceAll('−', '-');
  if (!text) return null;

  const parenthesized = text.startsWith('(') && text.endsWith(')');
  if (parenthesized) text = text.slice(1, -1).trim();
  if ((text.match(/[$£€¥]/g)?.length ?? 0) > 1) return null;
  text = text.replace(/^([$£€¥])\s*([+-])\s*/, '$2$1');
  const leadingSign = text.match(/^[+-]/)?.[0];
  const trailingSign = text.match(/[+-]$/)?.[0];
  if ((leadingSign && trailingSign) || (parenthesized && (leadingSign || trailingSign))) return null;
  if (leadingSign) text = text.slice(1).trim();
  if (trailingSign) text = text.slice(0, -1).trim();
  const negative = parenthesized || leadingSign === '-' || trailingSign === '-';

  // Require a nonzero first thousands group. In particular, 0,250 must
  // never be interpreted as 250 units of the currency.
  text = text.replace(/^[$£€¥]\s*|\s*[$£€¥]$/, '');
  // Some statements group thousands with regular, nonbreaking or narrow
  // nonbreaking spaces. Validate one consistent separator before removing it.
  if (/^[1-9]\d{0,2}([ \u00a0\u202f])\d{3}(?:\1\d{3})*(?:[.,]\d{1,2})?$/.test(text)) {
    text = text.replace(/[ \u00a0\u202f]/g, '');
  }
  const decimalComma = format === 'decimal-comma';
  const parts = text.match(decimalComma
    ? /^(\d+|[1-9]\d{0,2}(?:\.\d{3})+)?(?:,(\d{1,2}))?$/
    : /^(\d+|[1-9]\d{0,2}(?:,\d{3})+)?(?:\.(\d{1,2}))?$/);
  if (!parts || !(parts[1] || parts[2])) return null;
  const units = BigInt((parts[1] ?? '0').replaceAll(decimalComma ? '.' : ',', ''));
  const cents = Number(units * 100n + BigInt((parts[2] ?? '').padEnd(2, '0')));
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

function isCsvZero(value: string) {
  return parseCsvAmount(value, 'decimal-point') === 0 || parseCsvAmount(value, 'decimal-comma') === 0;
}

export type DateOrder = 'iso' | 'mdy' | 'dmy';
export type AmountSign = 'positive-inflow' | 'positive-outflow' | 'direction-column';
export const CSV_IMPORT_ROW_LIMIT = 20_000;

/** Suggest a verified convention only while the known file's amount mapping is intact. */
export function suggestedCsvAmountSign(header: string[], mapping: ColumnMapping): { source: string; sign: AmountSign } | undefined {
  const headings = header.map(normalizedHeader);
  if (mapping.amount === undefined || headings[mapping.amount] !== 'amount') return undefined;
  const has = (names: string[]) => names.every((name) => headings.includes(name));
  if (mapping.direction === undefined && has(['date', 'merchant', 'category', 'account', 'original statement', 'notes', 'tags'])) {
    return { source: 'Monarch Money', sign: 'positive-inflow' };
  }
  if (mapping.direction !== undefined && headings[mapping.direction] === 'transaction type' &&
      has(['date', 'description', 'original description', 'category', 'account name', 'labels', 'notes'])) {
    return { source: 'Mint', sign: 'direction-column' };
  }
  return undefined;
}

export function detectCsvAmountFormat(samples: string[]): CsvAmountFormat | null {
  let point = false;
  let comma = false;
  let uncertainGrouping = false;
  for (const sample of samples) {
    const pointCents = parseCsvAmount(sample, 'decimal-point');
    const commaCents = parseCsvAmount(sample, 'decimal-comma');
    // An unused debit or credit field can carry a zero in an unrelated format.
    if (pointCents === 0 || commaCents === 0) continue;
    const magnitude = sample.replace(/[()$£€¥+−-]/g, '').trim();
    if (/\.\d{1,2}$/.test(magnitude) && pointCents !== null) point = true;
    else if (/,\d{1,2}$/.test(magnitude) && commaCents !== null) comma = true;
    else if (pointCents !== commaCents) uncertainGrouping = true;
  }
  if (point && comma) return null;
  if (point) return 'decimal-point';
  if (comma) return 'decimal-comma';
  return uncertainGrouping ? null : 'decimal-point';
}

function csvDirection(raw: string): 1 | -1 | null {
  const value = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (['credit', 'deposit', 'income', 'inflow', 'money in'].includes(value)) return 1;
  if (['debit', 'withdrawal', 'expense', 'outflow', 'money out'].includes(value)) return -1;
  return null;
}

/**
 * Which order a column's dates are in.
 *
 * Returns null when the sample is genuinely ambiguous — every row could be
 * read either way — so the caller can ask instead of silently choosing.
 */
export function detectDateOrder(samples: string[]): DateOrder | null {
  let yearFirst = false;
  let monthFirst = false;
  let dayFirst = false;
  let sameEitherWay = false;
  let ambiguous = false;
  for (const sample of samples) {
    if (parseCsvDate(sample, 'iso')) {
      yearFirst = true;
      continue;
    }
    const mdy = parseCsvDate(sample, 'mdy');
    const dmy = parseCsvDate(sample, 'dmy');
    if (mdy && dmy) {
      if (mdy === dmy) sameEitherWay = true;
      else ambiguous = true;
    } else if (mdy) monthFirst = true;
    else if (dmy) dayFirst = true;
  }
  if (monthFirst && dayFirst) return null;
  if (monthFirst) return 'mdy';
  if (dayFirst) return 'dmy';
  if (ambiguous) return null;
  if (sameEitherWay) return 'mdy';
  return yearFirst ? 'iso' : null;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

const csvDatePattern = /^(\d{1,2}|\d{4})([/\-.])(\d{1,2})\2(\d{1,2}|\d{4})$/;
const csvTimestampPattern = /^(\d{4}-\d{2}-\d{2})[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/i;

function isCsvDateField(value: string) {
  return csvDatePattern.test(value) || csvTimestampPattern.test(value);
}

function shortYearNeedsCorrection(raw: string, reportingYear: number | undefined) {
  if (reportingYear === undefined) return false;
  const [, first, , , last] = csvDatePattern.exec(raw.trim()) ?? [];
  return first?.length !== 4 && last?.length === 2 && 2000 + Number(last) > reportingYear;
}

/** An ISO date, or null if the text is not a date in the given order. */
export function parseCsvDate(raw: string, order: DateOrder): string | null {
  const value = raw.trim();
  // A posting timestamp's offset describes its clock. Keep the calendar
  // date shown by the statement without converting it to UTC.
  const match = csvDatePattern.exec(value) ?? csvDatePattern.exec(csvTimestampPattern.exec(value)?.[1] ?? '');
  if (!match) return null;

  const [, a, , b, c] = match as unknown as [string, string, string, string, string];

  let year: number;
  let month: number;
  let day: number;

  if (a.length === 4) {
    if (c.length > 2) return null;
    year = Number(a);
    month = Number(b);
    day = Number(c);
  } else {
    if (order === 'iso' || c.length === 1) return null;
    year = Number(c);
    month = order === 'mdy' ? Number(a) : Number(b);
    day = order === 'mdy' ? Number(b) : Number(a);
    // Import callers with a reporting year screen out future expansions.
    if (year < 100) year += 2000;
  }

  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  // Reject a day that does not exist in that month rather than letting Date
  // roll it forward into the next one.
  const asDate = new Date(Date.UTC(year, month - 1, day));
  if (asDate.getUTCMonth() !== month - 1 || asDate.getUTCDate() !== day) return null;

  return `${year}-${pad(month)}-${pad(day)}`;
}

export type ParsedRow = {
  /** 1-based line number in the file, for error messages. */
  line: number;
  date: string;
  /** Original Apple Card transaction date used as matching evidence. */
  transactionDate?: string;
  description: string;
  amountCents: number;
  hidden?: boolean;
  originalDescription?: string;
  transferCandidate?: boolean;
};

export type RowProblem = { line: number; reason: string };
const ROW_WIDTH_PROBLEM = 'This row has a different number of columns from the header';

export type CsvSourceField = 'category' | 'note' | 'tag' | 'reportExclusion';

export type ParseResult = {
  rows: ParsedRow[];
  problems: RowProblem[];
  unassignedProblems?: RowProblem[];
  recoverableUnassignedRows?: ParsedRow[];
  fileProblem?: string;
  dateOrder: DateOrder | null;
  /** True when the order had to be assumed because the data did not prove it. */
  dateOrderAssumed: boolean;
  amountFormat?: CsvAmountFormat;
  amountFormatAssumed?: boolean;
  declaredCurrency?: string;
  /** Review metadata kept separate from the rows to be imported. */
  sourceReview?: {
    fieldsByLine: ReadonlyMap<number, ReadonlySet<CsvSourceField>>;
    skippedAllocations: number;
    categoryByLine?: Map<number, string>;
  };
  sourceScope?: { selected: number; otherAccounts: number; unassigned: number };
};

function csvFlag(raw: string | undefined) {
  const value = raw?.trim().toLowerCase() ?? '';
  if (['yes', 'true', '1'].includes(value)) return true;
  if (['', 'no', 'false', '0'].includes(value)) return false;
  return null;
}

function readCsvRowState(cells: readonly string[], mapping: ColumnMapping): { hidden: boolean; skip?: string; allocation?: true; pending?: true } {
  const read = (column?: number) => column === undefined ? undefined : cells[column];
  const hidden = csvFlag(read(mapping.hidden));
  if (read(mapping.splitOf)?.trim()) {
    return { hidden: false, allocation: true, skip: 'Split allocation skipped. Import the original transaction instead' };
  }
  const pendingText = read(mapping.pending)?.trim().toLowerCase();
  const pending = pendingText === 'pending' ? true : pendingText === 'posted' ? false : csvFlag(pendingText);
  if (pending === null || hidden === null) return { hidden: false, skip: 'Could not read the pending or hidden flag' };
  const rawStatus = read(mapping.status)?.trim() ?? '';
  const status = rawStatus.toLowerCase();
  if (pending || ['pending', 'authorized', 'authorised', 'processing'].includes(status)) {
    return { hidden, pending: true, skip: 'Pending transaction skipped. Import it after it posts' };
  }
  if (['void', 'voided', 'canceled', 'cancelled', 'declined', 'failed'].includes(status)) {
    return { hidden, skip: `${rawStatus} transaction skipped because it did not post` };
  }
  if (status && !['posted', 'cleared', 'settled', 'completed', 'complete'].includes(status)) {
    return { hidden, skip: `Unrecognized transaction status "${rawStatus}". Confirm it has posted in the source file` };
  }
  return { hidden };
}

const transferCategories = new Set(['transfer', 'transfers', 'internal transfer', 'account transfer', 'credit card payment', 'credit card payments']);
const categoryHeadings = new Set(['category', 'transaction category']);
const categoryKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();
const sourceFieldHeaders: Record<string, CsvSourceField> = {
  category: 'category', 'transaction category': 'category',
  note: 'note', notes: 'note', memo: 'note',
  tag: 'tag', tags: 'tag', labels: 'tag', 'transaction tags': 'tag',
  'ignored from': 'reportExclusion',
};
const emptyReportExclusions = new Set(['', 'no', 'false', 'none', '[]', '0', 'n/a', '-']);

function categoryLabel(raw: string) {
  const label = raw.trim();
  // Formulas and spreadsheet-escaped formulas are not category labels.
  return /^'?[\s\u200B-\u200F\u202A-\u202E\u2060]*[=＝]/u.test(label) ? '' : label;
}

type ImportCategoryGroup = CategoryGroupRow & { type: 'income' | 'expense' };

export type CsvCategorySuggestion = {
  source: string;
  lines: number[];
  category: CategoryRow;
  group: ImportCategoryGroup;
};

/** Suggest exact category matches for rows already approved for import. */
export function csvCategorySuggestions({
  approvedRows, categoryByLine, householdId, categories, groups,
}: {
  approvedRows: readonly ParsedRow[];
  categoryByLine: ReadonlyMap<number, string>;
  householdId: string;
  categories: readonly CategoryRow[];
  groups: readonly CategoryGroupRow[];
}): CsvCategorySuggestion[] {
  const groupsById = new Map(groups.filter((group) => group.household_id === householdId).map((group) => [group.id, group]));
  const byName = new Map<string, Pick<CsvCategorySuggestion, 'category' | 'group'> | null>();
  for (const category of categories) {
    const group = groupsById.get(category.group_id);
    if (category.household_id !== householdId || !group) continue;
    const name = categoryKey(category.name);
    if (!name) continue;
    if (!byName.has(name) && category.system_key === null && (group.type === 'income' || group.type === 'expense')) {
      byName.set(name, { category, group: group as ImportCategoryGroup });
    } else {
      // Even an ineligible category can make the source label ambiguous.
      byName.set(name, null);
    }
  }

  const suggestions = new Map<string, CsvCategorySuggestion>();
  for (const line of new Set(approvedRows.filter((row) => !row.transferCandidate).map(({ line }) => line))) {
    const source = categoryLabel(categoryByLine.get(line) ?? '');
    const name = categoryKey(source);
    const match = byName.get(name);
    if (!match || transferCategories.has(name)) continue;
    const suggestion = suggestions.get(name);
    if (suggestion) suggestion.lines.push(line);
    else suggestions.set(name, { ...match, source, lines: [line] });
  }
  return [...suggestions.values()];
}

/**
 * Turns a parsed grid into transaction rows.
 *
 * Bad rows become problems rather than throwing, so one malformed line in a
 * thousand does not cost the user the whole import.
 */
export function buildImportRows(
  grid: string[][],
  mapping: ColumnMapping,
  options: {
    dateOrder?: DateOrder; hasHeader?: boolean; currency?: string; amountSign?: AmountSign; amountFormat?: CsvAmountFormat;
    lines?: number[]; sourceAccountValue?: string; requireSourceAccount?: boolean; reportingYear?: number;
    confirmedRocketLines?: ReadonlySet<number>;
  } = {},
): ParseResult {
  const hasHeader = options.hasHeader ?? true;
  const body = hasHeader ? grid.slice(1) : grid;
  const offset = hasHeader ? 2 : 1;

  const header = hasHeader ? grid[0] ?? [] : undefined;
  const detectedMapping = detectColumns(header ?? []);
  mapping = { ...mapping };
  for (const role of [...PROTECTED_ROLES, 'currency'] as const) {
    if (detectedMapping[role] !== undefined) mapping[role] = detectedMapping[role];
  }
  const columnProblem = importColumnProblem(mapping, header);
  if (columnProblem) {
    return {
      rows: [],
      problems: [{ line: options.lines?.[0] ?? 1, reason: columnProblem }],
      fileProblem: columnProblem,
      dateOrder: null,
      dateOrderAssumed: false,
    };
  }

  const accountScope = hasHeader ? csvSourceAccounts(grid, mapping) : null;
  const sourceValue = options.sourceAccountValue ?? (accountScope?.groups.length === 1 && !options.requireSourceAccount && !accountScope.missingAccountDetails
    ? accountScope.groups[0]!.value : undefined);
  const selectedSource = accountScope?.groups.find(({ value }) => value === sourceValue);
  const unassignedProblems: RowProblem[] = [];
  const scopedRows = body.flatMap((cells, index) => {
    const line = options.lines?.[index + offset - 1] ?? index + offset;
    if (!accountScope) return [{ cells, line, rocketRecovery: false }];
    const rowSource = accountScope.sourceValue(cells);
    if (rowSource === undefined) {
      const reason = cells.length !== header?.length ? ROW_WIDTH_PROBLEM
        : cells[accountScope.column]?.trim() ? 'Missing account details needed to distinguish this source'
          : 'The mapped source account cell is blank';
      unassignedProblems.push({ line, reason });
      return options.confirmedRocketLines && options.currency && options.sourceAccountValue &&
        selectedSource && !selectedSource.ambiguous && accountScope.rocketReviewSource(cells) === sourceValue
        ? [{ cells, line, rocketRecovery: true }] : [];
    }
    return rowSource === sourceValue ? [{ cells, line, rocketRecovery: false }] : [];
  });
  if ((!accountScope && options.sourceAccountValue !== undefined) ||
    (accountScope && (!selectedSource || selectedSource.ambiguous))) {
    const groupCount = accountScope?.groups.length ?? 0;
    const reason = selectedSource?.ambiguous ? (header && isDetailedRocketStatement(header.map(normalizedHeader))
      ? 'This source combines different account types or other conflicting account details. Use a separate statement for each account.'
      : 'This source value matches multiple account names, numbers, or institutions. Choose a column that separates them or split the CSV by account.')
      : !accountScope ? 'Choose a source account column for this selection.'
      : groupCount > 1 ? 'This file contains more than one account. Choose a source account to import.'
        : groupCount ? 'Choose the source account to import.'
          : accountScope.missingAccountDetails ? 'No rows in this Rocket Money file can be assigned to an account.'
            : 'The source account column has no usable account values.';
    return {
      rows: [], problems: [{ line: options.lines?.[0] ?? 1, reason }], fileProblem: reason,
      dateOrder: null, dateOrderAssumed: false,
      ...(unassignedProblems.length ? { unassignedProblems } : {}),
    };
  }
  const isMinteaExport = isMinteaTransactionExport(header ?? []);
  const normalized = (header ?? []).map(normalizedHeader);
  const names = statementNames(normalized);
  const categoryColumns = normalized.flatMap((heading, column) => categoryHeadings.has(heading) ? [column] : []);
  const [categoryColumn] = categoryColumns;
  const reviewedCategoryColumn = categoryColumns.length === 1 && categoryColumn !== undefined && !Object.values(mapping).includes(categoryColumn)
    ? categoryColumn : undefined;
  const sourceFields = normalized.flatMap((heading, column) =>
    Object.hasOwn(sourceFieldHeaders, heading) && column !== mapping.description && column !== mapping.originalDescription
      ? [{ column, field: sourceFieldHeaders[heading]! }] : []);
  const linkedTransferColumn = isMinteaExport ? normalized.indexOf('linked transfer') : -1;
  const sourceText = (raw: string) => (isMinteaExport ? minteaExportText(raw) : raw).trim();
  const assignedRows = scopedRows.filter(({ rocketRecovery }) => !rocketRecovery);

  const dateColumn = mapping.date!;
  const amountColumns = (mapping.amount === undefined ? [mapping.debit, mapping.credit] : [mapping.amount])
    .flatMap((column) => column === undefined ? [] : [{ column, ...csvAmountHeaderCurrency(header?.[column] ?? '') }]);
  const commonAmountCode = amountColumns[0]?.labels[0];
  const declaredCurrency = commonAmountCode && currencyCodes.has(commonAmountCode) &&
    amountColumns.every(({ labels }) => labels.length === 1 && labels[0] === commonAmountCode) ? commonAmountCode : undefined;
  const destinationCurrency = options.currency?.trim().toUpperCase();
  const read = (cells: readonly string[], column: number | undefined) =>
    column === undefined ? '' : (cells[column] ?? '').trim();
  function currencyProblem(cells: readonly string[]) {
    const currency = read(cells, mapping.currency).toUpperCase();
    if (currency && !currencyCodes.has(currency)) return `Unknown row currency (${currency})`;
    const activeColumns = amountColumns.flatMap(({ column, labels, symbols }) => {
      const value = read(cells, column);
      if (!value || isCsvZero(value)) return [];
      return [{ labels, symbols: [...symbols, ...currencySymbols(value)] }];
    });
    const usedCurrencies = [...new Set(activeColumns.flatMap(({ labels }) => labels))];
    const unknownLabel = usedCurrencies.find((code) => !currencyCodes.has(code));
    if (unknownLabel) return `Unknown currency label (${unknownLabel}) in the amount header`;
    if (activeColumns.some(({ labels }) => labels.length > 1)) return 'An amount header contains conflicting currencies';
    if (usedCurrencies.length > 1) return 'This row combines amount columns with different currencies';
    const [headerCurrency] = usedCurrencies;
    if (currency && headerCurrency && currency !== headerCurrency) {
      return `The amount header currency (${headerCurrency}) differs from the row currency (${currency})`;
    }
    const statementCurrency = currency || headerCurrency;
    if (statementCurrency && destinationCurrency && statementCurrency !== destinationCurrency) {
      return `Currency ${statementCurrency} does not match the destination account (${destinationCurrency})`;
    }
    const rowCurrency = statementCurrency || destinationCurrency;
    return rowCurrency && activeColumns.some(({ symbols }) => !csvCurrencySymbolsMatch(symbols, rowCurrency))
      ? 'Amount symbol does not match the destination currency' : null;
  }

  function readAmount(cells: readonly string[], format: CsvAmountFormat): number | null {
    if (mapping.amount !== undefined) return parseCsvAmount(read(cells, mapping.amount), format);
    const readColumn = (column: number | undefined) => {
      const value = read(cells, column);
      return value ? parseCsvAmount(value, format) ?? (isCsvZero(value) ? 0 : null) : 0;
    };
    const debitCents = readColumn(mapping.debit);
    const creditCents = readColumn(mapping.credit);
    if (debitCents === null || creditCents === null || (debitCents !== 0 && creditCents !== 0)) return null;
    return debitCents ? -Math.abs(debitCents) : Math.abs(creditCents);
  }

  function readDescription(cells: readonly string[]) {
    const originalDescription = sourceText(cells[mapping.originalDescription ?? -1] ?? '');
    const statementName = names && mapping.description === names.display ? sourceText(cells[names.name] ?? '') : '';
    const description = sourceText(cells[mapping.description!] ?? '') || statementName || originalDescription;
    return { description, originalDescription };
  }

  const duplicateIds = new Set<string>();
  const idColumn = normalized.indexOf('id');
  const splitParentIds = idColumn !== -1 && mapping.splitOf !== undefined
    ? new Set(assignedRows.map(({ cells }) => read(cells, mapping.splitOf).toLowerCase()).filter(Boolean))
    : new Set<string>();
  const sourceAmountColumn = normalized.indexOf('amount');
  const ledgerAmountColumn = normalized.indexOf('ledger amount');
  if (isMinteaExport) {
    const seenIds = new Set<string>();
    for (const { cells } of assignedRows) {
      const id = read(cells, idColumn).toLowerCase();
      if (!id) continue;
      if (seenIds.has(id)) duplicateIds.add(id);
      seenIds.add(id);
    }
  }

  function minteaLedgerProblem(cells: readonly string[]) {
    if (!isMinteaExport) return undefined;
    const id = read(cells, idColumn).toLowerCase();
    if (duplicateIds.has(id)) return 'Duplicate transaction ID in this source account. Verify which row belongs in the file.';
    const parentId = read(cells, mapping.splitOf).toLowerCase();
    const ledgerAmount = read(cells, ledgerAmountColumn);
    if (parentId) {
      if (parentId === id) return 'Split of points to this row’s own ID. Check the original export.';
      return ledgerAmount ? 'Split of is filled in but Ledger amount is not blank. Check the original export.' : undefined;
    }
    if (!ledgerAmount) return 'This row is missing Ledger amount and may be a split allocation. Check the original export.';
    const ledgerCents = parseCsvAmount(ledgerAmount);
    if (ledgerCents === null) return 'Could not read Ledger amount. Check the original export.';
    const sourceCents = sourceAmountColumn === -1 ? ledgerCents : parseCsvAmount(read(cells, sourceAmountColumn));
    if (ledgerCents !== sourceCents || ledgerCents !== readAmount(cells, 'decimal-point')) {
      return 'Ledger amount does not match Amount. Check the original export and column mapping.';
    }
    return undefined;
  }

  const scopedBody = scopedRows.map((row) => {
    const { hidden, skip, allocation } = readCsvRowState(row.cells, mapping);
    const ledgerProblem = minteaLedgerProblem(row.cells);
    const dateProblem = shortYearNeedsCorrection(read(row.cells, dateColumn), options.reportingYear)
      ? 'This two-digit year reads as a future year. Use a four-digit year in the CSV.' : undefined;
    return { ...row, hidden, skip: ledgerProblem ?? skip ?? dateProblem, allocation: allocation && !ledgerProblem };
  });
  const fixedFormat = isMinteaExport ? 'decimal-point' : options.amountFormat;
  const usesDirection = mapping.amount !== undefined && options.amountSign === 'direction-column' && !isMinteaExport;
  const sampleFormats: CsvAmountFormat[] = fixedFormat ? [fixedFormat] : ['decimal-point', 'decimal-comma'];
  const sampleOrders: DateOrder[] = options.dateOrder ? [options.dateOrder] : ['mdy', 'dmy'];
  const formatSamples = scopedBody.filter(({ cells, skip, rocketRecovery }) => !rocketRecovery && !skip && (!header || cells.length === header.length) &&
    !currencyProblem(cells) && readDescription(cells).description &&
    (!usesDirection || csvDirection(read(cells, mapping.direction)) !== null) &&
    sampleOrders.some((order) => parseCsvDate(cells[dateColumn] ?? '', order)) &&
    sampleFormats.some((format) => Boolean(readAmount(cells, format))));
  const detected = detectDateOrder(formatSamples.map(({ cells }) => cells[dateColumn] ?? ''));
  const dateOrder = options.dateOrder ?? detected ?? 'mdy';
  const dateOrderAssumed = options.dateOrder === undefined && detected === null;
  const detectedFormat = isMinteaExport ? 'decimal-point' : detectCsvAmountFormat(formatSamples.flatMap(({ cells }) =>
    amountColumns.map(({ column }) => cells[column] ?? ''),
  ));
  const amountFormat = isMinteaExport ? 'decimal-point' : options.amountFormat ?? detectedFormat ?? 'decimal-point';
  const amountFormatAssumed = !isMinteaExport && options.amountFormat === undefined && detectedFormat === null;

  const rows: ParsedRow[] = [];
  const problems: RowProblem[] = [];
  const fieldsByLine = new Map<number, ReadonlySet<CsvSourceField>>();
  const categoryByLine = new Map<number, string>();
  let skippedAllocations = 0;

  const recoverableUnassignedRows: ParsedRow[] = [];
  const confirmedRocketLines = new Set<number>();
  scopedBody.forEach(({ cells, line, hidden, skip, allocation, rocketRecovery }) => {
    const rowProblems = rocketRecovery ? undefined : problems;
    if (hasHeader && cells.length !== grid[0]?.length) {
      rowProblems?.push({ line, reason: ROW_WIDTH_PROBLEM });
      return;
    }
    if (skip) {
      if (allocation && !rocketRecovery) skippedAllocations++;
      rowProblems?.push({ line, reason: skip });
      return;
    }
    const incompatibleCurrency = currencyProblem(cells);
    if (incompatibleCurrency) {
      rowProblems?.push({ line, reason: incompatibleCurrency });
      return;
    }
    const date = parseCsvDate(cells[dateColumn] ?? '', dateOrder);
    if (!date) {
      rowProblems?.push({ line, reason: `Could not read the date "${cells[dateColumn] ?? ''}"` });
      return;
    }

    const { description, originalDescription } = readDescription(cells);
    if (!description) {
      rowProblems?.push({ line, reason: 'No description' });
      return;
    }

    let amountCents = readAmount(cells, amountFormat);
    if (amountCents === null) {
      rowProblems?.push({ line, reason: mapping.amount === undefined ? 'Expected one valid debit or credit amount' : 'Could not read the amount' });
      return;
    }
    if (usesDirection) {
      const sign = csvDirection(read(cells, mapping.direction));
      if (sign === null) {
        rowProblems?.push({ line, reason: 'Could not read the direction. Use an explicit value such as debit or credit' });
        return;
      }
      amountCents = sign * Math.abs(amountCents);
    } else if (mapping.amount !== undefined && options.amountSign === 'positive-outflow' && !isMinteaExport) {
      amountCents = -amountCents;
    }
    if (amountCents === 0) {
      rowProblems?.push({ line, reason: 'Amount is zero' });
      return;
    }

    const transferCandidate = csvFlag(cells[linkedTransferColumn]) === true ||
      categoryColumns.some((column) => transferCategories.has(categoryKey(sourceText(cells[column] ?? ''))));
    const row: ParsedRow = { line, date, description, amountCents, ...(hidden ? { hidden: true } : {}),
      ...(originalDescription ? { originalDescription } : {}), ...(transferCandidate ? { transferCandidate: true } : {}) };
    if (rocketRecovery) {
      if (hidden || transferCandidate || dateOrderAssumed || amountFormatAssumed ||
          (mapping.amount !== undefined && options.amountSign === undefined)) return;
      recoverableUnassignedRows.push(row);
      if (!options.confirmedRocketLines?.has(line)) return;
      confirmedRocketLines.add(line);
    }
    rows.push(row);
    const fields = new Set<CsvSourceField>();
    for (const { column, field } of sourceFields) {
      const value = read(cells, column);
      if (value && (field !== 'reportExclusion' || !emptyReportExclusions.has(value.toLowerCase()))) fields.add(field);
    }
    if (fields.size) fieldsByLine.set(line, fields);
    if (!transferCandidate && !splitParentIds.has(read(cells, idColumn).toLowerCase())) {
      const category = categoryLabel(sourceText(cells[reviewedCategoryColumn ?? -1] ?? ''));
      if (category) categoryByLine.set(line, category);
    }
  });

  const remainingUnassigned = unassignedProblems.filter(({ line }) => !confirmedRocketLines.has(line));
  const sourceScope = accountScope ? {
    selected: assignedRows.length + confirmedRocketLines.size,
    otherAccounts: body.length - assignedRows.length - accountScope.unassigned,
    unassigned: remainingUnassigned.length,
  } : undefined;

  return { rows, problems, dateOrder, dateOrderAssumed, amountFormat, amountFormatAssumed, sourceScope,
    ...(remainingUnassigned.length ? { unassignedProblems: remainingUnassigned } : {}),
    ...(recoverableUnassignedRows.length ? { recoverableUnassignedRows } : {}),
    ...(declaredCurrency ? { declaredCurrency } : {}),
    ...(fieldsByLine.size || skippedAllocations ? { sourceReview: {
      fieldsByLine, skippedAllocations, ...(categoryByLine.size ? { categoryByLine } : {}),
    } } : {}) };
}

export function sumImportAmounts(rows: readonly Pick<ParsedRow, 'amountCents'>[]) {
  let inflow = 0n;
  let outflow = 0n;
  for (const { amountCents } of rows) {
    const amount = BigInt(amountCents);
    if (amount >= 0n) inflow += amount;
    else outflow -= amount;
  }
  return { inflow, outflow, net: inflow - outflow };
}

export type MatchCandidate = { date: string; amountCents: number };

export type ClassifiedRow = ParsedRow & { duplicate: boolean };

export type ImportPlan = {
  toImport: ParsedRow[];
  duplicates: ParsedRow[];
  /** The source updated a previously imported posting. Never a user-overridable match. */
  changedPostings?: ParsedRow[];
  possibleMatches: ParsedRow[];
  /** Server fingerprints for the possible matches in an ordinary CSV preview. */
  possibleMatchEvidence?: Readonly<Record<string, string>>;
  pendingMatches: (ParsedRow & { retryAfter?: string })[];
  rows: ClassifiedRow[];
};

/**
 * Decides which rows are already in the account.
 *
 * Matches on date and amount rather than description, because the case that
 * actually corrupts data is importing a bank's CSV into an account Plaid also
 * feeds: Plaid rewrites descriptions, so `PURCHASE AUTHORIZED ON 01/15 SQ
 * *BLUE BOT` and `Blue Bottle Coffee` are the same charge under two names, and
 * a description-based match would let it in twice.
 *
 * Counted as a multiset, so two genuine $5 coffees on one day both import when
 * the account holds one of them — the second is new, not a repeat.
 *
 * The trade-off is that two unrelated charges of the same amount on the same
 * day look identical here. Skipped rows are therefore reported with their
 * descriptions so the user can see exactly what was held back.
 */
export function planImport(
  rows: ParsedRow[],
  existing: MatchCandidate[],
): ImportPlan {
  const remaining = new Map<string, number>();
  const key = (candidate: MatchCandidate) =>
    `${candidate.date}|${candidate.amountCents}`;

  for (const candidate of existing) {
    const k = key(candidate);
    remaining.set(k, (remaining.get(k) ?? 0) + 1);
  }

  const classified: ClassifiedRow[] = rows.map((row) => {
    const k = key(row);
    const left = remaining.get(k) ?? 0;

    if (left > 0) {
      remaining.set(k, left - 1);
      return { ...row, duplicate: true };
    }
    return { ...row, duplicate: false };
  });

  return {
    rows: classified,
    toImport: classified.filter((row) => !row.duplicate),
    duplicates: classified.filter((row) => row.duplicate),
    possibleMatches: [],
    pendingMatches: [],
  };
}

/** The window to check for duplicates: the span the file itself covers. */
export function rowDateRange(
  rows: ParsedRow[],
): { start: string; end: string } | null {
  if (rows.length === 0) return null;
  const dates = rows.map((row) => row.date).sort();
  return { start: dates[0]!, end: dates[dates.length - 1]! };
}
