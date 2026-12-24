import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, urlencoded } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { parseCorsOrigins, securityHeaders } from './common/security/security-policy';
import { SecurityMonitorInterceptor } from './common/security/security-monitor';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  const config = app.get(ConfigService);
  const port = config.get<number>('PORT', 3000);
  const apiPrefix = config.get<string>('API_PREFIX', 'api/v1');
  const nodeEnv = config.get<string>('NODE_ENV', 'development');
  const trustProxy = config.get<string>('TRUST_PROXY', nodeEnv === 'production' ? '1' : 'false');
  app.set(
    'trust proxy',
    trustProxy === 'true' ? true : trustProxy === 'false' ? false : Number(trustProxy),
  );
  const swaggerEnabled =
    config.get<string>('SWAGGER_ENABLED') === 'true' || nodeEnv !== 'production';

  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: nodeEnv === 'production' ? undefined : false,
      crossOriginResourcePolicy: { policy: 'same-site' },
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'no-referrer' },
      hsts: nodeEnv === 'production' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );
  // Spec 041: headers explícitos em toda resposta da API (no-store etc.).
  const headers = securityHeaders(nodeEnv);
  app.use((_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    next();
  });
  app.useGlobalInterceptors(new SecurityMonitorInterceptor());

  app.useGlobalFilters(new HttpExceptionFilter());
  app.setGlobalPrefix(apiPrefix, {
    exclude: ['health', 'health/(.*)'],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const bodyLimit = config.get<string>('BODY_SIZE_LIMIT', '1mb');
  app.use(
    json({
      limit: bodyLimit,
      verify: (req, _res, buf) => {
        (req as { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: bodyLimit }));

  if (swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Inova CRM AI API')
      .setDescription('NestJS API — tenant-aware CRM (Phase 4–5)')
      .setVersion('0.1.0')
      .addBearerAuth()
      .addApiKey({ type: 'apiKey', name: 'x-tenant-id', in: 'header' }, 'tenant')
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  // Spec 041: CORS fail-closed em produção (curinga/inválido derruba o boot).
  // Spec 045: CORS_ORIGINS_EXTRA soma origens (ex.: slatec) sem reescrever a base.
  const corsOrigins = parseCorsOrigins(
    config.get<string>('CORS_ORIGINS', 'http://127.0.0.1:9400,http://localhost:9400'),
    nodeEnv,
    config.get<string>('CORS_ORIGINS_EXTRA', ''),
  );
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
  });

  await app.listen(port);
  console.log(`API listening on http://localhost:${port}/${apiPrefix}`);
  if (swaggerEnabled) {
    console.log(`Swagger docs at http://localhost:${port}/docs`);
  }
}

void bootstrap();
