import { McpUserConfig, MCP_USER_METADATA_PATH, MCP_USER_PATH } from '../mcp/user-operations/config';
import { mcpResourceHttpMiddleware } from '../mcp/shared/oauth-resource';
import { Logger, RequestMethod, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AUTH_SESSION_COOKIE_NAME } from '../auth/auth.constants';
import { createDocsAuthGate } from '../auth/docs-auth.middleware';
import { KeycloakAuthService } from '../auth/keycloak-auth.service';
import { AppModule } from '../app.module';
import { requestContextMiddleware } from './request-context';
import { RequestContextLogger } from './request-context-logger';
import { McpAdminConfig, MCP_ADMIN_METADATA_PATH } from '../mcp/mcp-admin.config';
import { mcpAdminHttpMiddleware } from '../mcp/mcp-admin-http.middleware';

const globalPrefix = 'api';

export async function createBackendHttpApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
    bodyParser: false,
    logger: new RequestContextLogger(),
  });
  try {
    configureBackendHttpApp(app);
    return app;
  } catch (error: unknown) {
    try {
      await app.close();
    } catch (cleanupError: unknown) {
      Logger.error(
        'Backend configuration rollback failed.',
        cleanupError instanceof Error ? cleanupError.stack : String(cleanupError),
      );
    }
    throw error;
  }
}

export function configureBackendHttpApp(app: INestApplication): void {
  const production = process.env.NODE_ENV === 'production';

  const trustedProxyIps = (process.env.TRUSTED_PROXY_IPS ?? 'loopback,linklocal,uniquelocal')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  app.getHttpAdapter().getInstance().set('trust proxy', trustedProxyIps);
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use((_request: ExpressRequest, response: ExpressResponse, next: NextFunction) => {
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });
  app.use(cookieParser());
  app.use(requestContextMiddleware);
  app.use(mcpAdminHttpMiddleware(app.get(McpAdminConfig)));
  app.use(
    mcpResourceHttpMiddleware(app.get(McpUserConfig), { resource: MCP_USER_PATH, metadata: MCP_USER_METADATA_PATH }),
  );
  // Allow bounded larger bodies only for imports and certificate ID selections.
  // Capture raw JSON bodies for signed integrations as Nest's default parser does.
  const captureRawBody = (request: IncomingMessage, _response: ServerResponse, buffer: Buffer) => {
    (request as IncomingMessage & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
  };
  const defaultJsonParser = express.json({ limit: '100kb', verify: captureRawBody });
  const transferJsonParser = express.json({ limit: '6mb', verify: captureRawBody });
  const certificateArchiveJsonParser = express.json({ limit: '2mb', verify: captureRawBody });
  const urlencodedParser = express.urlencoded({ extended: true, limit: '100kb', verify: captureRawBody });
  app.use((request: ExpressRequest, response: ExpressResponse, next: NextFunction) => {
    const path = request.path;
    // This upload has its own admission and body parser, including a ban on HTTP compression.
    if (request.method === 'POST' && /^\/api\/certificates\/validate\/pdf\/?$/i.test(path)) {
      next();
      return;
    }
    const parser =
      path === '/api/admin/data-transfer' || path.startsWith('/api/admin/data-transfer/')
        ? transferJsonParser
        : path === '/api/current-user/certificates/archive.zip' && request.method === 'POST'
          ? certificateArchiveJsonParser
          : defaultJsonParser;
    parser(request, response, (error?: unknown) => {
      if (error) {
        next(error);
      } else {
        urlencodedParser(request, response, next);
      }
    });
  });
  app.use(
    '/api/a/glitchtip',
    express.raw({
      type: ['application/x-sentry-envelope', 'text/plain'],
      limit: '1mb',
      verify: (request, _response, buffer) => {
        (request as typeof request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
      },
    }),
  );
  app.use((_request: unknown, response: { setHeader: (name: string, value: string) => void }, next: () => void) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=()');
    if (production) {
      response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  app.setGlobalPrefix(globalPrefix, {
    exclude: [
      { path: MCP_ADMIN_METADATA_PATH, method: RequestMethod.GET },
      { path: MCP_USER_METADATA_PATH, method: RequestMethod.GET },
    ],
  });
  app.use(
    createDocsAuthGate({
      keycloakAuthService: app.get(KeycloakAuthService),
      production,
    }),
  );
  app.enableCors({
    origin: ['https://eventos.cacic.com.br', 'https://secompp.cacic.com.br'],
    credentials: true,
  });

  const config = new DocumentBuilder()
    .setTitle('CACiC Eventos')
    .setVersion('1.0')
    .addBearerAuth()
    .addCookieAuth(AUTH_SESSION_COOKIE_NAME, {
      type: 'apiKey',
      in: 'cookie',
      description: 'Sessao autenticada criada pelo login do backend.',
    })
    .build();
  const documentFactory = () => SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, documentFactory, {
    customSiteTitle: 'CACiC Eventos API',
    swaggerOptions: {
      persistAuthorization: true,
      requestInterceptor: (request: { credentials?: 'include' | 'omit' | 'same-origin' }) => {
        request.credentials = 'include';
        return request;
      },
    },
  });
}

export function getBackendGlobalPrefix(): string {
  return globalPrefix;
}
