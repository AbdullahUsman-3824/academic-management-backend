/**
 * Renders a printable challan as a self-contained HTML page. The frontend opens
 * this in a new tab and the browser "Print → Save as PDF" produces the challan.
 * Data comes from the voucher's frozen `snapshotJson`, so reprints are stable.
 */

export interface ChallanSnapshot {
  voucherNo: string;
  issuedAt: string;
  student: { name: string; regNo: string };
  batch: string;
  session: string;
  semesterNumber: number | null;
  installment: { sequence: number; dueDate: string | null } | null;
  components: Array<{ name: string; amount: string }>;
  amountDue: string;
  fineAmount: string;
  totalAmount: string;
  validFrom: string;
  validUntil: string;
  bank: {
    name?: string | null;
    branch?: string | null;
    iban?: string | null;
    channel?: string | null;
  };
}

const esc = (v: string | number | boolean | null | undefined): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const fmtDate = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().slice(0, 10);
};

const money = (v: string): string =>
  Number(v).toLocaleString('en-PK', { minimumFractionDigits: 2 });

export function renderChallanHtml(s: ChallanSnapshot): string {
  const componentRows = (s.components ?? [])
    .map(
      (c) => `<tr>
        <td>${esc(c.name)}</td>
        <td class="num">${money(c.amount)}</td>
      </tr>`,
    )
    .join('');

  const installmentLine = s.installment
    ? `<div class="muted">Installment #${esc(s.installment.sequence)}${
        s.installment.dueDate ? ` · due ${fmtDate(s.installment.dueDate)}` : ''
      }</div>`
    : `<div class="muted">Full fee challan</div>`;

  const fineRow =
    Number(s.fineAmount) > 0
      ? `<tr><td>Late fine</td><td class="num">${money(s.fineAmount)}</td></tr>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Fee Challan ${esc(s.voucherNo)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1a1a1a; margin: 0; padding: 24px; }
  .sheet { max-width: 720px; margin: 0 auto; border: 2px solid #1f3a5f; padding: 24px; }
  header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1f3a5f; padding-bottom: 12px; }
  h1 { font-size: 20px; margin: 0; color: #1f3a5f; }
  .subtitle { font-size: 12px; color: #555; }
  .challan-title { text-align: right; }
  .challan-title .label { font-size: 12px; letter-spacing: 1px; color: #555; }
  .challan-title .no { font-size: 16px; font-weight: 700; }
  section { margin-top: 18px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 24px; font-size: 14px; }
  .grid .k { color: #555; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 14px; }
  th, td { padding: 8px 10px; border-bottom: 1px solid #ddd; text-align: left; }
  th { background: #f4f6f9; }
  td.num, th.num { text-align: right; }
  tfoot td { font-weight: 700; border-top: 2px solid #1f3a5f; }
  .amount { font-size: 18px; font-weight: 700; color: #1f3a5f; }
  .validity { margin-top: 16px; padding: 10px 12px; background: #fff7e6; border: 1px solid #e0c27a; font-size: 13px; }
  .bank { font-size: 13px; margin-top: 14px; }
  .bank div { margin-bottom: 2px; }
  .muted { color: #666; font-size: 13px; }
  footer { margin-top: 20px; font-size: 11px; color: #777; text-align: center; }
  @media print { body { padding: 0; } .sheet { border-width: 1px; } }
</style>
</head>
<body>
  <div class="sheet">
    <header>
      <div>
        <h1>Muhammadan Law College</h1>
        <div class="subtitle">Fee Challan / Voucher</div>
      </div>
      <div class="challan-title">
        <div class="label">CHALLAN NO.</div>
        <div class="no">${esc(s.voucherNo)}</div>
        <div class="subtitle">Issued: ${fmtDate(s.issuedAt)}</div>
      </div>
    </header>

    <section>
      <div class="grid">
        <div><span class="k">Student:</span> <b>${esc(s.student.name)}</b></div>
        <div><span class="k">Registration No:</span> <b>${esc(s.student.regNo)}</b></div>
        <div><span class="k">Batch:</span> ${esc(s.batch)}</div>
        <div><span class="k">Session:</span> ${esc(s.session)}</div>
        <div><span class="k">Semester:</span> ${s.semesterNumber ?? '—'}</div>
        <div>${installmentLine}</div>
      </div>
    </section>

    <section>
      <table>
        <thead><tr><th>Fee component</th><th class="num">Amount (PKR)</th></tr></thead>
        <tbody>
          ${componentRows || `<tr><td>Total fee</td><td class="num">${money(s.amountDue)}</td></tr>`}
          ${fineRow}
        </tbody>
        <tfoot>
          <tr><td>Amount payable</td><td class="num amount">${money(s.totalAmount)}</td></tr>
        </tfoot>
      </table>
    </section>

    <div class="validity">
      <b>Valid:</b> ${fmtDate(s.validFrom)} &nbsp;to&nbsp; ${fmtDate(s.validUntil)}.
      Deposit before the expiry date; a late or expired challan must be reissued by the Finance Department.
    </div>

    <div class="bank">
      <div class="k"><b>Payment:</b> ${esc(s.bank.channel ?? 'Bank / Fee counter')}</div>
      ${s.bank.name ? `<div><b>Bank:</b> ${esc(s.bank.name)}</div>` : ''}
      ${s.bank.branch ? `<div><b>Branch:</b> ${esc(s.bank.branch)}</div>` : ''}
      ${s.bank.iban ? `<div><b>IBAN:</b> ${esc(s.bank.iban)}</div>` : ''}
    </div>

    <footer>This is a computer-generated challan and does not require a signature.</footer>
  </div>
  <script>window.onload = function () { setTimeout(function () { window.print(); }, 250); };</script>
</body>
</html>`;
}
