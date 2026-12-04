import { Test, TestingModule } from '@nestjs/testing';
import { ResultsController } from './results.controller';
import { ResultsService } from './results.service';
import { PrismaService } from '../../../database/prisma.service';

jest.mock('@nestjs/platform-express', () => ({
  // Nest instantiates interceptors as injectables, so return a constructible class.
  FileInterceptor: jest.fn(() => class {}),
}));

describe('ResultsController', () => {
  let controller: ResultsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ResultsController],
      providers: [
        {
          provide: ResultsService,
          useValue: { generateBulkEntryTemplate: jest.fn() },
        },
        { provide: PrismaService, useValue: {} },
      ],
    }).compile();

    controller = module.get<ResultsController>(ResultsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
