import * as http from 'http';
import { AddressInfo } from 'net';
import { Logger } from '@nestjs/common';
import {
  WebhookDispatcherService,
  WebhookPayload,
} from '../../src/service/modules/webhook-dispatcher.service';

type Handler = (
  req: http.IncomingMessage,
  body: string,
  res: http.ServerResponse,
) => void;

describe('WebhookDispatcherService', () => {
  let service: WebhookDispatcherService;
  let server: http.Server;
  let baseUrl: string;
  let handler: Handler;
  let lastRequest: { headers: http.IncomingHttpHeaders; body: string } | null;
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        lastRequest = { headers: req.headers, body };
        handler(req, body, res);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/webhook`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    service = new WebhookDispatcherService();
    lastRequest = null;
    logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const respondJson =
    (status: number, json: unknown): Handler =>
    (_req, _body, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(json));
    };

  describe('dispatchAndRead', () => {
    it('harus mengembalikan data dari body JSON respons 2xx', async () => {
      const data = {
        ownerSetupUrl: 'https://pos.example.com/auth/set-password?token=t',
        expiresAt: '2026-12-25T07:30:00.000Z',
      };
      handler = respondJson(200, { success: true, message: 'ok', data });

      const result = await service.dispatchAndRead(
        { url: baseUrl, apiKey: 'test-key' },
        'tenant.created',
        { tenantId: 't-1' },
      );

      expect(result).toEqual(data);
      expect(lastRequest?.headers['x-agilix-api-key']).toBe('test-key');
      expect(lastRequest?.headers['x-api-key']).toBe('test-key');
      expect(lastRequest?.headers['x-source']).toBe('agilix-console');
      const payload = JSON.parse(lastRequest?.body ?? '{}') as WebhookPayload;
      expect(payload.event).toBe('tenant.created');
      expect(payload.eventId).toEqual(expect.any(String));
      expect(payload.timestamp).toEqual(expect.any(String));
      expect(payload.data).toEqual({ tenantId: 't-1' });
    });

    it('harus mengembalikan null jika respons tidak memiliki data object', async () => {
      handler = respondJson(200, { success: true, message: 'ok' });

      await expect(
        service.dispatchAndRead(
          { url: baseUrl, apiKey: 'k' },
          'tenant.created',
          {},
        ),
      ).resolves.toBeNull();
    });

    it('harus mengembalikan null pada respons non-2xx', async () => {
      handler = respondJson(500, { success: false, data: { a: 1 } });

      await expect(
        service.dispatchAndRead(
          { url: baseUrl, apiKey: 'k' },
          'tenant.created',
          {},
        ),
      ).resolves.toBeNull();
      expect(warnSpy).toHaveBeenCalled();
    });

    it('harus mengembalikan null pada body JSON tidak valid', async () => {
      handler = (_req, _body, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('not-json');
      };

      await expect(
        service.dispatchAndRead(
          { url: baseUrl, apiKey: 'k' },
          'tenant.created',
          {},
        ),
      ).resolves.toBeNull();
    });

    it('harus mengembalikan null saat timeout', async () => {
      (service as unknown as { defaultTimeout: number }).defaultTimeout = 100;
      handler = () => {
        // sengaja tidak merespons
      };

      await expect(
        service.dispatchAndRead(
          { url: baseUrl, apiKey: 'k' },
          'tenant.created',
          {},
        ),
      ).resolves.toBeNull();
    });

    it('harus mengembalikan null pada network error', async () => {
      await expect(
        service.dispatchAndRead(
          { url: 'http://127.0.0.1:1/webhook', apiKey: 'k' },
          'tenant.created',
          {},
        ),
      ).resolves.toBeNull();
    });

    it('harus mengembalikan null tanpa request jika URL atau API key kosong', async () => {
      handler = respondJson(200, { data: { a: 1 } });

      await expect(
        service.dispatchAndRead({ url: '', apiKey: 'k' }, 'tenant.created', {}),
      ).resolves.toBeNull();
      await expect(
        service.dispatchAndRead(
          { url: baseUrl, apiKey: '' },
          'tenant.created',
          {},
        ),
      ).resolves.toBeNull();
      expect(lastRequest).toBeNull();
    });
  });

  describe('dispatchWithResult', () => {
    it('harus mengembalikan ok + data pada respons 2xx', async () => {
      handler = respondJson(200, { success: true, data: { a: 1 } });

      await expect(
        service.dispatchWithResult(
          { url: baseUrl, apiKey: 'k' },
          'tenant.owner_setup.resend',
          { tenantId: 't-1' },
        ),
      ).resolves.toEqual({ ok: true, statusCode: 200, data: { a: 1 } });
      const payload = JSON.parse(lastRequest?.body ?? '{}') as WebhookPayload;
      expect(payload.event).toBe('tenant.owner_setup.resend');
    });

    it('harus mengembalikan status dan code error dari body non-2xx', async () => {
      handler = respondJson(409, {
        success: false,
        message: 'Owner already set password',
        code: 'OWNER_PASSWORD_ALREADY_SET',
      });

      await expect(
        service.dispatchWithResult(
          { url: baseUrl, apiKey: 'k' },
          'tenant.owner_setup.resend',
          {},
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'HTTP_ERROR',
        statusCode: 409,
        errorCode: 'OWNER_PASSWORD_ALREADY_SET',
      });
      expect(warnSpy).toHaveBeenCalled();
    });

    it('harus membedakan NOT_CONFIGURED, NETWORK_ERROR, dan INVALID_RESPONSE', async () => {
      await expect(
        service.dispatchWithResult(
          { url: '', apiKey: 'k' },
          'tenant.owner_setup.resend',
          {},
        ),
      ).resolves.toEqual({ ok: false, reason: 'NOT_CONFIGURED' });

      await expect(
        service.dispatchWithResult(
          { url: 'http://127.0.0.1:1/webhook', apiKey: 'k' },
          'tenant.owner_setup.resend',
          {},
        ),
      ).resolves.toEqual({ ok: false, reason: 'NETWORK_ERROR' });

      handler = (_req, _body, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('not-json');
      };
      await expect(
        service.dispatchWithResult(
          { url: baseUrl, apiKey: 'k' },
          'tenant.owner_setup.resend',
          {},
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'INVALID_RESPONSE',
        statusCode: 200,
      });
    });
  });

  describe('dispatch', () => {
    it('harus mengirim webhook dan resolve undefined pada respons 2xx', async () => {
      handler = respondJson(200, { success: true });

      await expect(
        service.dispatch({ url: baseUrl, apiKey: 'k' }, 'tenant.updated', {
          tenantId: 't-1',
        }),
      ).resolves.toBeUndefined();
      const payload = JSON.parse(lastRequest?.body ?? '{}') as WebhookPayload;
      expect(payload.event).toBe('tenant.updated');
      expect(logSpy).toHaveBeenCalled();
    });

    it('tidak boleh throw pada respons non-2xx', async () => {
      handler = respondJson(503, { success: false });

      await expect(
        service.dispatch({ url: baseUrl, apiKey: 'k' }, 'tenant.locked', {}),
      ).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalled();
    });
  });
});
