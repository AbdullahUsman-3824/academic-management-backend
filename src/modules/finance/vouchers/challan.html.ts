/**
 * Renders the college fee challan exactly as the client's finalized
 * "Muhammadan Law College — 4 Challans A4 Landscape" form: one A4 landscape
 * page per challan, four side-by-side copies (STUDENTS / BANK / ADMIN OFFICE /
 * COLLEGE), green form lines, crest on top, fixed DESCRIPTION rows and the
 * signature + disclaimer block.
 *
 * Only the VALUES come from the system; the wording and layout are the
 * client's and must not drift.
 */

import { LOGO_DATA_URI } from './challan.logo';

export interface ChallanSnapshot {
  voucherNo: string;
  issuedAt: string;
  student: { name: string; regNo: string };
  batch: string;
  session: string;
  semesterNumber: number | null;
  installment: { sequence: number; dueDate?: string | null } | null;
  components: Array<{ name: string; amount: string }>;
  amountDue: string;
  fineAmount: string;
  totalAmount: string;
  /** @deprecated legacy visibility window, kept so old snapshots still print. */
  validFrom?: string;
  /** @deprecated legacy visibility window, kept so old snapshots still print. */
  validUntil?: string;
  bank: {
    name?: string | null;
    branch?: string | null;
    iban?: string | null;
    channel?: string | null;
  };
  // --- Values for the client's form fields ---
  fatherName?: string | null;
  mobile?: string | null;
  section?: string | null;
  /** Batch year range, e.g. "2027-2031". */
  sessionRange?: string | null;
  /** The challan's payment deadline. */
  dueDate?: string | null;
  accountNumber?: string | null;
  /** Pre-computed DESCRIPTION rows; absent on older snapshots. */
  lines?: Array<{ label: string; amount: string }> | null;
}

const COPIES = [
  'STUDENTS COPY',
  'BANK COPY',
  'ADMIN OFFICE COPY',
  'COLLEGE COPY',
] as const;

/** The page's only script. The API's CSP allows it by hash. */
export const PRINT_SCRIPT =
  'window.onload = function () { setTimeout(function () { window.print(); }, 250); };';

const GREEN = '#087443';
const PALE = '#e8f2ec';
const GRID = '#aabdb2';

const esc = (v: string | number | boolean | null | undefined): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export interface ChallanInstitutionSettings {
  name?: string;
  logo?: string;
  address?: string;
  contactEmail?: string;
  contactPhone?: string;
  websiteUrl?: string;
  /** Lines printed under the college name, one per affiliation. */
  affiliations?: string;
  timezone?: string;
  dateFormat?: 'DD-MM-YYYY' | 'MM-DD-YYYY' | 'YYYY-MM-DD';
  currency?: string;
}

const DEFAULT_INSTITUTION: Required<ChallanInstitutionSettings> = {
  name: 'Muhammadan Law College Sahiwal',
  logo: '',
  address: '6-A Stadium Road, Sahiwal',
  contactEmail: '',
  contactPhone: '040-4221132, 0300-9693059',
  websiteUrl: '',
  affiliations:
    'Affiliated with University of the Punjab\nApproved by The Pakistan Bar Council',
  timezone: 'Asia/Karachi',
  dateFormat: 'DD-MM-YYYY',
  currency: 'PKR',
};

const fmtDate = (iso: string | null | undefined, settings: Required<ChallanInstitutionSettings>): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.timezone, day: '2-digit', month: '2-digit', year: 'numeric',
  }).formatToParts(d);
  const part = (key: string) => parts.find((item) => item.type === key)?.value ?? '';
  const formats = {
    'DD-MM-YYYY': `${part('day')}-${part('month')}-${part('year')}`,
    'MM-DD-YYYY': `${part('month')}-${part('day')}-${part('year')}`,
    'YYYY-MM-DD': `${part('year')}-${part('month')}-${part('day')}`,
  };
  return formats[settings.dateFormat];
};

const toPaisa = (v: string | number): number => Math.round(Number(v) * 100);

const money = (v: string | number, currency: string): string => {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(Number(v));
  } catch {
    return `${currency} ${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
};

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
];

/** Below one lakh, South-Asian numbering is the same as the Western one. */
function threeDigits(n: number): string {
  const parts: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds) parts.push(`${ONES[hundreds]} Hundred`);
  if (rest) {
    parts.push(rest < 20 ? ONES[rest] : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? ` ${ONES[rest % 10]}` : ''}`);
  }
  return parts.join(' ');
}

