import { Injectable, NotFoundException } from '@nestjs/common';
import { ROLES } from '../../common/constants/roles';
import { PrismaService } from '../../database/prisma.service';
import { Prisma } from '../../generated/prisma/client';
import { AnnouncementAudience } from '../../generated/prisma/enums';
import { CreateAnnouncementDto } from './dto/create-announcement.dto';
import {
  AnnouncementFeedDto,
  QueryAnnouncementsDto,
} from './dto/query-announcements.dto';
import { UpdateAnnouncementDto } from './dto/update-announcement.dto';

/** What each role may read. Roles that are not listed read nothing. */
const AUDIENCES_BY_ROLE: Record<string, AnnouncementAudience[]> = {
  [ROLES.STUDENT]: [AnnouncementAudience.ALL, AnnouncementAudience.STUDENTS],
  [ROLES.FACULTY]: [AnnouncementAudience.ALL, AnnouncementAudience.FACULTY],
  [ROLES.ADMIN]: Object.values(AnnouncementAudience),
};

// Readers never see which admin account published an announcement.
const FEED_SELECT = {
  id: true,
  title: true,
  body: true,
  audience: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AnnouncementSelect;

const ADMIN_SELECT = {
  ...FEED_SELECT,
  createdBy: { select: { username: true } },
} satisfies Prisma.AnnouncementSelect;

@Injectable()
export class AnnouncementsService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /announcements
  create(dto: CreateAnnouncementDto, actorId: string) {
    return this.prisma.announcement.create({
      data: { ...dto, createdById: actorId },
      select: ADMIN_SELECT,
    });
  }

  // GET /announcements
  findAll(query: QueryAnnouncementsDto) {
    return this.paginate(
      query.audience ? { audience: query.audience } : {},
      query,
      ADMIN_SELECT,
    );
  }

  // GET /announcements/feed
  async feed(roleId: string, query: AnnouncementFeedDto) {
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { name: true },
    });
    const audiences = AUDIENCES_BY_ROLE[role?.name ?? ''] ?? [];
    return this.paginate({ audience: { in: audiences } }, query, FEED_SELECT);
  }

  // PATCH /announcements/:id
  async update(id: string, dto: UpdateAnnouncementDto) {
    await this.ensureExists(id);
    return this.prisma.announcement.update({
      where: { id },
      data: dto,
      select: ADMIN_SELECT,
    });
  }

  // DELETE /announcements/:id
  async remove(id: string) {
    await this.ensureExists(id);
    await this.prisma.announcement.delete({ where: { id } });
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async ensureExists(id: string) {
    const found = await this.prisma.announcement.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Announcement not found');
  }

  private async paginate<S extends Prisma.AnnouncementSelect>(
    where: Prisma.AnnouncementWhereInput,
    query: AnnouncementFeedDto,
    select: S,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [data, total] = await Promise.all([
      this.prisma.announcement.findMany({
        where,
        select,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.announcement.count({ where }),
    ]);
    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    };
  }
}
