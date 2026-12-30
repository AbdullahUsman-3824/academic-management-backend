/** User lookups for tests: ids that start with "boss" are admins. */
export const fakeUsers = () => ({
  findUnique: jest.fn(({ where }: { where: { id: string } }) => ({
    username: where.id,
    role: { name: where.id.startsWith('boss') ? 'admin' : 'finance' },
  })),
});
