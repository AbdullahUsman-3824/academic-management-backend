import { PrismaService } from '../../../database/prisma.service';
import { SemesterService } from './semester.service';

describe('SemesterService', () => {
  it('lists active semesters available to the batch program duration', async () => {
    const semesters = [{ id: 'semester-1', number: 1 }];
    const prisma = {
      batch: {
        findUnique: jest.fn().mockResolvedValue({ programDuration: 4 }),
      },
      semester: {
        findMany: jest.fn().mockResolvedValue(semesters),
      },
    };
    const service = new SemesterService(prisma as unknown as PrismaService);

    await expect(service.findForBatch('batch-1')).resolves.toEqual(semesters);
    expect(prisma.batch.findUnique).toHaveBeenCalledWith({
      where: { id: 'batch-1' },
      select: { programDuration: true },
    });
    expect(prisma.semester.findMany).toHaveBeenCalledWith({
      where: { isActive: true, number: { gte: 1, lte: 8 } },
      orderBy: { number: 'asc' },
      select: { id: true, number: true },
    });
  });
});