/**
 * Amount in words the way the form expects it: lakh / crore grouping, e.g.
 * 1,23,456.50 -> "One Lakh Twenty Three Thousand Four Hundred Fifty Six Rupees
 * and Fifty Paise Only".
 */
export function amountInWords(amount: string | number): string {
  const total = toPaisa(amount);
  if (!Number.isFinite(total) || total <= 0) return '';

  const rupees = Math.floor(total / 100);
  const paise = total % 100;

  const crore = Math.floor(rupees / 1_00_00_000);
  const lakh = Math.floor((rupees % 1_00_00_000) / 1_00_000);
  const thousand = Math.floor((rupees % 1_00_000) / 1_000);
  const rest = rupees % 1_000;

  const chunks: string[] = [];
  if (crore) chunks.push(`${threeDigits(crore)} Crore`);
  if (lakh) chunks.push(`${threeDigits(lakh)} Lakh`);
  if (thousand) chunks.push(`${threeDigits(thousand)} Thousand`);
  if (rest) chunks.push(threeDigits(rest));

  let words = `${chunks.join(' ')} Rupees`;
  if (paise) words += ` and ${threeDigits(paise)} Paise`;
  return `${words.replace(/\s+/g, ' ').trim()} Only`;
}

/**
 * The DESCRIPTION rows. New challans carry them pre-computed in `lines`
 * (prorated from the fee plan's rows by the service). This fallback exists for
 * snapshots issued before that: the plan's own components are prorated to the
 * amount this challan collects, so an installment challan never repeats a
 * component in full.
 */
function challanLines(s: ChallanSnapshot, currency: string): Array<{ label: string; amount: string }> {
  if (s.lines?.length) {
    return s.lines.map((l) => ({
      label: l.label,
      // Stored snapshots keep plain numbers; the form always shows separators.
      amount:
        l.amount && Number.isFinite(Number(l.amount))
          ? money(l.amount, currency)
          : l.amount,
    }));
  }

  const rows = (s.components ?? [])
    .map((c) => ({ name: c.name, paisa: toPaisa(c.amount) }))
    .filter((c) => c.paisa > 0);
  const duePaisa = toPaisa(s.amountDue);
  const finePaisa = toPaisa(s.fineAmount ?? '0');

  const tail = [
    { label: 'Fine', amount: finePaisa ? money(finePaisa / 100, currency) : '' },
    { label: 'Arrears (any)', amount: '' },
  ];

  if (rows.length === 0) {
    return [
      { label: 'Semester Fee', amount: money(duePaisa / 100, currency) },
      ...tail,
    ];
  }

  const basePaisa = rows.reduce((sum, c) => sum + c.paisa, 0);
  const shares = rows.map((c) => Math.floor((c.paisa * duePaisa) / basePaisa));
  let leftover = duePaisa - shares.reduce((a, b) => a + b, 0);
  for (let i = shares.length - 1; i >= 0 && leftover > 0; i--) {
    shares[i] += 1;
    leftover -= 1;
  }

  return [
    ...rows.map((c, i) => ({
      label: c.name,
      amount: money(shares[i] / 100, currency),
    })),
    ...tail,
  ];
}

/** Arial advance widths (thousandths of an em) for the characters a challan prints. */
const CHAR_EM: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 191,
  '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500,
  K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611,
  U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  '[': 278, '\\': 278, ']': 278, '^': 469, '_': 556, '`': 333,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222,
  k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278,
  u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
  '{': 334, '|': 260, '}': 334, '~': 584,
};

/** Rough Arial width of a string in points. */
const textWidth = (text: string, size: number): number => {
  let em = 0;
  for (const ch of text) em += (CHAR_EM[ch] ?? (/[0-9]/.test(ch) ? 556 : 556)) / 1000;
  return em * size;
};

const VALUE_SIZE = 6.5;
const NET_SIZE = 16;

/** Largest font size (down to 3.3pt) that keeps a value inside its form line. */
function fitSize(text: string, lineWidth: number): number {
  const available = lineWidth - 1.5;
  const width = textWidth(text, VALUE_SIZE);
  if (width <= available) return VALUE_SIZE;
  return Math.max(3.3, Math.floor((VALUE_SIZE * available * 10) / width) / 10);
}

