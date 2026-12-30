import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma, FeeVoucher } from '../../../generated/prisma/client';
import {
  PaymentStatus,
  VoucherStatus,
  VoucherType,
  FeeRecordStatus,
  InstallmentStatus,
} from '../../../generated/prisma/enums';
import { IssueVoucherDto } from './dto/issue-voucher.dto';
import { IssueCustomVoucherDto } from './dto/issue-custom-voucher.dto';
import { ReissueVoucherDto } from './dto/reissue-voucher.dto';
import { ApplyFineDto, DecideWaiverDto } from './dto/apply-fine.dto';
import { QueryVouchersDto } from './dto/query-vouchers.dto';
import {
  ClassBlockDto,
  ClassIssueDto,
  ClassScopeDto,
} from './dto/class-vouchers.dto';
import { amountToPaisa, paisaToAmount } from '../common/money.util';
import {
  assertFineWithinCap,
  computeFinePaisa,
  generateVoucherNo,
  parseDueDate,
} from '../common/voucher.util';
import {
  buildChallanSnapshot,
  CHALLAN_RECORD_INCLUDE,
} from '../common/challan.util';
import {
  changeFine,
  planCustomInstallment,
  recordRemainingPaisa,
  unpaidFinePaisa,
} from '../common/balance.util';
import { isAdmin } from '../common/actor.util';
import { syncChallans } from '../common/challan-sync.util';
import {
  renderChallanHtml,
  renderChallansHtml,
  type ChallanSnapshot,
  type ChallanInstitutionSettings,
} from './challan.html';
import { auditEntry } from '../common/audit.util';
import { lockFeeRecord, lockFeeRecords } from '../common/fee-record-lock.util';
import { VoucherExpiryService } from '../common/voucher-expiry.service';
import {
  loadInstitutionConfig,
  loadPaymentAccount,
  startOfInstitutionDay,
} from '../../system-settings/institution-config.util';

type RecordWithDetails = Prisma.StudentFeeRecordGetPayload<{
  include: typeof CHALLAN_RECORD_INCLUDE;
}>;

/** Clears a fine waiver nobody has decided on yet. */
const NO_WAIVER = {
  waiverFineAmount: null,
  waiverRequestedById: null,
  waiverRequestedAt: null,
  waiverReason: null,
} as const;

