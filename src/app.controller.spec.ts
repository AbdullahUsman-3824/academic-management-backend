import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './database/prisma.service';

jest.mock('./database/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

describe('AppController', () => {
  let appController: AppController;
  const prisma = { $queryRaw: jest.fn() };

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('health', () => {
    it('reports ok while the database answers', async () => {
      prisma.$queryRaw.mockResolvedValue([]);
      await expect(appController.getHealth()).resolves.toEqual({
        status: 'ok',
        database: 'up',
      });
    });

    it('answers 503 without the reason when the database fails', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      prisma.$queryRaw.mockRejectedValue(new Error('host db.internal refused'));
      await expect(appController.getHealth()).rejects.toMatchObject({
        status: 503,
        response: { status: 'error', database: 'down' },
      });
    });

    it('answers 503 when the database hangs', async () => {
      jest.useFakeTimers();
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      prisma.$queryRaw.mockReturnValue(new Promise(() => {}));
      const result = expect(appController.getHealth()).rejects.toMatchObject({
        status: 503,
      });
      await jest.advanceTimersByTimeAsync(3_000);
      await result;
    });
  });
});