/** Largest bold size (down to 7pt) that keeps the net amount inside its band. */
function netAmountSize(text: string, maxWidth: number): number {
  const width = textWidth(text, NET_SIZE) * 1.07;
  if (width <= maxWidth) return NET_SIZE;
  return Math.max(7, Math.floor((NET_SIZE * maxWidth * 10) / width) / 10);
}

function valueSpan(text: string | null | undefined, lineWidth: number): string {
  const value = String(text ?? '').trim();
  if (!value) return '';
  return `<span class="fv" style="font-size:${fitSize(value, lineWidth).toFixed(1)}pt">${esc(value)}</span>`;
}

type Tone = 'gray' | 'green';

/** An underlined blank of the form, with the value written above it. */
function fill(text: string | null | undefined, width: number, tone: Tone, marginLeft?: number): string {
  return `<span class="fil ${tone}" style="width:${width}pt${
    marginLeft ? `;margin-left:${marginLeft}pt` : ''
  }">${valueSpan(text, width)}</span>`;
}

const styles = (logo: string) => `
  @page { size: A4 landscape; margin: 7mm 5.5mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: Arial, Helvetica, sans-serif;
    font-size: 8pt;
    color: #222;
    background: #fff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    width: 286mm;
    min-height: 195.8mm;
    border: 1pt solid ${GREEN};
    page-break-after: always;
    break-after: page;
  }
  .sheet:last-child { page-break-after: auto; break-after: auto; }
  .copy {
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: 0 5.8pt 1.95pt 3pt;
  }
  .copy + .copy { border-left: 1pt solid ${GREEN}; }
  .crest {
    width: 28.4pt;
    height: 27.2pt;
    margin: 3.35pt auto 0;
    background: url("${esc(logo || LOGO_DATA_URI)}") center/contain no-repeat;
  }
  .college {
    margin-top: 1.65pt;
    text-align: center;
    color: ${GREEN};
    font-weight: 700;
    text-transform: uppercase;
    font-size: 12pt;
    line-height: 13.4pt;
  }
  .affil { margin-top: -0.6pt; text-align: center; color: #000; font-size: 9pt; line-height: 10.3pt; }
  .contact { margin-top: -0.65pt; text-align: center; color: #555; font-size: 8pt; line-height: 9pt; }
  .nw { white-space: nowrap; }
  .r { display: flex; align-items: flex-start; }
  .r2 { margin-top: 2.94pt; }
  .r2 + .r2 { margin-top: 1.6pt; }
  .lb { flex: none; color: ${GREEN}; font-weight: 700; line-height: 8.64pt; }
  .lc { width: 49.1pt; }
  .rc { width: 37.4pt; margin-left: 3.8pt; }
  .fil {
    flex: none;
    position: relative;
    height: 7.96pt;
    border-bottom: 0.8pt solid #555;
  }
  .fil.green { border-bottom-color: ${GREEN}; }
  .fv {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0.2pt;
    display: flex;
    justify-content: center;
    white-space: nowrap;
    line-height: 1;
    font-weight: 400;
    color: #000;
  }
  .sem { margin-top: 1.6pt; }
  .reg { margin-top: 8.64pt; }
  .mob { margin-top: 9.12pt; }
  .items {
    width: 100%;
    margin-top: 17.5pt;
    border-collapse: collapse;
    table-layout: fixed;
    border-left: 0.5pt solid ${GRID};
    border-right: 0.5pt solid ${GRID};
  }
  .items th {
    height: 19.7pt;
    padding: 1pt 1pt 0;
    vertical-align: top;
    background: ${PALE};
    color: ${GREEN};
    font-size: 8pt;
    font-weight: 700;
    text-transform: uppercase;
    text-align: center;
    border-bottom: 0.5pt solid ${GRID};
  }
  .items td {
    height: var(--row-h, 20.4pt);
    padding: 0 1pt 1.4pt;
    vertical-align: bottom;
    font-size: 8pt;
    font-weight: 400;
    color: #222;
    border-bottom: 0.5pt solid ${GRID};
  }
  .items th + th, .items td + td { border-left: 0.5pt solid ${GRID}; }
  .items td.amt { text-align: right; }
  .items.dense td { font-size: 7pt; padding-bottom: 0.5pt; }
  .t1 { margin-top: 13.6pt; }
  .t2 { margin-top: 6.9pt; }
  .net {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4pt;
    margin-top: 6.8pt;
    padding: 3pt 5pt 3pt 4.5pt;
    background: ${PALE};
    border: 0.9pt solid ${GREEN};
    border-radius: 1.2pt;
  }
  .net .nl {
    flex: none;
    color: ${GREEN};
    font-size: 8pt;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.25pt;
    line-height: 1;
  }
  .net .na {
    flex: none;
    color: ${GREEN};
    font-weight: 700;
    line-height: 1;
    white-space: nowrap;
  }
  .fl { margin-top: 8.2pt; }
  .fl.words { margin-top: 8.6pt; }
  .fl .lb { display: block; }
  .fl .ul {
    position: relative;
    width: 146.4pt;
    height: 0;
    margin-top: 7.6pt;
    border-top: 0.6pt solid #555;
  }
  .fl .ul.dark { border-top: 0.8pt solid #222; }
  .fl .ul .fv { bottom: 0.5pt; }
  .end { margin-top: auto; }
  .sigs { display: flex; margin-left: 10.74pt; gap: 13.35pt; }
  .sigcol { width: 79.92pt; text-align: center; }
  .sigline { height: 0; border-top: 0.6pt solid #666; }
  .siglabel { color: #555; line-height: 8.64pt; }
  .auth { margin-top: 25.96pt; text-align: center; }
  .auth .sigline { width: 115.4pt; margin: 0 auto; }
  .disclaimer { margin-top: 0.4pt; text-align: center; color: #555; line-height: 8.64pt; }
  .copylabel {
    margin-top: 8.66pt;
    text-align: center;
    color: ${GREEN};
    font-weight: 700;
    text-transform: uppercase;
    line-height: 8.64pt;
  }
  @media screen {
    body { padding: 10mm; }
    .sheet { margin: 0 auto 8mm; box-shadow: 0 1px 6px rgba(0, 0, 0, 0.18); }
  }
`;