@Injectable()
export class VouchersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly expiry: VoucherExpiryService = new VoucherExpiryService(
      prisma,
    ),
  ) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /finance/vouchers
  async findAll(query: QueryVouchersDto) {
    // Keep the persisted statuses current even between sweeps so the EXPIRED
    // filter never misses a challan whose window just closed.
    await this.expireOverdueVouchers();

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.FeeVoucherWhereInput = {
      ...(query.studentFeeRecordId && {
        studentFeeRecordId: query.studentFeeRecordId,
      }),
      ...(query.studentId && {
        studentFeeRecord: { studentId: query.studentId },
      }),
      ...(query.installmentId && { installmentId: query.installmentId }),
      ...(query.status && { status: query.status }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.feeVoucher.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          studentFeeRecord: {
            select: {
              id: true,
              netAmount: true,
              fineAmount: true,
              paidAmount: true,
              student: {
                select: { id: true, stdRegNumber: true, firstName: true, lastName: true },
              },
            },
          },
          installment: {
            select: {
              id: true,
              sequence: true,
              amount: true,
              fineAmount: true,
              paidAmount: true,
            },
          },
          payments: {
            where: {
              status: { in: [PaymentStatus.VERIFIED, PaymentStatus.PENDING] },
            },
            select: { amount: true, status: true },
          },
        },
      }),
      this.prisma.feeVoucher.count({ where }),
    ], { timeout: 20_000 });

    // Expiry is derived on read as well: a challan nobody paid past its due
    // date is EXPIRED even if a concurrent sweep has not persisted it yet, so
    // the desk can reissue it with the late fine.
    const today = await this.expiry.startOfToday();
    const withStatus = data.map(({ payments, ...v }) => {
      const balance = this.targetBalance(v.studentFeeRecord, v.installment);
      const sumOf = (status: PaymentStatus) =>
        paisaToAmount(
          payments
            .filter((p) => p.status === status)
            .reduce((sum, p) => sum + amountToPaisa(p.amount), 0),
        );
      return {
        ...v,
        effectiveStatus: this.expiry.effectiveStatus(v, today),
        // Verified money received against this challan, money recorded but not
        // approved yet, and what is owed until that approval.
        receivedAmount: sumOf(PaymentStatus.VERIFIED),
        pendingAmount: sumOf(PaymentStatus.PENDING),
        remainingAmount: paisaToAmount(
          balance.amountDuePaisa + balance.fineOwedPaisa,
        ),
      };
    });

    return {
      data: withStatus,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  // GET /finance/vouchers/:id
  async findOne(id: string) {
    await this.expireOverdueVouchers();

    const voucher = await this.prisma.feeVoucher.findUnique({
      where: { id },
      include: {
        studentFeeRecord: {
          select: {
            id: true,
            student: {
              select: { id: true, stdRegNumber: true, firstName: true, lastName: true },
            },
          },
        },
        installment: { select: { id: true, sequence: true, amount: true } },
        reissuedFrom: { select: { id: true, voucherNo: true } },
      },
    });
    if (!voucher) throw new NotFoundException('Voucher not found');
    return {
      ...voucher,
      effectiveStatus: this.expiry.effectiveStatus(voucher, await this.expiry.startOfToday()),
    };
  }

  // POST /finance/vouchers/issue
  async issue(dto: IssueVoucherDto, actorId?: string): Promise<FeeVoucher> {
    const record = await this.loadRecord(dto.studentFeeRecordId);
    if (!record) throw new NotFoundException('Fee record not found');
    if (record.status === 'CANCELLED') {
      throw new BadRequestException('Cannot issue a challan for a cancelled fee record');
    }

    let installment: RecordWithDetails['installments'][number] | null = null;
    if (dto.installmentId) {
      installment =
        record.installments.find((i) => i.id === dto.installmentId) ?? null;
      if (!installment) {
        throw new BadRequestException('Installment does not belong to this fee record');
      }
      if (installment.status === 'PAID') {
        throw new BadRequestException('That installment is already paid');
      }
    }

    // A fine still owed (e.g. from a cancelled reissue) stays on the new challan.
    const balance = this.targetBalance(record, installment);
    const amountDuePaisa = balance.amountDuePaisa;
    const finePaisa =
      dto.fineAmount != null
        ? amountToPaisa(dto.fineAmount)
        : balance.fineOwedPaisa;
    await this.assertNoSilentWaiver(finePaisa, balance.fineOwedPaisa, actorId);
    assertFineWithinCap(record.fineCap, finePaisa, balance.fineOwedPaisa);

    if (amountDuePaisa + finePaisa <= 0) {
      throw new BadRequestException('Nothing is due to issue a challan for');
    }

    const dueDate = parseDueDate(dto.dueDate, await this.expiry.startOfToday());

    const totalPaisa = amountDuePaisa + finePaisa;
    const year = dueDate.getUTCFullYear();
    const bank = await loadPaymentAccount(this.prisma);

    const issuedByName = await this.actorName(actorId);

    for (let attempt = 0; attempt < 5; attempt++) {
      const voucherNo = await this.nextVoucherNo(year, attempt);

      try {
        return await this.prisma.$transaction(async (tx) => {
          // Takes the record lock, so the live check below cannot be raced.
          await this.saveTargetFine(tx, record, installment, finePaisa);
          const live = await this.findLive(tx, record.id, installment?.id ?? null);
          if (live) {
            throw new ConflictException(
              `An active challan (${live.voucherNo}) already exists for this fee; reissue it instead`,
            );
          }
          const voucher = await this.createChallan(tx, record, installment, {
            voucherNo,
            amountDuePaisa,
            finePaisa,
            dueDate,
            bank,
            actorId,
            issuedByName,
          });
          await tx.auditLog.create({
            data: auditEntry({
              entity: 'FeeVoucher',
              entityId: voucher.id,
              action: 'issue',
              actorId,
              amount: paisaToAmount(totalPaisa),
              afterJson: {
                voucherNo,
                installmentId: installment?.id ?? null,
                fineAmount: paisaToAmount(finePaisa),
                fineOwedBefore: paisaToAmount(balance.fineOwedPaisa),
                dueDate: dueDate.toISOString(),
              },
            }),
          });
          return voucher;
        });
      } catch (e) {
        if (this.isUnique(e)) continue;
        throw e;
      }
    }
    throw new ConflictException('Could not allocate a unique challan number');
  }

  // POST /finance/vouchers/issue-custom
  /**
   * A challan for the amount one student can pay now. Their installment is cut
   * (or raised) to exactly that amount and the difference moves to the next
   * installments, so the fee as a whole stays the same. An open challan for the
   * same money is replaced; its late fine stays owed.
   */
  async issueCustom(
    dto: IssueCustomVoucherDto,
    actorId?: string,
  ): Promise<FeeVoucher> {
    const dueDate = parseDueDate(dto.dueDate, await this.expiry.startOfToday());
    const bank = await loadPaymentAccount(this.prisma);
    const issuedByName = await this.actorName(actorId);

    for (let attempt = 0; attempt < 5; attempt++) {
      const voucherNo = await this.nextVoucherNo(
        dueDate.getUTCFullYear(),
        attempt,
      );
      try {
        return await this.prisma.$transaction(
          (tx) =>
            this.issueCustomLocked(tx, dto, {
              voucherNo,
              dueDate,
              bank,
              actorId,
              issuedByName,
            }),
          { timeout: 60_000 },
        );
      } catch (e) {
        if (this.isUnique(e)) continue;
        throw e;
      }
    }
    throw new ConflictException('Could not allocate a unique challan number');
  }

  // GET /finance/vouchers/:id/reissue-preview
  /**
   * What reissuing this challan right now would cost: outstanding amount, the
   * late fine accrued so far, and the new total. Mirrors `reissue` so the desk
   * sees the same figures the transaction will use.
   */
  async reissuePreview(id: string) {
    const original = await this.prisma.feeVoucher.findUnique({
      where: { id },
    });
    if (!original) throw new NotFoundException('Voucher not found');
    this.assertReissuable(original);

    const record = await this.loadRecord(original.studentFeeRecordId);
    if (!record) throw new NotFoundException('Fee record not found');

    const installment =
      record.installments.find((i) => i.id === original.installmentId) ?? null;
    const { amountDuePaisa, fineOwedPaisa } = this.targetBalance(
      record,
      installment,
      original,
    );
    if (amountDuePaisa + fineOwedPaisa <= 0) {
      throw new BadRequestException('Nothing is due to reissue a challan for');
    }

    const today = await this.expiry.startOfToday();
    const finePaisa = this.withLateFine(record, original, fineOwedPaisa, today);

    return {
      amountDue: paisaToAmount(amountDuePaisa),
      fineAmount: paisaToAmount(finePaisa),
      totalAmount: paisaToAmount(amountDuePaisa + finePaisa),
      dueDate: original.dueDate.toISOString(),
    };
  }

  // POST /finance/vouchers/:id/reissue
  async reissue(id: string, dto: ReissueVoucherDto, actorId?: string) {
    const original = await this.prisma.feeVoucher.findUnique({
      where: { id },
    });
    if (!original) throw new NotFoundException('Voucher not found');
    this.assertReissuable(original);

    const record = await this.loadRecord(original.studentFeeRecordId);
    if (!record) throw new NotFoundException('Fee record not found');

    const installment =
      record.installments.find((i) => i.id === original.installmentId) ?? null;
    const { amountDuePaisa, fineOwedPaisa } = this.targetBalance(
      record,
      installment,
      original,
    );

    if (amountDuePaisa + fineOwedPaisa <= 0) {
      throw new BadRequestException('Nothing is due to reissue a challan for');
    }

    const today = await this.expiry.startOfToday();
    const dueDate = parseDueDate(dto.dueDate, today);

    // The late fine is always included; leaving it out is a waiver.
    const dueFinePaisa = this.withLateFine(
      record,
      original,
      fineOwedPaisa,
      today,
    );
    const finePaisa =
      dto.fineAmount != null ? amountToPaisa(dto.fineAmount) : dueFinePaisa;
    await this.assertNoSilentWaiver(finePaisa, dueFinePaisa, actorId);
    assertFineWithinCap(record.fineCap, finePaisa, fineOwedPaisa);

    const totalPaisa = amountDuePaisa + finePaisa;
    const year = dueDate.getUTCFullYear();
    const bank = await loadPaymentAccount(this.prisma);

    const issuedByName = await this.actorName(actorId);

    for (let attempt = 0; attempt < 5; attempt++) {
      const voucherNo = await this.nextVoucherNo(year, attempt);

      try {
        return await this.prisma.$transaction(async (tx) => {
          // Takes the record lock, so the checks below cannot be raced.
          await this.saveTargetFine(tx, record, installment, finePaisa);
          this.assertReissuable(
            await tx.feeVoucher.findUniqueOrThrow({ where: { id: original.id } }),
          );
          const live = await this.findLive(
            tx,
            record.id,
            original.installmentId,
            original.id,
          );
          if (live) {
            throw new ConflictException(
              `Another active challan (${live.voucherNo}) already exists for this fee`,
            );
          }
          await this.assertNoWaitingPayment(tx, original.id);
          // Close the old challan first: only one may be live at a time.
          await tx.feeVoucher.update({
            where: { id: original.id },
            data: {
              status: VoucherStatus.REISSUED,
              lateFineCharged: paisaToAmount(
                Math.max(
                  amountToPaisa(original.lateFineCharged),
                  this.accruedFine(record, original, today),
                ),
              ),
              ...NO_WAIVER,
            },
          });
          const voucher = await this.createChallan(tx, record, installment, {
            voucherNo,
            amountDuePaisa,
            finePaisa,
            dueDate,
            bank,
            reissuedFromId: original.id,
            actorId,
            issuedByName,
          });
          await tx.auditLog.create({
            data: auditEntry({
              entity: 'FeeVoucher',
              entityId: voucher.id,
              action: 'reissue',
              actorId,
              amount: paisaToAmount(totalPaisa),
              beforeJson: {
                voucherNo: original.voucherNo,
                status: original.status,
                fineAmount: original.fineAmount.toString(),
                fineDue: paisaToAmount(dueFinePaisa),
              },
              afterJson: {
                voucherNo,
                reissuedFrom: original.id,
                fineAmount: paisaToAmount(finePaisa),
                dueDate: dueDate.toISOString(),
              },
              remarks: dto.reason ?? null,
            }),
          });
          return voucher;
        });
      } catch (e) {
        if (this.isUnique(e)) continue;
        throw e;
      }
    }
    throw new ConflictException('Could not allocate a unique challan number');
  }

  // POST /finance/vouchers/:id/apply-fine
  /**
   * Set the fine of an open challan. Raising it (or charging the late days
   * accrued so far, when no amount is given) takes effect at once, up to the
   * plan's cap. Lowering it is a waiver: from a finance officer it only becomes
   * a request, which another person has to approve. An admin's takes effect.
   */
  async applyFine(id: string, dto: ApplyFineDto, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const { voucher, record, installment } = await this.lockOpen(tx, id);
      const currentPaisa = amountToPaisa((installment ?? record).fineAmount);
      const chargedPaisa = amountToPaisa(voucher.lateFineCharged);
      const accruedPaisa = this.accruedFine(
        record,
        voucher,
        await startOfInstitutionDay(tx),
      );
      const newPaisa =
        dto.fineAmount != null
          ? amountToPaisa(dto.fineAmount)
          : currentPaisa +
            this.withinCap(record, currentPaisa, accruedPaisa - chargedPaisa);

      if (newPaisa < currentPaisa) {
        if (await isAdmin(tx, actorId)) {
          const reason = this.waiverReason(dto.remarks);
          return this.lowerFine(tx, voucher, newPaisa, actorId, reason);
        }
        return this.requestWaiver(tx, voucher.id, {
          record,
          installment,
          currentPaisa,
          newPaisa,
          reason: dto.remarks,
          actorId,
        });
      }

      assertFineWithinCap(record.fineCap, newPaisa, currentPaisa);
      const deltaPaisa = newPaisa - currentPaisa;
      await changeFine(tx, record.id, voucher.installmentId, deltaPaisa);
      await tx.feeVoucher.update({
        where: { id },
        data: {
          lateFineCharged: paisaToAmount(chargedPaisa + deltaPaisa),
          ...NO_WAIVER,
        },
      });
      await syncChallans(tx, record.id, actorId);
      await this.auditFine(tx, 'apply_fine', id, {
        actorId,
        currentPaisa,
        newPaisa,
        remarks: dto.remarks,
      });
      return tx.feeVoucher.findUniqueOrThrow({ where: { id } });
    });
  }

  // POST /finance/vouchers/:id/fine-waiver/approve
  /**
   * Lower the fine as requested. The person who asked may not approve it,
   * unless they are an admin.
   */
  async approveWaiver(id: string, dto: DecideWaiverDto, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const { voucher } = await this.lockOpen(tx, id);
      if (voucher.waiverFineAmount == null) {
        throw new BadRequestException('No fine waiver is waiting on this challan');
      }
      if (
        (!actorId || voucher.waiverRequestedById === actorId) &&
        !(await isAdmin(tx, actorId))
      ) {
        throw new ForbiddenException(
          'You asked for this waiver, so another person must approve it',
        );
      }
      const newPaisa = amountToPaisa(voucher.waiverFineAmount);
      if (amountToPaisa(dto.fineAmount) !== newPaisa) {
        throw new ConflictException(
          'The waiver was changed after you opened it; check the new amount first',
        );
      }
      return this.lowerFine(tx, voucher, newPaisa, actorId, voucher.waiverReason);
    });
  }

  // POST /finance/vouchers/:id/fine-waiver/reject
  async rejectWaiver(id: string, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const { voucher } = await this.lockOpen(tx, id);
      if (voucher.waiverFineAmount == null) {
        throw new BadRequestException('No fine waiver is waiting on this challan');
      }
      const updated = await tx.feeVoucher.update({
        where: { id },
        data: NO_WAIVER,
      });
      await tx.auditLog.create({
        data: auditEntry({
          entity: 'FeeVoucher',
          entityId: id,
          action: 'reject_fine_waiver',
          actorId,
          amount: voucher.waiverFineAmount.toString(),
          remarks: voucher.waiverReason,
        }),
      });
      return updated;
    });
  }

  // PATCH /finance/vouchers/:id/cancel
  async cancel(id: string, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const voucher = await this.lockVoucher(tx, id);
      if (
        voucher.status !== VoucherStatus.ISSUED &&
        voucher.status !== VoucherStatus.EXPIRED
      ) {
        throw new BadRequestException(
          `A ${voucher.status.toLowerCase()} challan cannot be cancelled`,
        );
      }
      await this.assertNoWaitingPayment(tx, id);
      return this.closeOpen(tx, voucher, VoucherStatus.CANCELLED, actorId);
    });
  }

  // POST /finance/vouchers/:id/print
  /** Marks the challan as printed and returns printable HTML. */
  async printHtml(id: string, actorId?: string): Promise<string> {
    const voucher = await this.prisma.feeVoucher.findUnique({ where: { id } });
    if (!voucher) throw new NotFoundException('Voucher not found');
    if (
      voucher.status === VoucherStatus.CANCELLED ||
      voucher.status === VoucherStatus.REISSUED
    ) {
      throw new BadRequestException(
        `A ${voucher.status.toLowerCase()} challan is no longer valid and cannot be printed`,
      );
    }
    if (voucher.blocked) {
      throw new BadRequestException(
        'This challan is stopped for the class; reopen it before printing',
      );
    }

    const printedByName =
      actorId != null ? await this.actorName(actorId) : voucher.printedByName;

    await this.prisma.feeVoucher.update({
      where: { id },
      data: {
        printedAt: new Date(),
        printedById: actorId ?? voucher.printedById,
        printedByName,
      },
    });

    return renderChallanHtml(voucher.snapshotJson as unknown as ChallanSnapshot, await this.institutionSettings());
  }

  // GET /finance/vouchers/template-preview
  /**
   * The challan form filled with sample values and the saved institution and
   * bank settings. Nothing is stored, marked printed, or numbered.
   */
  async templatePreviewHtml(): Promise<string> {
    const [settings, bank] = await Promise.all([
      this.institutionSettings(),
      loadPaymentAccount(this.prisma),
    ]);
    const issuedAt = new Date();
    const dueDate = new Date(issuedAt.getTime() + 10 * 24 * 60 * 60 * 1000);
    const sample: ChallanSnapshot = {
      voucherNo: 'SAMPLE-0001',
      issuedAt: issuedAt.toISOString(),
      student: { name: 'Ayesha Khan', regNo: 'MLC-2026-001' },
      batch: '2026',
      session: 'Fall 2026',
      semesterNumber: 1,
      installment: { sequence: 1, dueDate: dueDate.toISOString() },
      components: [
        { name: 'Semester Fee', amount: '23000' },
        { name: 'Examination Fee', amount: '2000' },
      ],
      amountDue: '25000.00',
      fineAmount: '0.00',
      totalAmount: '25000.00',
      bank,
      fatherName: 'Muhammad Khan',
      mobile: '0300-0000000',
      section: 'A',
      sessionRange: '2026-2030',
      dueDate: dueDate.toISOString(),
      accountNumber: bank.iban ?? '',
      lines: [
        { label: 'Semester Fee', amount: '23000.00' },
        { label: 'Examination Fee', amount: '2000.00' },
        { label: 'Fine', amount: '' },
        { label: 'Arrears (any)', amount: '' },
      ],
    };
    return renderChallanHtml(sample, settings, { autoPrint: false });
  }

  // GET /finance/vouchers/classes
  /**
   * One row per batch + section: class size, what is still owed, and how many
   * challans are live or stopped.
   */
  async listClasses() {
    const sections = await this.prisma.section.findMany({
      include: {
        batch: {
          select: {
            id: true,
            name: true,
            currentSemesterId: true,
            currentSemester: { select: { number: true } },
          },
        },
      },
      orderBy: [{ batch: { name: 'asc' } }, { name: 'asc' }],
    });

    const academicRecords = await this.prisma.studentAcademicRecord.findMany({
      where: { section: { batch: {} } },
      select: { id: true, studentId: true, sectionId: true },
    });

    const recordIds = academicRecords.map((r) => r.id);
    const sectionIdByRecord = new Map(
      academicRecords.map(
        (r) => [r.id, r.sectionId] as [string, string | null],
      ),
    );

    const studentsBySection = new Map<string, Set<string>>();
    for (const r of academicRecords) {
      if (!r.sectionId) continue;
      const set = studentsBySection.get(r.sectionId) ?? new Set<string>();
      set.add(r.studentId);
      studentsBySection.set(r.sectionId, set);
    }

    const feeRecords = recordIds.length
      ? await this.prisma.studentFeeRecord.findMany({
          where: {
            studentAcademicRecordId: { in: recordIds },
            status: {
              in: [
                FeeRecordStatus.PENDING,
                FeeRecordStatus.PARTIAL,
                FeeRecordStatus.OVERDUE,
              ],
            },
          },
          select: {
            id: true,
            studentAcademicRecordId: true,
            netAmount: true,
            paidAmount: true,
            fineAmount: true,
          },
        })
      : [];

    const liveVouchers = feeRecords.length
      ? await this.prisma.feeVoucher.findMany({
          where: {
            studentFeeRecordId: { in: feeRecords.map((r) => r.id) },
            status: VoucherStatus.ISSUED,
          },
          select: {
            studentFeeRecordId: true,
            blocked: true,
            dueDate: true,
          },
        })
      : [];

    const sectionByFeeRecord = new Map<string, string>();
    const owedPaisaBySection = new Map<string, number>();
    const studentsWithDueBySection = new Map<string, Set<string>>();
    for (const r of feeRecords) {
      const sectionId = sectionIdByRecord.get(r.studentAcademicRecordId) ?? null;
      if (!sectionId) continue;
      sectionByFeeRecord.set(r.id, sectionId);
      const remaining =
        amountToPaisa(r.netAmount) +
        amountToPaisa(r.fineAmount) -
        amountToPaisa(r.paidAmount);
      owedPaisaBySection.set(
        sectionId,
        (owedPaisaBySection.get(sectionId) ?? 0) + Math.max(0, remaining),
      );
      const set = studentsWithDueBySection.get(sectionId) ?? new Set<string>();
      set.add(r.studentAcademicRecordId);
      studentsWithDueBySection.set(sectionId, set);
    }

    const liveBySection = new Map<
      string,
      { total: number; blocked: number; from: Date | null; to: Date | null }
    >();
    for (const v of liveVouchers) {
      const sectionId = sectionByFeeRecord.get(v.studentFeeRecordId);
      if (!sectionId) continue;
      const agg = liveBySection.get(sectionId) ?? {
        total: 0,
        blocked: 0,
        from: null,
        to: null,
      };
      agg.total += 1;
      if (v.blocked) agg.blocked += 1;
      if (!agg.from || v.dueDate < agg.from) agg.from = v.dueDate;
      if (!agg.to || v.dueDate > agg.to) agg.to = v.dueDate;
      liveBySection.set(sectionId, agg);
    }

    return {
      data: sections.map((s) => {
        const live = liveBySection.get(s.id);
        const withDue = studentsWithDueBySection.get(s.id)?.size ?? 0;
        return {
          batchId: s.batchId,
          batchName: s.batch?.name ?? '—',
          sectionId: s.id,
          sectionName: s.name,
          semesterNumber: s.batch?.currentSemester?.number ?? null,
          dueDate: live?.to ?? null,
          students: studentsBySection.get(s.id)?.size ?? 0,
          studentsWithDue: withDue,
          outstanding: paisaToAmount(owedPaisaBySection.get(s.id) ?? 0),
          challansLive: live?.total ?? 0,
          challansBlocked: live?.blocked ?? 0,
          canIssue: withDue > 0,
        };
      }),
    };
  }

  // POST /finance/vouchers/classes/issue
  async issueClass(scope: ClassIssueDto, actorId?: string) {
    const dueDate = parseDueDate(scope.dueDate, await this.expiry.startOfToday());

    const { recordIds } = await this.classRecordIds(scope);
    return this.issueBatch(
      { studentAcademicRecordId: { in: recordIds } },
      dueDate,
      { entityId: scope.batchId, action: 'issue_class' },
      actorId,
    );
  }

  // POST /finance/vouchers/classes/block
  /** Stop / reopen a class's challans. Due dates and status stay untouched. */
  async setClassBlocked(dto: ClassBlockDto, actorId?: string) {
    const feeRecordIds = await this.classFeeRecordIds(dto);

    const res = await this.prisma.feeVoucher.updateMany({
      where: {
        studentFeeRecordId: { in: feeRecordIds },
        status: VoucherStatus.ISSUED,
      },
      data: { blocked: dto.blocked },
    });

    await this.prisma.auditLog.create({
      data: auditEntry({
        entity: 'FeeVoucher',
        entityId: dto.batchId,
        action: dto.blocked ? 'stop_class' : 'reopen_class',
        actorId,
        afterJson: { blocked: dto.blocked, updated: res.count },
      }),
    });

    return { updated: res.count, blocked: dto.blocked };
  }

  // POST /finance/vouchers/classes/print
  async printClassHtml(scope: ClassScopeDto, actorId?: string) {
    const feeRecordIds = await this.classFeeRecordIds(scope);
    const vouchers = await this.prisma.feeVoucher.findMany({
      where: {
        studentFeeRecordId: { in: feeRecordIds },
        status: VoucherStatus.ISSUED,
        blocked: false,
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, snapshotJson: true },
    });
    return this.printMany(vouchers, actorId);
  }

  // POST /finance/vouchers/print-student
  async printStudentHtml(studentId: string, actorId?: string) {
    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student not found');

    const vouchers = await this.prisma.feeVoucher.findMany({
      where: {
        studentFeeRecord: { studentId },
        status: VoucherStatus.ISSUED,
        blocked: false,
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, snapshotJson: true },
    });
    return this.printMany(vouchers, actorId);
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  /**
   * Issue challans for a specific set of fee records. Used when fees are
   * assigned with the "generate vouchers now" option: every student's unpaid
   * fee (or each unpaid installment) gets a live challan immediately.
   */
  async issueForRecords(recordIds: string[], dueDate: Date, actorId?: string) {
    if (recordIds.length === 0) {
      return { issued: 0, students: 0, skipped: 0 };
    }
    return this.issueBatch(
      { id: { in: recordIds } },
      dueDate,
      { entityId: recordIds[0], action: 'issue_on_assignment' },
      actorId,
    );
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async institutionSettings(): Promise<ChallanInstitutionSettings> {
    return await loadInstitutionConfig(this.prisma);
  }

  /** Delegates to the shared lazy-expiry helper (also used by student fees). */
  expireOverdueVouchers(): Promise<number> {
    return this.expiry.expireOverdueVouchers();
  }

  /**
   * What is still owed on a challan's target (the installment, or the whole
   * record), split into fee and fine. Payments settle the fee first.
   * `original` covers challans reissued before fines were saved on the target:
   * their fine exists only on the voucher row.
   */
  private targetBalance(
    record: Pick<RecordWithDetails, 'netAmount' | 'fineAmount' | 'paidAmount'>,
    installment: Pick<
      RecordWithDetails['installments'][number],
      'amount' | 'fineAmount' | 'paidAmount'
    > | null,
    original?: { fineAmount: { toString(): string } },
  ) {
    const target = installment ?? record;
    const feePaisa = amountToPaisa(installment?.amount ?? record.netAmount);
    const paidPaisa = amountToPaisa(target.paidAmount);
    const finePaisa = Math.max(
      amountToPaisa(target.fineAmount),
      original ? amountToPaisa(original.fineAmount) : 0,
    );
    return {
      amountDuePaisa: Math.max(0, feePaisa - paidPaisa),
      fineOwedPaisa: Math.max(0, finePaisa - Math.max(0, paidPaisa - feePaisa)),
    };
  }

  /**
   * Late fine for every day since this challan's own deadline: 100 a day is 300
   * after three days. `today` is the institution's date, as everywhere else.
   */
  private accruedFine(
    record: Pick<RecordWithDetails, 'graceDays' | 'dailyFineAmount' | 'fineCap'>,
    voucher: { dueDate: Date },
    today: Date,
  ): number {
    return computeFinePaisa({
      dueDate: voucher.dueDate,
      graceDays: record.graceDays,
      dailyFineAmount: record.dailyFineAmount,
      fineCap: record.fineCap,
      asOf: today,
    });
  }

  /** How much of `morePaisa` may still be added before the plan's cap. */
  private withinCap(
    record: Pick<RecordWithDetails, 'fineCap'>,
    owedPaisa: number,
    morePaisa: number,
  ): number {
    const room =
      record.fineCap == null
        ? Infinity
        : amountToPaisa(record.fineCap) - owedPaisa;
    return Math.max(0, Math.min(morePaisa, room));
  }

  /**
   * Fine already owed plus the late days of the deadline this challan missed.
   * Days that were charged before (apply fine, a payment, a waiver) are not
   * charged again. The cap limits the sum but never lowers a fine already owed.
   */
  private withLateFine(
    record: RecordWithDetails,
    original: { dueDate: Date; lateFineCharged: { toString(): string } },
    fineOwedPaisa: number,
    today: Date,
  ): number {
    const newPaisa =
      this.accruedFine(record, original, today) -
      amountToPaisa(original.lateFineCharged);
    return fineOwedPaisa + this.withinCap(record, fineOwedPaisa, newPaisa);
  }

  /** A finance officer may charge a fine but never quietly drop one. */
  private async assertNoSilentWaiver(
    finePaisa: number,
    duePaisa: number,
    actorId?: string,
  ) {
    if (finePaisa < duePaisa && !(await isAdmin(this.prisma, actorId))) {
      throw new BadRequestException(
        `A fine of ${paisaToAmount(duePaisa)} PKR is owed. To lower it, ask for a fine waiver on the challan; another person must approve it`,
      );
    }
  }

  private assertReissuable(voucher: { status: VoucherStatus }) {
    if (voucher.status === VoucherStatus.PAID) {
      throw new BadRequestException('A paid challan cannot be reissued');
    }
    if (voucher.status === VoucherStatus.REISSUED) {
      throw new BadRequestException(
        'This challan was already replaced; reissue the newest one instead',
      );
    }
  }

  /**
   * An open challan that asks for the same money: the same installment, or a
   * whole-fee challan next to an installment one.
   */
  private findLive(
    tx: Prisma.TransactionClient,
    recordId: string,
    installmentId: string | null,
    exceptId?: string,
  ) {
    return tx.feeVoucher.findFirst({
      where: {
        studentFeeRecordId: recordId,
        status: { in: [VoucherStatus.ISSUED, VoucherStatus.EXPIRED] },
        ...(installmentId && { OR: [{ installmentId }, { installmentId: null }] }),
        ...(exceptId && { id: { not: exceptId } }),
      },
      select: { voucherNo: true },
    });
  }

  /**
   * Withdraw an open challan. The late days stay owed: closing it and issuing a
   * fresh one must not be a way to drop a fine.
   */
  private async closeOpen(
    tx: Prisma.TransactionClient,
    voucher: Awaited<ReturnType<VouchersService['lockVoucher']>>,
    status: 'CANCELLED' | 'REISSUED',
    actorId?: string,
  ) {
    const record = voucher.studentFeeRecord;
    const finePaisa = this.withinCap(
      record,
      amountToPaisa((voucher.installment ?? record).fineAmount),
      this.accruedFine(record, voucher, await startOfInstitutionDay(tx)) -
        amountToPaisa(voucher.lateFineCharged),
    );
    await changeFine(tx, record.id, voucher.installmentId, finePaisa);
    const updated = await tx.feeVoucher.update({
      where: { id: voucher.id },
      data: {
        status,
        lateFineCharged: { increment: paisaToAmount(finePaisa) },
        ...NO_WAIVER,
      },
    });
    await tx.auditLog.create({
      data: auditEntry({
        entity: 'FeeVoucher',
        entityId: voucher.id,
        action: status === VoucherStatus.CANCELLED ? 'cancel' : 'replace',
        actorId,
        amount: voucher.totalAmount.toString(),
        beforeJson: { status: voucher.status },
        afterJson: { status, lateFineCharged: paisaToAmount(finePaisa) },
      }),
    });
    return updated;
  }

  private async issueCustomLocked(
    tx: Prisma.TransactionClient,
    dto: IssueCustomVoucherDto,
    p: {
      voucherNo: string;
      dueDate: Date;
      bank: Awaited<ReturnType<typeof loadPaymentAccount>>;
      actorId?: string;
      issuedByName: string | null;
    },
  ) {
    const load = () =>
      tx.studentFeeRecord.findUnique({
        where: { id: dto.studentFeeRecordId },
        include: CHALLAN_RECORD_INCLUDE,
      });
    await lockFeeRecord(tx, dto.studentFeeRecordId);
    const before = await load();
    if (!before) throw new NotFoundException('Fee record not found');
    if (before.status === FeeRecordStatus.CANCELLED) {
      throw new BadRequestException(
        'Cannot issue a challan for a cancelled fee record',
      );
    }
    const target = dto.installmentId
      ? before.installments.find((i) => i.id === dto.installmentId)
      : before.installments.find((i) => i.status !== InstallmentStatus.PAID);
    if (!target) {
      throw new BadRequestException(
        dto.installmentId
          ? 'Installment does not belong to this fee record'
          : 'Nothing is due to issue a challan for',
      );
    }
    if (target.status === InstallmentStatus.PAID) {
      throw new BadRequestException('That installment is already paid');
    }
    // Moving money between installments could strand a waiting payment.
    const waiting = await tx.paymentRecord.findFirst({
      where: {
        studentFeeRecordId: before.id,
        status: PaymentStatus.PENDING,
      },
      select: { id: true },
    });
    if (waiting) {
      throw new BadRequestException(
        'A payment for this fee is waiting for approval; verify or reject it first',
      );
    }

    const replaced = await tx.feeVoucher.findMany({
      where: {
        studentFeeRecordId: before.id,
        status: { in: [VoucherStatus.ISSUED, VoucherStatus.EXPIRED] },
        OR: [{ installmentId: target.id }, { installmentId: null }],
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    for (const { id } of replaced) {
      const voucher = await this.lockVoucher(tx, id);
      await this.closeOpen(tx, voucher, VoucherStatus.REISSUED, p.actorId);
    }

    // The late fine of a replaced challan is part of what is owed now.
    const owed = await tx.studentFeeRecord.findUniqueOrThrow({
      where: { id: before.id },
      include: { installments: { orderBy: { sequence: 'asc' } } },
    });
    const amountPaisa = amountToPaisa(dto.amount);
    const outstandingPaisa = recordRemainingPaisa(owed);
    if (amountPaisa > outstandingPaisa) {
      throw new BadRequestException(
        `The amount cannot be more than the outstanding dues (${paisaToAmount(outstandingPaisa)} PKR)`,
      );
    }
    await planCustomInstallment(tx, owed, target.id, amountPaisa);

    const record = await load();
    const installment = record?.installments.find((i) => i.id === target.id);
    if (!record || !installment) {
      throw new NotFoundException('Fee record not found');
    }
    const balance = this.targetBalance(record, installment);
    if (balance.amountDuePaisa + balance.fineOwedPaisa !== amountPaisa) {
      throw new ConflictException(
        'The installments would not add up to the amount owed; nothing was changed',
      );
    }
    const voucher = await this.createChallan(tx, record, installment, {
      ...p,
      amountDuePaisa: balance.amountDuePaisa,
      finePaisa: balance.fineOwedPaisa,
      reissuedFromId: replaced[0]?.id,
    });
    // Challans of the installments the difference moved to follow along.
    await syncChallans(tx, record.id, p.actorId);

    const plan = (rows: RecordWithDetails['installments']) =>
      rows.map((i) => ({
        sequence: i.sequence,
        amount: i.amount.toString(),
        fine: i.fineAmount.toString(),
        paid: i.paidAmount.toString(),
      }));
    await tx.auditLog.create({
      data: auditEntry({
        entity: 'FeeVoucher',
        entityId: voucher.id,
        action: 'issue_custom',
        actorId: p.actorId,
        amount: paisaToAmount(amountPaisa),
        beforeJson: { installments: plan(before.installments) },
        afterJson: {
          voucherNo: p.voucherNo,
          installment: installment.sequence,
          dueDate: p.dueDate.toISOString(),
          installments: plan(record.installments),
        },
        remarks: dto.reason?.trim() || null,
      }),
    });
    return voucher;
  }

  /** Store a new challan together with what it prints. */
  private createChallan(
    tx: Prisma.TransactionClient,
    record: RecordWithDetails,
    installment: RecordWithDetails['installments'][number] | null,
    p: {
      voucherNo: string;
      amountDuePaisa: number;
      finePaisa: number;
      dueDate: Date;
      bank: Awaited<ReturnType<typeof loadPaymentAccount>>;
      reissuedFromId?: string;
      actorId?: string;
      issuedByName: string | null;
    },
  ) {
    const amountDue = paisaToAmount(p.amountDuePaisa);
    const fine = paisaToAmount(p.finePaisa);
    const total = paisaToAmount(p.amountDuePaisa + p.finePaisa);
    const snapshot = buildChallanSnapshot(record, installment, {
      voucherNo: p.voucherNo,
      amountDue,
      fine,
      total,
      dueDate: p.dueDate,
      bank: p.bank,
    });
    return tx.feeVoucher.create({
      data: {
        studentFeeRecordId: record.id,
        installmentId: installment?.id ?? null,
        type: installment ? VoucherType.INSTALLMENT : VoucherType.FULL,
        voucherNo: p.voucherNo,
        amountDue,
        fineAmount: fine,
        totalAmount: total,
        dueDate: p.dueDate,
        paymentChannel: p.bank.channel,
        bankName: p.bank.name,
        bankBranch: p.bank.branch,
        iban: p.bank.iban,
        snapshotJson: snapshot as unknown as Prisma.InputJsonValue,
        status: VoucherStatus.ISSUED,
        ...(p.reissuedFromId && { reissuedFromId: p.reissuedFromId }),
        issuedById: p.actorId ?? null,
        issuedByName: p.issuedByName,
      },
    });
  }

  /** Lock an issued or expired challan with its fee, for a change of its fine. */
  private async lockOpen(tx: Prisma.TransactionClient, id: string) {
    const voucher = await this.lockVoucher(tx, id);
    if (
      voucher.status !== VoucherStatus.ISSUED &&
      voucher.status !== VoucherStatus.EXPIRED
    ) {
      throw new BadRequestException(
        'A fine can only be changed on an active or expired challan',
      );
    }
    const { studentFeeRecord: record, installment } = voucher;
    return { voucher, record, installment };
  }

  /** Carry out a fine waiver that has been decided. */
  private async lowerFine(
    tx: Prisma.TransactionClient,
    voucher: Awaited<ReturnType<VouchersService['lockVoucher']>>,
    newPaisa: number,
    actorId?: string,
    reason?: string | null,
  ) {
    const { id, studentFeeRecord: record, installment } = voucher;
    const currentPaisa = amountToPaisa((installment ?? record).fineAmount);
    this.assertWaivable(record, installment, currentPaisa, newPaisa);
    const today = await startOfInstitutionDay(tx);

    await changeFine(
      tx,
      record.id,
      voucher.installmentId,
      newPaisa - currentPaisa,
    );
    await tx.feeVoucher.update({
      where: { id },
      data: {
        // The waived late days must not come back with the next reissue.
        lateFineCharged: paisaToAmount(
          Math.max(
            amountToPaisa(voucher.lateFineCharged),
            this.accruedFine(record, voucher, today),
          ),
        ),
        ...NO_WAIVER,
      },
    });
    await syncChallans(tx, record.id, actorId);
    await this.auditFine(tx, 'approve_fine_waiver', id, {
      actorId,
      currentPaisa,
      newPaisa,
      remarks: reason,
    });
    return tx.feeVoucher.findUniqueOrThrow({ where: { id } });
  }

  private waiverReason(remarks?: string): string {
    const reason = remarks?.trim();
    if (!reason || reason.length < 5) {
      throw new BadRequestException('Give the reason for lowering the fine');
    }
    return reason;
  }

  /** Only a fine that is still unpaid can be waived. */
  private assertWaivable(
    record: Pick<RecordWithDetails, 'installments'>,
    installment: RecordWithDetails['installments'][number] | null,
    currentPaisa: number,
    newPaisa: number,
  ) {
    const paidFinePaisa =
      currentPaisa -
      unpaidFinePaisa(installment ? [installment] : record.installments);
    if (newPaisa < paidFinePaisa) {
      throw new BadRequestException(
        `${paisaToAmount(paidFinePaisa)} PKR of this fine is already paid and cannot be waived`,
      );
    }
    if (newPaisa >= currentPaisa) {
      throw new ConflictException(
        'The fine is already at or below this amount; reject the waiver',
      );
    }
  }

  private async requestWaiver(
    tx: Prisma.TransactionClient,
    voucherId: string,
    p: {
      record: Pick<RecordWithDetails, 'installments'>;
      installment: RecordWithDetails['installments'][number] | null;
      currentPaisa: number;
      newPaisa: number;
      reason?: string;
      actorId?: string;
    },
  ) {
    const reason = this.waiverReason(p.reason);
    this.assertWaivable(p.record, p.installment, p.currentPaisa, p.newPaisa);
    const updated = await tx.feeVoucher.update({
      where: { id: voucherId },
      data: {
        waiverFineAmount: paisaToAmount(p.newPaisa),
        waiverRequestedById: p.actorId ?? null,
        waiverRequestedAt: new Date(),
        waiverReason: reason,
      },
    });
    await this.auditFine(tx, 'request_fine_waiver', voucherId, {
      actorId: p.actorId,
      currentPaisa: p.currentPaisa,
      newPaisa: p.newPaisa,
      remarks: reason,
    });
    return updated;
  }

  private async auditFine(
    tx: Prisma.TransactionClient,
    action: string,
    voucherId: string,
    p: {
      actorId?: string;
      currentPaisa: number;
      newPaisa: number;
      remarks?: string | null;
    },
  ) {
    await tx.auditLog.create({
      data: auditEntry({
        entity: 'FeeVoucher',
        entityId: voucherId,
        action,
        actorId: p.actorId,
        amount: paisaToAmount(p.newPaisa),
        beforeJson: { fineAmount: paisaToAmount(p.currentPaisa) },
        afterJson: { fineAmount: paisaToAmount(p.newPaisa) },
        remarks: p.remarks ?? null,
      }),
    });
  }

  /**
   * Save the challan's fine on the installment and fee record. Payments, dues
   * and defaulter reports read the fine from there, so a fine kept only on the
   * voucher would make its total impossible to pay.
   */
  private async saveTargetFine(
    tx: Prisma.TransactionClient,
    record: RecordWithDetails,
    installment: RecordWithDetails['installments'][number] | null,
    fineOwedPaisa: number,
  ) {
    await lockFeeRecord(tx, record.id);
    const current = await tx.studentFeeRecord.findUnique({
      where: { id: record.id },
      select: {
        netAmount: true,
        paidAmount: true,
        fineAmount: true,
        installments: {
          select: { id: true, amount: true, paidAmount: true, fineAmount: true },
        },
      },
    });
    // The fee may also have been re-split, moving or removing the installment.
    const currentInstallment = current?.installments.find(
      (i) => i.id === installment?.id,
    );
    if (
      !current ||
      (installment &&
        (!currentInstallment ||
          amountToPaisa(currentInstallment.amount) !==
            amountToPaisa(installment.amount) ||
          amountToPaisa(currentInstallment.paidAmount) !==
            amountToPaisa(installment.paidAmount) ||
          amountToPaisa(currentInstallment.fineAmount) !==
            amountToPaisa(installment.fineAmount))) ||
      amountToPaisa(current.netAmount) !== amountToPaisa(record.netAmount) ||
      amountToPaisa(current.paidAmount) !== amountToPaisa(record.paidAmount) ||
      amountToPaisa(current.fineAmount) !== amountToPaisa(record.fineAmount)
    ) {
      throw new ConflictException(
        'The fee balance just changed; refresh and try again',
      );
    }

    const target = installment ?? record;
    const feePaisa = amountToPaisa(installment?.amount ?? record.netAmount);
    const finePaidPaisa = Math.max(
      0,
      amountToPaisa(target.paidAmount) - feePaisa,
    );
    await changeFine(
      tx,
      record.id,
      installment?.id ?? null,
      fineOwedPaisa + finePaidPaisa - amountToPaisa(target.fineAmount),
    );
  }

  /** Lock the challan's fee record, then read the challan as it is now. */
  private async lockVoucher(tx: Prisma.TransactionClient, id: string) {
    const found = await tx.feeVoucher.findUnique({
      where: { id },
      select: { studentFeeRecordId: true },
    });
    if (!found) throw new NotFoundException('Voucher not found');
    await lockFeeRecord(tx, found.studentFeeRecordId);
    return tx.feeVoucher.findUniqueOrThrow({
      where: { id },
      include: {
        studentFeeRecord: { include: { installments: true } },
        installment: true,
      },
    });
  }

  /** Approving the payment settles this challan, so it must stay as it is. */
  private async assertNoWaitingPayment(
    tx: Prisma.TransactionClient,
    voucherId: string,
  ) {
    const waiting = await tx.paymentRecord.findFirst({
      where: { voucherId, status: PaymentStatus.PENDING },
      select: { id: true },
    });
    if (waiting) {
      throw new ConflictException(
        'A payment on this challan is waiting for approval; verify or reject it first',
      );
    }
  }

  private isUnique(e: unknown): boolean {
    return (
      e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
    );
  }

  private loadRecord(id: string): Promise<RecordWithDetails | null> {
    return this.prisma.studentFeeRecord.findUnique({
      where: { id },
      include: CHALLAN_RECORD_INCLUDE,
    });
  }

  /**
   * Sequence allocation must follow the highest number already issued, not the
   * row count: numbers are never reused after deletions, and earlier retries
   * can leave gaps. Counting makes new batches collide with live challans.
   */
  private async lastVoucherSeq(
    year: number,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<number> {
    const prefix = `LAW-${year}-`;
    const latest = await client.feeVoucher.findFirst({
      where: { voucherNo: { startsWith: prefix } },
      orderBy: { voucherNo: 'desc' },
      select: { voucherNo: true },
    });
    if (!latest) return 0;
    const seq = Number.parseInt(latest.voucherNo.slice(prefix.length), 10);
    return Number.isFinite(seq) ? seq : 0;
  }

  private async nextVoucherNo(year: number, offset: number): Promise<string> {
    const last = await this.lastVoucherSeq(year);
    return generateVoucherNo(year, last + 1 + offset);
  }

  /**
   * Username kept as text on the voucher. Finance operators are interchangeable
   * and every account must be deletable, so the challan cannot rely on a live
   * user row to say who issued or printed it.
   */
  private async actorName(actorId?: string): Promise<string | null> {
    if (!actorId) return null;
    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { username: true },
    });
    return actor?.username ?? null;
  }

  // Class-level challan control (finance portal)
  /**
   * A class = every academic record belonging to the batch's sections (and one
   * section when one is chosen). Status and semester pointers are deliberately
   * not filtered: whoever of this class still owes money must be able to be
   * given a challan, whether the term is current or the amount is in arrears.
   */
  private async classRecordIds(scope: { batchId: string; sectionId?: string }) {
    const batch = await this.prisma.batch.findUnique({
      where: { id: scope.batchId },
      select: { id: true, name: true, currentSemesterId: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');

    const academicRecords = await this.prisma.studentAcademicRecord.findMany({
      where: {
        section: { batchId: batch.id },
        ...(scope.sectionId ? { sectionId: scope.sectionId } : {}),
      },
      select: { id: true },
    });
    if (academicRecords.length === 0) {
      throw new BadRequestException(
        `${batch.name} has no students in this class yet.`,
      );
    }

    return { batch, recordIds: academicRecords.map((r) => r.id) };
  }

  /**
   * Issue the class's challans in one action. Every challan issued by this call
   * shares the one due date the finance desk supplied; a student who split his
   * fee gets one challan per unpaid installment, a student paying in full gets
   * a single challan. Already-live challans are left alone, so pressing the
   * button twice does not double-issue.
   */
  private async loadIssueRecords(
    client: Prisma.TransactionClient,
    where: Prisma.StudentFeeRecordWhereInput,
  ): Promise<RecordWithDetails[]> {
    return client.studentFeeRecord.findMany({
      where: {
        ...where,
        status: {
          in: [
            FeeRecordStatus.PENDING,
            FeeRecordStatus.PARTIAL,
            FeeRecordStatus.OVERDUE,
          ],
        },
      },
      include: CHALLAN_RECORD_INCLUDE,
    });
  }

  private async collectUnits(
    client: Prisma.TransactionClient,
    records: RecordWithDetails[],
  ) {
    // An expired challan still "owns" its installment: renewing it is an
    // explicit reissue (which carries the late fine), never a duplicate bulk
    // issue. Otherwise pressing Generate would silently bypass the fine.
    const live = await client.feeVoucher.findMany({
      where: {
        studentFeeRecordId: { in: records.map((r) => r.id) },
        status: { in: [VoucherStatus.ISSUED, VoucherStatus.EXPIRED] },
      },
      select: { studentFeeRecordId: true, installmentId: true },
    });
    const liveKeys = new Set(
      live.map((v) => v.installmentId ?? `R:${v.studentFeeRecordId}`),
    );

    type Unit = {
      record: RecordWithDetails;
      installment: RecordWithDetails['installments'][number] | null;
      amountDuePaisa: number;
      finePaisa: number;
    };
    const units: Unit[] = [];

    for (const r of records) {
      const unpaid = r.installments.filter(
        (i) =>
          i.status !== InstallmentStatus.PAID &&
          amountToPaisa(i.amount) +
            amountToPaisa(i.fineAmount) -
            amountToPaisa(i.paidAmount) >
            0,
      );

      // Only the student's current installment (the earliest unpaid one) gets
      // a challan. Issuing every installment at once floods the desk and the
      // next challan is only meaningful once the previous one is settled.
      // A live challan for the whole fee already covers every part of it.
      if (liveKeys.has(`R:${r.id}`)) continue;
      const next = r.installmentCount > 1 ? unpaid[0] : undefined;
      if (next && liveKeys.has(next.id)) continue;
      // Without a next installment the challan is for the whole fee, which no
      // open installment challan may overlap.
      if (!next && r.installments.some((i) => liveKeys.has(i.id))) continue;

      const balance = this.targetBalance(r, next ?? null);
      if (balance.amountDuePaisa + balance.fineOwedPaisa <= 0) continue;
      units.push({
        record: r,
        installment: next ?? null,
        amountDuePaisa: balance.amountDuePaisa,
        finePaisa: balance.fineOwedPaisa,
      });
    }

    return { units, liveCount: live.length };
  }

  /**
   * Issue every missing challan of the matching fee records in one transaction.
   * The records are locked before looking for live challans, so two clicks on
   * Generate cannot both issue. A voucher-number clash with another request
   * aborts the transaction, so the whole attempt is repeated.
   */
  private async issueBatch(
    where: Prisma.StudentFeeRecordWhereInput,
    dueDate: Date,
    audit: { entityId: string; action: string },
    actorId?: string,
  ) {
    const issuedByName = await this.actorName(actorId);
    const targets = await this.prisma.studentFeeRecord.findMany({
      where,
      select: { id: true },
    });
    const ids = targets.map((t) => t.id);
    if (ids.length === 0) return { issued: 0, students: 0, skipped: 0 };

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(
          (tx) => this.issueLocked(tx, ids, dueDate, audit, issuedByName, actorId),
          { maxWait: 10_000, timeout: 60_000 },
        );
      } catch (e) {
        if (!this.isUnique(e) || attempt === 4) throw e;
      }
    }
  }

  private async issueLocked(
    tx: Prisma.TransactionClient,
    recordIds: string[],
    dueDate: Date,
    audit: { entityId: string; action: string },
    issuedByName: string | null,
    actorId?: string,
  ) {
    await lockFeeRecords(tx, recordIds);
    const records = await this.loadIssueRecords(tx, { id: { in: recordIds } });
    const { units, liveCount } = await this.collectUnits(tx, records);
    if (units.length === 0) {
      return { issued: 0, students: 0, skipped: liveCount };
    }

    const year = dueDate.getUTCFullYear();
    const bank = await loadPaymentAccount(tx);
    const last = await this.lastVoucherSeq(year, tx);
    const rows = units.map((u, index) => {
      const voucherNo = generateVoucherNo(year, last + 1 + index);
      const snapshot = buildChallanSnapshot(u.record, u.installment, {
        voucherNo,
        amountDue: paisaToAmount(u.amountDuePaisa),
        fine: paisaToAmount(u.finePaisa),
        total: paisaToAmount(u.amountDuePaisa + u.finePaisa),
        dueDate,
        bank,
      });

      return {
        studentFeeRecordId: u.record.id,
        installmentId: u.installment?.id ?? null,
        type: u.installment ? VoucherType.INSTALLMENT : VoucherType.FULL,
        voucherNo,
        amountDue: paisaToAmount(u.amountDuePaisa),
        fineAmount: paisaToAmount(u.finePaisa),
        totalAmount: paisaToAmount(u.amountDuePaisa + u.finePaisa),
        dueDate,
        paymentChannel: bank.channel,
        bankName: bank.name,
        bankBranch: bank.branch,
        iban: bank.iban,
        snapshotJson: snapshot as unknown as Prisma.InputJsonValue,
        status: VoucherStatus.ISSUED,
        blocked: false,
        issuedById: actorId ?? null,
        issuedByName,
      };
    });

    // One createMany instead of a per-student insert: this database is remote
    // and a class means dozens of rows.
    await tx.feeVoucher.createMany({ data: rows });

    const students = new Set(units.map((u) => u.record.studentId)).size;
    await tx.auditLog.create({
      data: auditEntry({
        entity: 'FeeVoucher',
        entityId: audit.entityId,
        action: audit.action,
        actorId,
        amount: paisaToAmount(
          units.reduce((sum, u) => sum + u.amountDuePaisa + u.finePaisa, 0),
        ),
        afterJson: { challans: units.length, students },
      }),
    });

    return { issued: units.length, students, skipped: liveCount };
  }

  /** The fee records of a class — what a challan actually points at. */
  private async classFeeRecordIds(scope: {
    batchId: string;
    sectionId?: string;
  }) {
    const { recordIds } = await this.classRecordIds(scope);
    const fees = await this.prisma.studentFeeRecord.findMany({
      where: { studentAcademicRecordId: { in: recordIds } },
      select: { id: true },
    });
    return fees.map((f) => f.id);
  }

  /**
   * Print a whole class (or one student's live challans) as a single document,
   * one challan per page. Marks them printed with the operator's name.
   */
  private async printMany(vouchers: { id: string; snapshotJson: Prisma.JsonValue }[], actorId?: string) {
    if (vouchers.length === 0) {
      throw new NotFoundException('There is no live challan to print.');
    }
    const printedByName = await this.actorName(actorId);
    await this.prisma.feeVoucher.updateMany({
      where: { id: { in: vouchers.map((v) => v.id) } },
      data: { printedAt: new Date(), printedById: actorId ?? null, printedByName },
    });
    return renderChallansHtml(
      vouchers.map((v) => v.snapshotJson as unknown as ChallanSnapshot),
      `Fee Challans (${vouchers.length})`,
      await this.institutionSettings(),
    );
  }
}
