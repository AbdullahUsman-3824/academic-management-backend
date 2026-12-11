import { PrismaService } from '../../../database/prisma.service';
import { BatchStatus } from '../../../generated/prisma/enums';
import { BatchService } from './batch.service';
import { SystemSettingsService } from '../../system-settings/system-settings.service';

describe('BatchService', () => {
  it('returns only batch IDs and names for dropdowns, filtered by status', async () => {
    const batches = [{ id: 'batch-1', name: 'Batch 2026' }];
    const prisma = {
      batch: {
        findMany: jest.fn().mockResolvedValue(batches),
      },
    };
    const service = new BatchService(
      prisma as unknown as PrismaService,
      {} as unknown as SystemSettingsService,
    );

    await expect(service.listForSelect(BatchStatus.ACTIVE)).resolves.toEqual(
      batches,
    );
    expect(prisma.batch.findMany).toHaveBeenCalledWith({
      where: { status: BatchStatus.ACTIVE },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true },
    });
  });
});
