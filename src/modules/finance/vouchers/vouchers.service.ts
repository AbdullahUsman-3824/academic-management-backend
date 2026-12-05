import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma, FeeVoucher } from '../../../generated/prisma/client';
import { VoucherStatus } from '../../../generated/prisma/enums';
import { IssueVoucherDto } from './dto/issue-voucher.dto';
import { ReissueVoucherDto } from './dto/reissue-voucher.dto';
import { ApplyFineDto } from './dto/apply-fine.dto';
import { QueryVouchersDto } from './dto/query-vouchers.dto';
import { amountToPaisa, paisaToAmount } from '../common/money.util';
import { generateVoucherNo, computeFinePaisa } from '../common/voucher.util';
import { renderChallanHtml, type ChallanSnapshot } from './challan.html';
import { auditEntry } from '../common/audit.util';

type RecordWithDetails = Prisma.StudentFeeRecordGetPayload<{
  include: {
    student: { include: { batch: { select: { name: true } } } };
    batchFeePlan: {
      select: {
        id: true;
        name: true;
        semester: { select: { number: true } };
        academicSession: { select: { name: true } };
      };
    };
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
          include: { batch: { select: { name: true } } },
        },
        batchFeePlan: {
          select: {
            id: true,
            name: true,
            semester: { select: { number: true } },
            academicSession: { select: { name: true } },
          },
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
    };
  }

  private nextVoucherNo(year: number, offset: number): Promise<string> {
    return this.prisma
      .feeVoucher.count()
      .then((count) => generateVoucherNo(year, count + 1 + offset));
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
              issuedById: actorId as string,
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
              issuedById: actorId as string,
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
    ]);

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

    await this.prisma.feeVoucher.update({
      where: { id },
      data: { printedAt: new Date(), printedById: actorId ?? voucher.printedById },
    });

    return renderChallanHtml(voucher.snapshotJson as unknown as ChallanSnapshot);
  }
}
