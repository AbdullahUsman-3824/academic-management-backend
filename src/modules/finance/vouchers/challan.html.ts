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

const GREEN = '#006837';
const PALE = '#eef7f1';
const COPY_GREEN = '#3f8a68';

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
  timezone?: string;
  dateFormat?: 'DD-MM-YYYY' | 'MM-DD-YYYY' | 'YYYY-MM-DD';
  currency?: string;
}

const DEFAULT_INSTITUTION: Required<ChallanInstitutionSettings> = {
  name: 'Institution', logo: '', address: '',
  contactEmail: '', contactPhone: '', websiteUrl: '',
  timezone: 'Asia/Karachi', dateFormat: 'YYYY-MM-DD', currency: 'PKR',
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

const styles = (logo: string) => `
  @page { size: A4 landscape; margin: 7mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: Arial, Helvetica, sans-serif;
    color: #111;
    background: #fff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border: 1.2pt solid ${GREEN};
    page-break-after: always;
    break-after: page;
  }
  .sheet:last-child { page-break-after: auto; break-after: auto; }
  .copy { padding: 2.4mm 2.6mm; }
  .copy + .copy { border-left: 0.6pt solid ${GREEN}; }
  .crest { width: 10mm; height: 10mm; margin: 0 auto 1mm; background: url("${esc(logo || LOGO_DATA_URI)}") center/contain no-repeat; }
  .college { text-align: center; color: ${GREEN}; font-weight: 700; text-transform: uppercase; font-size: 7.4pt; line-height: 1.2; }
  .affil { text-align: center; font-size: 5.4pt; color: #222; line-height: 1.4; margin-top: 1mm; }
  .rule { border-top: 0.7pt solid ${GREEN}; margin: 1.6mm 0 2mm; }
  .row { display: flex; gap: 1.6mm; margin-bottom: 1.7mm; }
  .fld { flex: 1; min-width: 0; }
  .fld label { color: ${GREEN}; font-weight: 700; font-size: 5.6pt; display: block; line-height: 1.25; }
  .val { border-bottom: 0.6pt solid #333; min-height: 3.8mm; font-size: 6.6pt; font-weight: 500; padding: 0 0.4mm; }
  .val.wrap { white-space: normal; word-break: break-all; }
  table { width: 100%; border-collapse: collapse; margin: 1.6mm 0; }
  th {
    background: ${PALE}; color: ${GREEN}; font-size: 5.8pt; text-transform: uppercase;
    border: 0.6pt solid ${GREEN}; padding: 1.1mm; text-align: center; font-weight: 700;
  }
  td { border: 0.6pt solid ${GREEN}; padding: 1.3mm 1mm; font-size: 6.4pt; height: 5mm; vertical-align: top; }
  td.amt { text-align: right; font-weight: 400; width: 30%; }
  .tot { display: flex; gap: 1.6mm; margin: 1.2mm 0; }
  .words, .bankline { margin-bottom: 1.6mm; }
  .sig { display: flex; gap: 2mm; margin-top: 4.2mm; }
  .sig > div { flex: 1; text-align: center; }
  .sigline { border-bottom: 0.6pt solid #333; height: 6.5mm; }
  .siglabel { font-size: 5.6pt; color: ${GREEN}; font-weight: 700; margin-top: 0.9mm; }
  .auth { margin-top: 3mm; text-align: center; }
  .auth .sigline { margin: 0 8mm; }
  .disclaimer { font-size: 5pt; color: #444; text-align: center; margin-top: 2mm; }
  .copylabel {
    text-align: center; color: ${COPY_GREEN}; font-weight: 600; text-transform: uppercase;
    font-size: 6.2pt; letter-spacing: 0.3pt; margin-top: 2.4mm;
  }
  @media screen { body { padding: 10mm; } .sheet { max-width: 283mm; margin: 0 auto 8mm; box-shadow: 0 1px 6px rgba(0,0,0,.18); } }
`;

function field(label: string, value: string | null | undefined): string {
  return `<div class="fld"><label>${esc(label)}</label><div class="val${
    value ? '' : ' blank'
  }">${esc(value ?? '')}</div></div>`;
}

function fullField(label: string, value: string | null | undefined): string {
  return `<div class="words"><label style="color:${GREEN};font-weight:700;font-size:5.6pt">${esc(
    label,
  )}</label><div class="val wrap">${esc(value ?? '')}</div></div>`;
}

/** One copy of the challan (identical content, different bottom label). */
function copyColumn(s: ChallanSnapshot, copyLabel: string, institution: Required<ChallanInstitutionSettings>): string {
  const lines = challanLines(s, institution.currency);
  const rows = lines
    .map(
      (l) =>
        `<tr><td>${esc(l.label)}</td><td class="amt">${esc(l.amount)}</td></tr>`,
    )
    .join('');

  const semesterValue =
    s.semesterNumber != null
      ? `Semester ${s.semesterNumber}${s.section ? ` - Section ${s.section}` : ''}`
      : s.section
        ? `Section ${s.section}`
        : '';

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

  return `<section class="copy">
  <div class="crest"></div>
  <div class="college">${esc(institution.name)}${institution.address ? `<br>${esc(institution.address)}` : ''}</div>
  <div class="affil">
    ${[institution.contactPhone, institution.contactEmail, institution.websiteUrl].filter(Boolean).map(esc).join(' | ')}
  </div>
  <div class="rule"></div>

  <div class="row">
    ${field('Challan No.', s.voucherNo)}
    ${field('Issue Date', fmtDate(s.issuedAt, institution))}
  </div>
  <div class="row">
    ${field('Student Name', s.student?.name)}
    ${field('Roll No.', s.student?.regNo)}
  </div>
  <div class="row">
    ${field("Father's Name", s.fatherName)}
    ${field('Session', s.sessionRange || s.session)}
  </div>
  <div class="row">
    ${field('Semester:', semesterValue)}
  </div>
  <div class="row">
    ${field('Registration No.:', s.student?.regNo)}
  </div>
  <div class="row">
    ${field('Mobile no.:', s.mobile)}
  </div>

  <table>
    <thead><tr><th>Description</th><th class="amt">Amount</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="tot">
    ${field('Total Fee:', totalFee)}
    ${field('Due Date:', fmtDate(s.dueDate ?? s.installment?.dueDate ?? s.validUntil, institution))}
  </div>
  <div class="tot">
    ${field('Late Fee (if any):', lateFee)}
    ${field('Net Payable:', netPayable)}
  </div>

  ${fullField('Amount in Words:', `${institution.currency} ${amountInWords(s.totalAmount)}`)}
  ${fullField('Bank / Branch:', bankBranch)}
  ${fullField('Account Number:', account)}

  <div class="sig">
    <div><div class="sigline"></div><div class="siglabel">Bank Stamp / Cashier</div></div>
    <div><div class="sigline"></div><div class="siglabel">Depositors Signature</div></div>
  </div>
  <div class="auth">
    <div class="sigline"></div>
    <div class="siglabel">Authorized Signature</div>
  </div>
  <div class="disclaimer">Valid only with official bank / college receipt.</div>
  <div class="copylabel">${esc(copyLabel)}</div>
</section>`;
}

function documentBody(sheets: string, title: string, logo: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(title)}</title>
<style>${styles(logo)}</style>
</head>
<body>
${sheets}
  <script>${PRINT_SCRIPT}</script>
</body>
</html>`;
}

/** One A4 landscape page holding the challan's four copies. */
function resolvedSettings(settings?: ChallanInstitutionSettings): Required<ChallanInstitutionSettings> {
  return { ...DEFAULT_INSTITUTION, ...settings };
}

export function renderChallanHtml(s: ChallanSnapshot, settings?: ChallanInstitutionSettings): string {
  const institution = resolvedSettings(settings);
  const sheet = `<div class="sheet">${COPIES.map((c) => copyColumn(s, c, institution)).join('')}</div>`;
  return documentBody(sheet, `Fee Challan ${s.voucherNo}`, institution.logo);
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