/** One copy of the challan (identical content, different bottom label). */
function copyColumn(s: ChallanSnapshot, copyLabel: string, institution: Required<ChallanInstitutionSettings>): string {
  const lines = challanLines(s, institution.currency);
  const rows = lines
    .map(
      (l) =>
        `<tr><td>${esc(l.label)}</td><td class="amt">${esc(l.amount)}</td></tr>`,
    )
    .join('');

  const affiliations = (institution.affiliations ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(esc)
    .join('<br>');

  const phoneHtml = institution.contactPhone?.trim()
    ? `Ph: ${institution.contactPhone
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => `<span class="nw">${esc(part)}</span>`)
        .join(', ')}`
    : '';
  const contact = [
    esc(institution.address),
    phoneHtml,
    esc(institution.contactEmail),
    esc(institution.websiteUrl),
  ]
    .filter(Boolean)
    .join(' | ');

  const semesterValue =
    s.semesterNumber != null
      ? `${s.semesterNumber}${s.section ? ` - ${s.section}` : ''}`
      : s.section ?? '';

  const totalFee = money(
    (toPaisa(s.amountDue) / 100).toFixed(2),
    institution.currency,
  );
  const lateFee = toPaisa(s.fineAmount)
    ? money(s.fineAmount, institution.currency)
    : '';
  const netPayable = money(s.totalAmount, institution.currency);
  const bankBranch = [s.bank?.name, s.bank?.branch].filter(Boolean).join(' / ');
  const account = s.accountNumber ?? s.bank?.iban ?? '';
  const dueDate = fmtDate(s.dueDate ?? s.installment?.dueDate ?? s.validUntil, institution);
  const words = amountInWords(s.totalAmount);
  const amountInWordsValue = words ? `${institution.currency} ${words}` : '';
  // Four DESCRIPTION rows sit at the form's 20.4pt; everything above the
  // signature block leaves ~96pt for rows, so longer lists share it instead
  // of spilling the sheet onto a second page. Past nine rows the type steps
  // down a point so the rows can get shorter still.
  const dense = lines.length > 9;
  const rowH = Math.min(20.4, Math.max(dense ? 8.7 : 10.5, 96 / lines.length));

  return `<section class="copy">
  <div class="crest"></div>
  <div class="college">${esc(institution.name)}</div>
  <div class="affil">${affiliations}</div>
  <div class="contact">${contact}</div>

  <div class="r r2">
    <span class="lb lc">Challan No.</span>${fill(s.voucherNo, 53.4, 'gray')}
    <span class="lb rc">Issue Date</span>${fill(fmtDate(s.issuedAt, institution), 40.3, 'gray')}
  </div>
  <div class="r r2">
    <span class="lb lc">Student Name</span>${fill(s.student?.name, 53.4, 'gray')}
    <span class="lb rc">Roll No.</span>${fill(s.student?.regNo, 40.3, 'gray')}
  </div>
  <div class="r r2">
    <span class="lb lc">Father's Name</span>${fill(s.fatherName, 53.4, 'gray')}
    <span class="lb rc">Session</span>${fill(s.sessionRange || s.session, 40.3, 'gray')}
  </div>
  <div class="r sem">
    <span class="lb">Semester:</span>${fill(semesterValue, 39.84, 'green', 2.7)}
  </div>
  <div class="r reg">
    <span class="lb">Registration No.:</span>${fill(s.student?.regNo, 75.84, 'green', 2.3)}
  </div>
  <div class="r mob">
    <span class="lb">Mobile no.:</span>${fill(s.mobile, 102.24, 'green', 1.2)}
  </div>

  <table class="items${dense ? ' dense' : ''}" style="--row-h:${rowH.toFixed(2)}pt">
    <colgroup><col style="width:69%" /><col style="width:31%" /></colgroup>
    <thead><tr><th>Description</th><th>Amount</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="r t1">
    <span class="lb">Total Fee:</span>${fill(totalFee, 62.2, 'green', 1)}
    <span class="lb" style="margin-left:2.5pt">Due Date:</span>${fill(dueDate, 44.44, 'green', 2.3)}
  </div>
  <div class="r t2">
    <span class="lb">Late Fee (if any):</span>${fill(lateFee, 62.2, 'green', 2.9)}
  </div>
  <div class="net">
    <span class="nl">Net Payable</span>
    <span class="na" style="font-size:${netAmountSize(netPayable, 114).toFixed(1)}pt">${esc(netPayable)}</span>
  </div>

  <div class="fl words">
    <div class="lb">Amount in Words:</div>
    <div class="ul dark">${valueSpan(amountInWordsValue, 146.4)}</div>
  </div>
  <div class="fl">
    <div class="lb">Bank / Branch:</div>
    <div class="ul">${valueSpan(bankBranch, 146.4)}</div>
  </div>
  <div class="fl">
    <div class="lb">Account Number:</div>
    <div class="ul">${valueSpan(account, 146.4)}</div>
  </div>

  <div class="end">
    <div class="sigs">
      <div class="sigcol"><div class="sigline"></div><div class="siglabel">Bank Stamp / Cashier</div></div>
      <div class="sigcol"><div class="sigline"></div><div class="siglabel">Depositors Signature</div></div>
    </div>
    <div class="auth">
      <div class="sigline"></div>
      <div class="siglabel">Authorized Signature</div>
    </div>
    <div class="disclaimer">Valid only with official bank / college receipt.</div>
    <div class="copylabel">${esc(copyLabel)}</div>
  </div>
</section>`;
}

function documentBody(
  sheets: string,
  title: string,
  logo: string,
  autoPrint = true,
): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(title)}</title>
<style>${styles(logo)}</style>
</head>
<body>
${sheets}${autoPrint ? `\n  <script>${PRINT_SCRIPT}</script>` : ''}
</body>
</html>`;
}

/** One A4 landscape page holding the challan's four copies. */
function resolvedSettings(settings?: ChallanInstitutionSettings): Required<ChallanInstitutionSettings> {
  return { ...DEFAULT_INSTITUTION, ...settings };
}

export function renderChallanHtml(
  s: ChallanSnapshot,
  settings?: ChallanInstitutionSettings,
  options?: { autoPrint?: boolean },
): string {
  const institution = resolvedSettings(settings);
  const sheet = `<div class="sheet">${COPIES.map((c) => copyColumn(s, c, institution)).join('')}</div>`;
  return documentBody(
    sheet,
    `Fee Challan ${s.voucherNo}`,
    institution.logo,
    options?.autoPrint ?? true,
  );
}

/** Bulk print: one page (four copies) per challan. */
export function renderChallansHtml(
  list: ChallanSnapshot[],
  title = 'Fee Challans',
  settings?: ChallanInstitutionSettings,
): string {
  const institution = resolvedSettings(settings);
  const sheets = list
    .map(
      (s) =>
        `<div class="sheet">${COPIES.map((c) => copyColumn(s, c, institution)).join('')}</div>`,
    )
    .join('\n');
  return documentBody(sheets, `${title} (${list.length})`, institution.logo);
}
