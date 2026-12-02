import { PrismaService } from '../../../../database/prisma.service';
import { StudentAcademicRecordService } from '../../../academic/services/student-academic-record.service';
import { RoleService } from '../../../user/role/role.service';
import { UserService } from '../../../user/user.service';
import { StudentsService } from './students.service';

describe('StudentsService', () => {
  it('returns only IDs, full names, and registration numbers for options', async () => {
    const students = [
      {
        id: 'student-1',
        firstName: 'Alex',
        middleName: 'Q',
        lastName: 'Student',
        stdRegNumber: '2024-CS-001',
      },
    ];
    const prisma = {
      student: {
        findMany: jest.fn().mockResolvedValue(students),
      },
    };
    const service = new StudentsService(
      prisma as unknown as PrismaService,
      {} as unknown as UserService,
      {} as unknown as RoleService,
      {} as unknown as StudentAcademicRecordService,
    );

    await expect(service.listOptions()).resolves.toEqual([
      {
        id: 'student-1',
        name: 'Alex Q Student',
        regNumber: '2024-CS-001',
      },
    ]);
    expect(prisma.student.findMany).toHaveBeenCalledWith({
      select: {
        id: true,
        firstName: true,
        middleName: true,
        lastName: true,
        stdRegNumber: true,
      },
      orderBy: [{ stdRegNumber: 'asc' }, { id: 'asc' }],
    });
  });
});
