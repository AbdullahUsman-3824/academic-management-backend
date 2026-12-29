import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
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
import { ReissueVoucherDto } from './dto/reissue-voucher.dto';
import { ApplyFineDto } from './dto/apply-fine.dto';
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
} from '../common/voucher.util';
import { buildChallanSnapshot } from '../common/challan.util';
import {
  renderChallanHtml,
  renderChallansHtml,
  type ChallanSnapshot,
  type ChallanInstitutionSettings,
} from './challan.html';
import { auditEntry } from '../common/audit.util';
import { lockFeeRecord, lockFeeRecords } from '../common/fee-record-lock.util';
import { VoucherExpiryService } from '../common/voucher-expiry.service';
import { loadInstitutionConfig } from '../../system-settings/institution-config.util';

const RECORD_INCLUDE = {
  student: {
    include: {
      batch: { select: { name: true, programDuration: true } },
    },
  },
  batchFeePlan: {
    select: { id: true, name: true },
  },
  // The semester + session of a fee record live on its academic record now
  // that the fee structure itself is degree-wide.
  studentAcademicRecord: {
    select: {
      semester: { select: { number: true } },
      academicSession: { select: { name: true } },
      section: { select: { name: true } },
    },
  },
  installments: { orderBy: { sequence: 'asc' as const } },
} satisfies Prisma.StudentFeeRecordInclude;

