
import { Test, TestingModule } from '@nestjs/testing';

import { AppController } from './app.controller';
import { PrismaService } from './prisma/prisma.service';

describe('AppController', () => {
  let controller: AppController;

  const prismaServiceMock = {
    $queryRaw: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    prismaServiceMock.$queryRaw.mockResolvedValue([
      { '?column?': 1 },
    ]);

    const module: TestingModule =
      await Test.createTestingModule({
        controllers: [AppController],
        providers: [
          {
            provide: PrismaService,
            useValue: prismaServiceMock,
          },
        ],
      }).compile();

    controller = module.get<AppController>(AppController);
  });

  describe('health', () => {
    it('should return API and database status', async () => {
      const result = await controller.health();

      expect(result).toEqual({
        status: 'ok',
        service: 'lifeflow-api',
        database: 'connected',
        timestamp: expect.any(String),
      });

      expect(prismaServiceMock.$queryRaw).toHaveBeenCalledTimes(1);
    });
  });
});
