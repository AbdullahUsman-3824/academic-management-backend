import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma, FeeVoucher } from '../../../generated/prisma/client';
import {
  VoucherStatus,
  FeeRecordStatus,
  InstallmentStatus,
  StudentAcademicRecordStatus,
} from '../../../generated/prisma/enums';
import { IssueVoucherDto } from './dto/issue-voucher.dto';
import { ReissueVoucherDto } from './dto/reissue-voucher.dto';
import { ApplyFineDto } from './dto/apply-fine.dto';
import { QueryVouchersDto } from './dto/query-vouchers.dto';
import {
  ClassBlockDto,
  ClassScopeDto,
  ClassVisibilityDto,
} from './dto/class-vouchers.dto';
import { amountToPaisa, paisaToAmount } from '../common/money.util';
import { generateVoucherNo, computeFinePaisa } from '../common/voucher.util';
import {
  renderChallanHtml,
  renderChallansHtml,
  type ChallanSnapshot,
} from './challan.html';
import { auditEntry } from '../common/audit.util';

type RecordWithDetails = Prisma.StudentFeeRecordGetPayload<{
  include: {
    student: {
      include: {
        batch: { select: { name: true; programDuration: true } };
      };
    };
    batchFeePlan: {
      select: {
        id: true;
        name: true;
        semester: { select: { number: true } };
        academicSession: { select: { name: true } };
      };
    };
    studentAcademicRecord: { select: { section: { select: { name: true } } } };
    installments: true;
  };
}>;