type RecordWithDetails = Prisma.StudentFeeRecordGetPayload<{
  include: typeof RECORD_INCLUDE;
}>;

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
    assertFineWithinCap(record.fineCap, finePaisa, balance.fineOwedPaisa);

    if (amountDuePaisa + finePaisa <= 0) {
      throw new BadRequestException('Nothing is due to issue a challan for');
    }

    const dueDate = new Date(dto.dueDate);
    if (Number.isNaN(dueDate.getTime())) {
      throw new BadRequestException('dueDate is invalid');
    }

    const totalPaisa = amountDuePaisa + finePaisa;
    const year = dueDate.getFullYear();

    const bank = {
      name: dto.bankName ?? null,
      branch: dto.bankBranch ?? null,
      iban: dto.iban ?? null,
      channel: dto.paymentChannel ?? null,
    };

    const issuedByName = await this.actorName(actorId);

    for (let attempt = 0; attempt < 5; attempt++) {
      const voucherNo = await this.nextVoucherNo(year, attempt);
      const snapshot = buildChallanSnapshot(record, installment, {
        voucherNo,
        amountDue: paisaToAmount(amountDuePaisa),
        fine: paisaToAmount(finePaisa),
        total: paisaToAmount(totalPaisa),
        dueDate,
        bank,
      });

      try {
        return await this.prisma.$transaction(async (tx) => {
          // Takes the record lock, so the live check below cannot be raced.
          await this.saveTargetFine(tx, record, installment, finePaisa);
          const live = await tx.feeVoucher.findFirst({
            where: {
              studentFeeRecordId: record.id,
              installmentId: installment?.id ?? null,
              status: { in: [VoucherStatus.ISSUED, VoucherStatus.EXPIRED] },
            },
            select: { voucherNo: true },
          });
          if (live) {
            throw new ConflictException(
              `An active challan (${live.voucherNo}) already exists for this fee; reissue it instead`,
            );
          }
          const voucher = await tx.feeVoucher.create({
            data: {
              studentFeeRecordId: record.id,
              installmentId: installment?.id ?? null,
              type: installment ? VoucherType.INSTALLMENT : VoucherType.FULL,
              voucherNo,
              amountDue: paisaToAmount(amountDuePaisa),
              fineAmount: paisaToAmount(finePaisa),
              totalAmount: paisaToAmount(totalPaisa),
              dueDate,
              paymentChannel: dto.paymentChannel,
              bankName: dto.bankName,
              bankBranch: dto.bankBranch,
              iban: dto.iban,
              snapshotJson: snapshot as unknown as Prisma.InputJsonValue,
              status: VoucherStatus.ISSUED,
              issuedById: actorId ?? null,
              issuedByName,
            },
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
    if (original.status === VoucherStatus.PAID) {
      throw new BadRequestException('A paid challan cannot be reissued');
    }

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

    const finePaisa = this.withLateFine(record, original, fineOwedPaisa);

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
    if (original.status === VoucherStatus.PAID) {
      throw new BadRequestException('A paid challan cannot be reissued');
    }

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

    const dueDate = new Date(dto.dueDate);
    if (Number.isNaN(dueDate.getTime())) {
      throw new BadRequestException('dueDate is invalid');
    }

    let finePaisa: number;
    if (dto.fineAmount != null) {
      finePaisa = amountToPaisa(dto.fineAmount);
    } else if (dto.includeFine) {
      finePaisa = this.withLateFine(record, original, fineOwedPaisa);
    } else {
      finePaisa = fineOwedPaisa;
    }
    assertFineWithinCap(record.fineCap, finePaisa, fineOwedPaisa);

    const totalPaisa = amountDuePaisa + finePaisa;
    const year = dueDate.getFullYear();
    const bank = {
      name: dto.bankName ?? original.bankName,
      branch: dto.bankBranch ?? original.bankBranch,
      iban: dto.iban ?? original.iban,
      channel: dto.paymentChannel ?? original.paymentChannel,
    };

    const issuedByName = await this.actorName(actorId);

    for (let attempt = 0; attempt < 5; attempt++) {
      const voucherNo = await this.nextVoucherNo(year, attempt);
      const snapshot = buildChallanSnapshot(record, installment, {
        voucherNo,
        amountDue: paisaToAmount(amountDuePaisa),
        fine: paisaToAmount(finePaisa),
        total: paisaToAmount(totalPaisa),
        dueDate,
        bank,
      });

      try {
        return await this.prisma.$transaction(async (tx) => {
          // Takes the record lock, so the checks below cannot be raced.
          await this.saveTargetFine(tx, record, installment, finePaisa);
          const live = await tx.feeVoucher.findFirst({
            where: {
              studentFeeRecordId: record.id,
              installmentId: original.installmentId,
              status: VoucherStatus.ISSUED,
              id: { not: original.id },
            },
            select: { voucherNo: true },
          });
          if (live) {
            throw new ConflictException(
              `Another active challan (${live.voucherNo}) already exists for this fee`,
            );
          }
          await this.assertNoWaitingPayment(tx, original.id);
          const voucher = await tx.feeVoucher.create({
            data: {
              studentFeeRecordId: record.id,
              installmentId: installment?.id ?? null,
              type: installment ? VoucherType.INSTALLMENT : VoucherType.FULL,
              voucherNo,
              amountDue: paisaToAmount(amountDuePaisa),
              fineAmount: paisaToAmount(finePaisa),
              totalAmount: paisaToAmount(totalPaisa),
              dueDate,
              paymentChannel: bank.channel ?? undefined,
              bankName: bank.name ?? undefined,
              bankBranch: bank.branch ?? undefined,
              iban: bank.iban ?? undefined,
              snapshotJson: snapshot as unknown as Prisma.InputJsonValue,
              status: VoucherStatus.ISSUED,
              reissuedFromId: original.id,
              issuedById: actorId ?? null,
              issuedByName,
            },
          });
          await tx.feeVoucher.update({
            where: { id: original.id },
            data: { status: VoucherStatus.REISSUED },
          });
          await tx.auditLog.create({
            data: auditEntry({
              entity: 'FeeVoucher',
              entityId: voucher.id,
              action: 'reissue',
              actorId,
              amount: paisaToAmount(totalPaisa),
              afterJson: {
                voucherNo,
                reissuedFrom: original.id,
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
  async applyFine(id: string, dto: ApplyFineDto, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const voucher = await this.lockVoucher(tx, id);
      if (
        voucher.status !== VoucherStatus.ISSUED &&
        voucher.status !== VoucherStatus.EXPIRED
      ) {
        throw new BadRequestException(
          'A fine can only be applied to an active or expired challan',
        );
      }

      const record = voucher.studentFeeRecord;
      const finePaisa =
        dto.fineAmount != null
          ? amountToPaisa(dto.fineAmount)
          : computeFinePaisa({
              dueDate: voucher.dueDate,
              graceDays: record.graceDays,
              dailyFineAmount: record.dailyFineAmount,
              fineCap: record.fineCap,
            });
      assertFineWithinCap(
        record.fineCap,
        finePaisa,
        amountToPaisa((voucher.installment ?? record).fineAmount),
      );
      const totalPaisa = amountToPaisa(voucher.amountDue) + finePaisa;

      const updated = await tx.feeVoucher.update({
        where: { id },
        data: {
          fineAmount: paisaToAmount(finePaisa),
          totalAmount: paisaToAmount(totalPaisa),
        },
      });

      // Keep the record/installment fine consistent.
      if (voucher.installmentId && voucher.installment) {
        await tx.feeInstallment.update({
          where: { id: voucher.installment.id },
          data: { fineAmount: paisaToAmount(finePaisa) },
        });
        const sumFinePaisa = record.installments.reduce(
          (acc, i) =>
            acc + (i.id === voucher.installmentId ? finePaisa : amountToPaisa(i.fineAmount)),
          0,
        );
        await tx.studentFeeRecord.update({
          where: { id: record.id },
          data: { fineAmount: paisaToAmount(sumFinePaisa) },
        });
      } else {
        await tx.studentFeeRecord.update({
          where: { id: record.id },
          data: { fineAmount: paisaToAmount(finePaisa) },
        });
      }

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'FeeVoucher',
          entityId: voucher.id,
          action: 'apply_fine',
          actorId,
          amount: paisaToAmount(finePaisa),
          remarks: dto.remarks ?? null,
        }),
      });

      return updated;
    });
  }

  // PATCH /finance/vouchers/:id/cancel
  async cancel(id: string, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const voucher = await this.lockVoucher(tx, id);
      if (voucher.status === VoucherStatus.PAID) {
        throw new BadRequestException('A paid challan cannot be cancelled');
      }
      await this.assertNoWaitingPayment(tx, id);
      const updated = await tx.feeVoucher.update({
        where: { id },
        data: { status: VoucherStatus.CANCELLED },
      });
      await tx.auditLog.create({
        data: auditEntry({
          entity: 'FeeVoucher',
          entityId: voucher.id,
          action: 'cancel',
          actorId,
        }),
      });
      return updated;
    });
  }

  // GET /finance/vouchers/:id/print
  /** Marks the challan as printed and returns printable HTML. */
  async printHtml(id: string, actorId?: string): Promise<string> {
    const voucher = await this.prisma.feeVoucher.findUnique({ where: { id } });
    if (!voucher) throw new NotFoundException('Voucher not found');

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
    const dueDate = new Date(scope.dueDate);
    if (Number.isNaN(dueDate.getTime())) {
      throw new BadRequestException('dueDate is invalid');
    }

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

  // GET /finance/vouchers/classes/print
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

  // GET /finance/vouchers/print-student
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
   * Fine already owed plus what accrued since the deadline this challan
   * missed. The plan's cap limits the sum but never lowers a fine already owed.
   */
  private withLateFine(
    record: RecordWithDetails,
    original: { dueDate: Date },
    fineOwedPaisa: number,
  ): number {
    const total =
      fineOwedPaisa +
      computeFinePaisa({
        dueDate: original.dueDate,
        graceDays: record.graceDays,
        dailyFineAmount: record.dailyFineAmount,
        fineCap: record.fineCap,
      });
    return record.fineCap == null
      ? total
      : Math.max(fineOwedPaisa, Math.min(total, amountToPaisa(record.fineCap)));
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
    const newFinePaisa = fineOwedPaisa + finePaidPaisa;
    const deltaPaisa = newFinePaisa - amountToPaisa(target.fineAmount);
    if (deltaPaisa === 0) return;

    if (installment) {
      await tx.feeInstallment.update({
        where: { id: installment.id },
        data: { fineAmount: paisaToAmount(newFinePaisa) },
      });
    }
    await tx.studentFeeRecord.update({
      where: { id: record.id },
      data: {
        fineAmount: paisaToAmount(
          Math.max(0, amountToPaisa(record.fineAmount) + deltaPaisa),
        ),
      },
    });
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
      include: RECORD_INCLUDE,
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
      include: RECORD_INCLUDE,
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
      if (r.installmentCount > 1 && unpaid.length > 0) {
        const next = unpaid[0];
        if (liveKeys.has(next.id)) continue;
        units.push({
          record: r,
          installment: next,
          amountDuePaisa: Math.max(
            0,
            amountToPaisa(next.amount) +
              amountToPaisa(next.fineAmount) -
              amountToPaisa(next.paidAmount),
          ),
        });
        continue;
      }

      const remaining =
        amountToPaisa(r.netAmount) +
        amountToPaisa(r.fineAmount) -
        amountToPaisa(r.paidAmount);
      if (remaining <= 0 || liveKeys.has(`R:${r.id}`)) continue;
      units.push({
        record: r,
        installment: null,
        amountDuePaisa: remaining,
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

    const year = dueDate.getFullYear();
    const last = await this.lastVoucherSeq(year, tx);
    const rows = units.map((u, index) => {
      const voucherNo = generateVoucherNo(year, last + 1 + index);
      const snapshot = buildChallanSnapshot(u.record, u.installment, {
        voucherNo,
        amountDue: paisaToAmount(u.amountDuePaisa),
        fine: '0',
        total: paisaToAmount(u.amountDuePaisa),
        dueDate,
        bank: { name: null, branch: null, iban: null, channel: null },
      });

      return {
        studentFeeRecordId: u.record.id,
        installmentId: u.installment?.id ?? null,
        type: u.installment ? VoucherType.INSTALLMENT : VoucherType.FULL,
        voucherNo,
        amountDue: paisaToAmount(u.amountDuePaisa),
        fineAmount: '0',
        totalAmount: paisaToAmount(u.amountDuePaisa),
        dueDate,
        paymentChannel: null,
        bankName: null,
        bankBranch: null,
        iban: null,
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
          units.reduce((sum, u) => sum + u.amountDuePaisa, 0),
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
