import { PrismaClient } from '../../src/generated/prisma/client.js';
import { SEMESTERS } from '../../src/common/constants/semesters.js';

export async function seedSemesters(prisma: PrismaClient) {
  console.log('🎓 Seeding Semesters...');

  for (const semester of SEMESTERS) {
    // The Semester model only stores number/min/max/isActive — pick those
    // fields so extra keys in the constant (name, displayName) don't break it.
    const data = {
      number: semester.number,
      minCredits: semester.minCredits,
      maxCredits: semester.maxCredits,
      isActive: semester.isActive,
    };
    await prisma.semester.upsert({
      where: { number: semester.number },
      update: data,
      create: data,
    });
  }

  console.log(`   ✓ Created ${SEMESTERS.length} semesters`);
}
