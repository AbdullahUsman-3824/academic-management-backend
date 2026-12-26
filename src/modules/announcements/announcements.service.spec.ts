import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { AnnouncementsService } from './announcements.service';

function build(roleName: string | null = 'student') {
  const announcement = {
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(45),
    findUnique: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue({}),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const role = {
    findUnique: jest
      .fn()
      .mockResolvedValue(roleName ? { name: roleName } : null),
  };
  const service = new AnnouncementsService({
    announcement,
    role,
  } as unknown as PrismaService);
  return { service, announcement };
}

describe('AnnouncementsService', () => {
  it.each([
    ['student', ['ALL', 'STUDENTS']],
    ['faculty', ['ALL', 'FACULTY']],
    ['admin', ['ALL', 'STUDENTS', 'FACULTY']],
    ['finance', []],
    [null, []],
  ])('shows a %s only the audiences meant for them', async (role, expected) => {
    const { service, announcement } = build(role);
    await service.feed('role-1', {});
    const where = { audience: { in: expected } };
    expect(announcement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where }),
    );
    expect(announcement.count).toHaveBeenCalledWith({ where });
  });

  it('does not expose the publishing account to readers', async () => {
    const { service, announcement } = build();
    await service.feed('role-1', {});
    const [args] = announcement.findMany.mock.calls[0] as [
      { select: Record<string, unknown> },
    ];
    expect(args.select).not.toHaveProperty('createdBy');
  });

  it('returns newest first, one page at a time', async () => {
    const { service, announcement } = build();
    const result = await service.findAll({ page: 2, limit: 20 });
    expect(announcement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 20,
        take: 20,
      }),
    );
    expect(result.meta).toEqual({
      page: 2,
      limit: 20,
      total: 45,
      totalPages: 3,
    });
  });

  it('records who published an announcement', async () => {
    const { service, announcement } = build();
    const dto = { title: 'Eid', body: 'Closed', audience: 'ALL' as const };
    await service.create(dto, 'admin-1');
    expect(announcement.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { ...dto, createdById: 'admin-1' } }),
    );
  });

  it('refuses to edit or delete a missing announcement', async () => {
    const { service, announcement } = build();
    await expect(service.update('x', { title: 'a' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.remove('x')).rejects.toBeInstanceOf(NotFoundException);
    expect(announcement.update).not.toHaveBeenCalled();
    expect(announcement.delete).not.toHaveBeenCalled();
  });
});