const FULL_NAME = (s: { firstName: string; middleName?: string | null; lastName?: string | null }) =>
  [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ');

@Injectable()
export class VouchersService {
  constructor(private readonly prisma: PrismaService) {}

  private isUnique(e: unknown): boolean {
    return (
      e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
    );
  }

  private loadRecord(id: string): Promise<RecordWithDetails | null> {
    return this.prisma.studentFeeRecord.findUnique({
      where: { id },
      include: {
        student: {
          include: {
            batch: { select: { name: true, programDuration: true } },
          },
        },
        batchFeePlan: {
          select: {
            id: true,
            name: true,
            semester: { select: { number: true } },
            academicSession: { select: { name: true } },
          },
        },
        studentAcademicRecord: {
          select: { section: { select: { name: true } } },
        },
        installments: { orderBy: { sequence: 'asc' } },
      },
    });
  }

  private buildSnapshot(
    record: RecordWithDetails,
    installment: RecordWithDetails['installments'][number] | null,
    p: {
      voucherNo: string;
      amountDue: string;
      fine: string;
      total: string;
      validFrom: Date;
      validUntil: Date;
      bank: { name?: string | null; branch?: string | null; iban?: string | null; channel?: string | null };
    },
  ): ChallanSnapshot {
    const components = Array.isArray(record.componentsSnapshot)
      ? (record.componentsSnapshot as Array<{ name: string; amount: number }>).map(
          (c) => ({ name: c.name, amount: String(c.amount) }),
        )
      : [];

    return {
      voucherNo: p.voucherNo,
      issuedAt: new Date().toISOString(),
      student: {
        name: FULL_NAME(record.student),
        regNo: record.student.stdRegNumber,
      },
      batch: record.student.batch?.name ?? '—',
      session: record.batchFeePlan.academicSession?.name ?? '—',
      semesterNumber: record.batchFeePlan.semester?.number ?? null,
      installment: installment
        ? {
            sequence: installment.sequence,
            dueDate: installment.dueDate
              ? installment.dueDate.toISOString()
              : null,
          }
        : null,
      components,
      amountDue: p.amountDue,
      fineAmount: p.fine,
      totalAmount: p.total,
      validFrom: p.validFrom.toISOString(),
      validUntil: p.validUntil.toISOString(),
      bank: p.bank,
      // --- Client challan form values ---
      fatherName: record.student.guardianName ?? '',
      mobile: record.student.phone ?? record.student.guardianPhone ?? '',
      section: record.studentAcademicRecord?.section?.name ?? '',
      sessionRange: this.sessionRange(record),
      dueDate: (installment?.dueDate ?? record.dueDate)?.toISOString() ?? null,
      accountNumber: p.bank.iban ?? '',
      lines: this.challanRows(
        amountToPaisa(p.amountDue),
        components,
        p.fine,
      ),
    };
  }

  /** "2027" + 4 years -> "2027-2031"; anything unparseable falls back. */
  private sessionRange(record: RecordWithDetails): string {
    const name = record.student.batch?.name ?? '';
    const start = Number(name.replace(/\D/g, ''));
    const years = record.student.batch?.programDuration ?? 0;
    if (!start || !years) return '';
    return `${start}-${start + years}`;
  }

  /**
   * The challan's DESCRIPTION rows. The admin defines them on the fee plan
   * (each with its own amount), so they are printed by their own names. When a
   * fee is split into installments every row is prorated to what this challan
   * collects, and the leftover paisa is spread over the last rows so the parts
   * always add up to the amount due. The form's Fine and Arrears lines are
   * appended by the system: Fine carries the challan's late fee, Arrears stays
   * empty because every other unpaid fee record gets its own challan.
   */
  private challanRows(
    amountDuePaisa: number,
    components: Array<{ name: string; amount: string }>,
    fine: string,
  ): Array<{ label: string; amount: string }> {
    const finePaisa = amountToPaisa(fine ?? '0');
    const systemRows = (
      rows: Array<{ label: string; amount: string }>,
    ): Array<{ label: string; amount: string }> => {
      const hasFine = rows.some((r) => /fine/i.test(r.label));
      const hasArrears = rows.some((r) => /arrear/i.test(r.label));
      return [
        ...rows,
        ...(hasFine
          ? []
          : [
              {
                label: 'Fine',
                amount: finePaisa ? paisaToAmount(finePaisa) : '',
              },
            ]),
        ...(hasArrears ? [] : [{ label: 'Arrears (any)', amount: '' }]),
      ];
    };

    const rows = components
      .map((c) => ({ name: c.name, paisa: amountToPaisa(c.amount) }))
      .filter((c) => c.paisa > 0);

    if (rows.length === 0) {
      return systemRows([
        {
          label: 'Semester Fee',
          amount: paisaToAmount(amountDuePaisa),
        },
      ]);
    }

    const basePaisa = rows.reduce((sum, c) => sum + c.paisa, 0);
    const shares = rows.map((c) =>
      Math.floor((c.paisa * amountDuePaisa) / basePaisa),
    );
    let leftoverPaisa = amountDuePaisa - shares.reduce((a, b) => a + b, 0);
    for (let i = shares.length - 1; i >= 0 && leftoverPaisa > 0; i--) {
      shares[i] += 1;
      leftoverPaisa -= 1;
    }

    return systemRows(
      rows.map((c, i) => ({
        label: c.name,
        amount: paisaToAmount(shares[i]),
      })),
    );
  }

  private nextVoucherNo(year: number, offset: number): Promise<string> {
    return this.prisma
      .feeVoucher.count()
      .then((count) => generateVoucherNo(year, count + 1 + offset));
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

  async issue(dto: IssueVoucherDto, actorId?: string): Promise<FeeVoucher> {
    const record = await this.loadRecord(dto.studentFeeRecordId);
    if (!record) throw new NotFoundException('Fee record not found');
    if (record.status === 'CANCELLED') {
      throw new BadRequestException('Cannot issue a challan for a cancelled fee record');
    }

    let installment: RecordWithDetails['installments'][number] | null = null;
    let dueDate = record.dueDate;
    let amountDuePaisa: number;

    if (dto.installmentId) {
      installment =
        record.installments.find((i) => i.id === dto.installmentId) ?? null;
      if (!installment) {
        throw new BadRequestException('Installment does not belong to this fee record');
      }
      if (installment.status === 'PAID') {
        throw new BadRequestException('That installment is already paid');
      }
      dueDate = installment.dueDate;
      amountDuePaisa =
        amountToPaisa(installment.amount) - amountToPaisa(installment.paidAmount);
    } else {
      amountDuePaisa =
        amountToPaisa(record.netAmount) - amountToPaisa(record.paidAmount);
    }

    if (amountDuePaisa <= 0) {
      throw new BadRequestException('Nothing is due to issue a challan for');
    }

    const validFrom = new Date(dto.validFrom);
    const validUntil = new Date(dto.validUntil);
    if (validUntil.getTime() < validFrom.getTime()) {
      throw new BadRequestException('validUntil must be on or after validFrom');
    }

    const finePaisa =
      dto.fineAmount != null ? amountToPaisa(dto.fineAmount) : 0;
    const totalPaisa = amountDuePaisa + finePaisa;
    const year = (dueDate ?? new Date()).getFullYear();

    const bank = {
      name: dto.bankName ?? null,
      branch: dto.bankBranch ?? null,
      iban: dto.iban ?? null,
      channel: dto.paymentChannel ?? null,
    };

    const issuedByName = await this.actorName(actorId);

    for (let attempt = 0; attempt < 5; attempt++) {
      const voucherNo = await this.nextVoucherNo(year, attempt);
      const snapshot = this.buildSnapshot(record, installment, {
        voucherNo,
        amountDue: paisaToAmount(amountDuePaisa),
        fine: paisaToAmount(finePaisa),
        total: paisaToAmount(totalPaisa),
        validFrom,
        validUntil,
        bank,
      });

      try {
        return await this.prisma.$transaction(async (tx) => {
          const voucher = await tx.feeVoucher.create({
            data: {
              studentFeeRecordId: record.id,
              installmentId: installment?.id ?? null,
              voucherNo,
              amountDue: paisaToAmount(amountDuePaisa),
              fineAmount: paisaToAmount(finePaisa),
              totalAmount: paisaToAmount(totalPaisa),
              validFrom,
              validUntil,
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
              afterJson: { voucherNo, installmentId: installment?.id ?? null },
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

    let installment: RecordWithDetails['installments'][number] | null = null;
    let dueDate = record.dueDate;
    let amountDuePaisa: number;

    if (original.installmentId) {
      installment =
        record.installments.find((i) => i.id === original.installmentId) ?? null;
      dueDate = installment?.dueDate ?? record.dueDate;
      amountDuePaisa = installment
        ? amountToPaisa(installment.amount) - amountToPaisa(installment.paidAmount)
        : amountToPaisa(record.netAmount) - amountToPaisa(record.paidAmount);
    } else {
      amountDuePaisa =
        amountToPaisa(record.netAmount) - amountToPaisa(record.paidAmount);
    }

    if (amountDuePaisa <= 0) {
      throw new BadRequestException('Nothing is due to reissue a challan for');
    }

    let finePaisa: number;
    if (dto.fineAmount != null) {
      finePaisa = amountToPaisa(dto.fineAmount);
    } else if (dto.includeFine) {
      finePaisa = computeFinePaisa({
        dueDate,
        graceDays: record.graceDays,
        dailyFineAmount: record.dailyFineAmount,
        fineCap: record.fineCap,
      });
    } else {
      finePaisa = amountToPaisa(original.fineAmount);
    }

    const validFrom = new Date(dto.validFrom);
    const validUntil = new Date(dto.validUntil);
    if (validUntil.getTime() < validFrom.getTime()) {
      throw new BadRequestException('validUntil must be on or after validFrom');
    }

    const totalPaisa = amountDuePaisa + finePaisa;
    const year = (dueDate ?? new Date()).getFullYear();
    const bank = {
      name: dto.bankName ?? original.bankName,
      branch: dto.bankBranch ?? original.bankBranch,
      iban: dto.iban ?? original.iban,
      channel: dto.paymentChannel ?? original.paymentChannel,
    };

    const issuedByName = await this.actorName(actorId);

    for (let attempt = 0; attempt < 5; attempt++) {
      const voucherNo = await this.nextVoucherNo(year, attempt);
      const snapshot = this.buildSnapshot(record, installment, {
        voucherNo,
        amountDue: paisaToAmount(amountDuePaisa),
        fine: paisaToAmount(finePaisa),
        total: paisaToAmount(totalPaisa),
        validFrom,
        validUntil,
        bank,
      });

      try {
        return await this.prisma.$transaction(async (tx) => {
          const voucher = await tx.feeVoucher.create({
            data: {
              studentFeeRecordId: record.id,
              installmentId: installment?.id ?? null,
              voucherNo,
              amountDue: paisaToAmount(amountDuePaisa),
              fineAmount: paisaToAmount(finePaisa),
              totalAmount: paisaToAmount(totalPaisa),
              validFrom,
              validUntil,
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
              afterJson: { voucherNo, reissuedFrom: original.id },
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

  async applyFine(id: string, dto: ApplyFineDto, actorId?: string) {
    const voucher = await this.prisma.feeVoucher.findUnique({
      where: { id },
      include: {
        studentFeeRecord: { include: { installments: true } },
        installment: true,
      },
    });
    if (!voucher) throw new NotFoundException('Voucher not found');
    if (
      voucher.status === VoucherStatus.PAID ||
      voucher.status === VoucherStatus.CANCELLED
    ) {
      throw new BadRequestException('Cannot apply a fine to a paid/cancelled challan');
    }

    const record = voucher.studentFeeRecord;
    const dueDate = voucher.installment?.dueDate ?? record.dueDate;

    const finePaisa =
      dto.fineAmount != null
        ? amountToPaisa(dto.fineAmount)
        : computeFinePaisa({
            dueDate,
            graceDays: record.graceDays,
            dailyFineAmount: record.dailyFineAmount,
            fineCap: record.fineCap,
          });

    const totalPaisa = amountToPaisa(voucher.amountDue) + finePaisa;

    return this.prisma.$transaction(async (tx) => {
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

  async cancel(id: string, actorId?: string) {
    const voucher = await this.prisma.feeVoucher.findUnique({ where: { id } });
    if (!voucher) throw new NotFoundException('Voucher not found');
    if (voucher.status === VoucherStatus.PAID) {
      throw new BadRequestException('A paid challan cannot be cancelled');
    }
    return this.prisma.$transaction(async (tx) => {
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

  async findAll(query: QueryVouchersDto) {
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
              student: {
                select: { id: true, stdRegNumber: true, firstName: true, lastName: true },
              },
            },
          },
          installment: { select: { id: true, sequence: true } },
        },
      }),
      this.prisma.feeVoucher.count({ where }),
    ], { timeout: 20_000 });

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  async findOne(id: string) {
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
    return voucher;
  }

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

    return renderChallanHtml(voucher.snapshotJson as unknown as ChallanSnapshot);
  }

  // ── Class-level challan control (finance portal) ──────────────────────────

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

    const semesterIds = [
      ...new Set(
        sections
          .map((s) => s.batch?.currentSemesterId)
          .filter((x): x is string => Boolean(x)),
      ),
    ];

    const [dueDates, academicRecords] = await Promise.all([
      semesterIds.length
        ? this.prisma.semesterDueDate.findMany({
            where: { semesterId: { in: semesterIds } },
            select: { semesterId: true, dueDate: true },
          })
        : Promise.resolve<{ semesterId: string; dueDate: Date }[]>([]),
      this.prisma.studentAcademicRecord.findMany({
        where: { section: { batch: {} } },
        select: { id: true, studentId: true, sectionId: true },
      }),
    ]);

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
            validFrom: true,
            validUntil: true,
          },
        })
      : [];

    const dueBySemester = new Map(
      dueDates.map((d) => [d.semesterId, d.dueDate] as [string, Date | null]),
    );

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
      if (!agg.from || v.validFrom < agg.from) agg.from = v.validFrom;
      if (!agg.to || v.validUntil > agg.to) agg.to = v.validUntil;
      liveBySection.set(sectionId, agg);
    }

    return {
      data: sections.map((s) => {
        const semesterId = s.batch?.currentSemesterId ?? null;
        const live = liveBySection.get(s.id);
        const withDue = studentsWithDueBySection.get(s.id)?.size ?? 0;
        return {
          batchId: s.batchId,
          batchName: s.batch?.name ?? '—',
          sectionId: s.id,
          sectionName: s.name,
          semesterNumber: s.batch?.currentSemester?.number ?? null,
          dueDate: semesterId ? (dueBySemester.get(semesterId) ?? null) : null,
          students: studentsBySection.get(s.id)?.size ?? 0,
          studentsWithDue: withDue,
          outstanding: paisaToAmount(owedPaisaBySection.get(s.id) ?? 0),
          challansLive: live?.total ?? 0,
          challansBlocked: live?.blocked ?? 0,
          visibleFrom: live?.from ?? null,
          visibleUntil: live?.to ?? null,
          canIssue: withDue > 0,
        };
      }),
    };
  }

  /**
   * Issue the class's challans in one action. A student who split his fee gets
   * one challan per unpaid installment (each with its own due date); a student
   * paying in full gets a single challan. Already-live challans are left alone,
   * so pressing the button twice does not double-issue.
   */
  async issueClass(scope: ClassScopeDto, actorId?: string) {
    const { recordIds } = await this.classRecordIds(scope);

    const records = await this.prisma.studentFeeRecord.findMany({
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
      include: {
        student: {
          include: { batch: { select: { name: true, programDuration: true } } },
        },
        batchFeePlan: {
          select: {
            id: true,
            name: true,
            semester: { select: { number: true } },
            academicSession: { select: { name: true } },
          },
        },
        studentAcademicRecord: {
          select: { section: { select: { name: true } } },
        },
        installments: { orderBy: { sequence: 'asc' } },
      },
    });
    if (records.length === 0) {
      return { issued: 0, students: 0, skipped: 0 };
    }

    const live = await this.prisma.feeVoucher.findMany({
      where: {
        studentFeeRecordId: { in: records.map((r) => r.id) },
        status: VoucherStatus.ISSUED,
      },
      select: { studentFeeRecordId: true, installmentId: true },
    });
    const liveKeys = new Set(
      live.map((v) => v.installmentId ?? `R:${v.studentFeeRecordId}`),
    );

    type Unit = {
      record: (typeof records)[number];
      installment: (typeof records)[number]['installments'][number] | null;
      dueDate: Date | null;
      amountDuePaisa: number;
    };

    const now = new Date();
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

      if (r.installmentCount > 1 && unpaid.length > 0) {
        for (const inst of unpaid) {
          if (liveKeys.has(inst.id)) continue;
          units.push({
            record: r,
            installment: inst,
            dueDate: inst.dueDate,
            amountDuePaisa: Math.max(
              0,
              amountToPaisa(inst.amount) +
                amountToPaisa(inst.fineAmount) -
                amountToPaisa(inst.paidAmount),
            ),
          });
        }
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
        dueDate: r.dueDate,
        amountDuePaisa: remaining,
      });
    }

    if (units.length === 0) {
      return {
        issued: 0,
        students: 0,
        skipped: live.length,
      };
    }

    const issuedByName = await this.actorName(actorId);
    const year = now.getFullYear();
    const base = await this.prisma.feeVoucher.count();
    const defaultUntil = new Date(now.getTime() + 30 * 86_400_000);

    const buildRows = (offset: number) =>
      units.map((u, index) => {
        const voucherNo = generateVoucherNo(year, offset + 1 + index);
        const validUntil =
          u.dueDate && u.dueDate > now ? u.dueDate : defaultUntil;
        const snapshot = this.buildSnapshot(u.record, u.installment, {
          voucherNo,
          amountDue: paisaToAmount(u.amountDuePaisa),
          fine: '0',
          total: paisaToAmount(u.amountDuePaisa),
          validFrom: now,
          validUntil,
          bank: { name: null, branch: null, iban: null, channel: null },
        });

        return {
          studentFeeRecordId: u.record.id,
          installmentId: u.installment?.id ?? null,
          voucherNo,
          amountDue: paisaToAmount(u.amountDuePaisa),
          fineAmount: '0',
          totalAmount: paisaToAmount(u.amountDuePaisa),
          validFrom: now,
          validUntil,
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
    try {
      await this.prisma.feeVoucher.createMany({ data: buildRows(base) });
    } catch (e) {
      if (!this.isUnique(e)) throw e;
      const fresh = await this.prisma.feeVoucher.count();
      await this.prisma.feeVoucher.createMany({ data: buildRows(fresh) });
    }

    const students = new Set(units.map((u) => u.record.studentId)).size;
    await this.prisma.auditLog.create({
      data: auditEntry({
        entity: 'FeeVoucher',
        entityId: `${scope.batchId}:${scope.sectionId ?? 'all'}`,
        action: 'issue_class',
        actorId,
        amount: paisaToAmount(
          units.reduce((sum, u) => sum + u.amountDuePaisa, 0),
        ),
        afterJson: { challans: units.length, students },
      }),
    });

    return { issued: units.length, students, skipped: live.length };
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

  /** "Show challan till date" — moves the class's student-visible window. */
  async setClassVisibility(dto: ClassVisibilityDto, actorId?: string) {
    const feeRecordIds = await this.classFeeRecordIds(dto);
    const validFrom = new Date(dto.validFrom);
    const validUntil = new Date(dto.validUntil);
    if (validUntil.getTime() < validFrom.getTime()) {
      throw new BadRequestException('The window must end on or after it starts.');
    }

    const res = await this.prisma.feeVoucher.updateMany({
      where: {
        studentFeeRecordId: { in: feeRecordIds },
        status: VoucherStatus.ISSUED,
      },
      data: { validFrom, validUntil },
    });

    await this.prisma.auditLog.create({
      data: auditEntry({
        entity: 'FeeVoucher',
        entityId: `${dto.batchId}:${dto.sectionId ?? 'all'}`,
        action: 'visibility_class',
        actorId,
        afterJson: { validFrom: dto.validFrom, validUntil: dto.validUntil, updated: res.count },
      }),
    });

    return { updated: res.count, validFrom, validUntil };
  }

  /** Stop / reopen a class's challans. Validity and status stay untouched. */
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
        entityId: `${dto.batchId}:${dto.sectionId ?? 'all'}`,
        action: dto.blocked ? 'stop_class' : 'reopen_class',
        actorId,
        afterJson: { blocked: dto.blocked, updated: res.count },
      }),
    });

    return { updated: res.count, blocked: dto.blocked };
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
    );
  }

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
}
