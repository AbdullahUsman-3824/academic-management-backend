import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from './database/prisma.service';

const HEALTH_TIMEOUT_MS = 3_000;

@Injectable()
export class AppService {
  private readonly logger = new Logger(AppService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /
  getHello(): string {
    return 'Hello World!';
  }

  // GET /health
  /** The route is public, so the reason for a failure goes only to the log. */
  async getHealth(): Promise<{ status: string; database: string }> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('the database took too long')),
            HEALTH_TIMEOUT_MS,
          );
        }),
      ]);
      return { status: 'ok', database: 'up' };
    } catch (error) {
      this.logger.error(`Health check failed: ${String(error)}`);
      throw new ServiceUnavailableException({
        status: 'error',
        database: 'down',
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
