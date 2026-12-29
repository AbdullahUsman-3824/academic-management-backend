import { ValidationPipe, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import express from 'express';
import { AppModule } from './app.module';
import { createCorsOptionsDelegate } from './common/cors/cors-options';
import {
  parseTrustProxy,
  securityHeaders,
} from './common/security/http-security';
import 'dotenv/config';

const logger = new Logger('Bootstrap');

async function bootstrap() {
  // --- Fail fast: don't let the app boot with broken CORS config ---
  const rawOrigins = process.env.CORS_ORIGIN;

  if (!rawOrigins || rawOrigins.trim() === '') {
    throw new Error(
      'CORS_ORIGIN env var is missing or empty. Set it to a comma-separated list of allowed origins (e.g. https://myapp.com,https://admin.myapp.com)',
    );
  }

  const corsOrigins = rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    // normalize: strip trailing slash so "https://x.com/" and "https://x.com" both work
    .map((origin) => origin.replace(/\/$/, ''));

  if (corsOrigins.length === 0) {
    throw new Error(
      'CORS_ORIGIN resolved to an empty list after parsing. Check the env var value.',
    );
  }

  // Warn (don't silently fail) on obviously malformed entries
  for (const origin of corsOrigins) {
    if (!/^https?:\/\//.test(origin)) {
      logger.warn(
        `CORS_ORIGIN entry "${origin}" is missing a protocol (http:// or https://) — it will never match a browser's Origin header.`,
      );
    }
  }

  logger.log(`CORS allowed origins: ${corsOrigins.join(', ')}`);

  const isProduction = process.env.NODE_ENV === 'production';

  // Student profile images are posted as base64 JSON. The 500 KB image cap
  // expands to roughly 670 KB, so a 1 MB request body is enough.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
  app.use(securityHeaders());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.use(cookieParser());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors(createCorsOptionsDelegate(corsOrigins, isProduction, logger));

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  logger.log(`Application running on port ${port}`);
}

void bootstrap();
