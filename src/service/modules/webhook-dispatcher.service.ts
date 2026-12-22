import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as https from 'https';
import * as http from 'http';

export type WebhookEvent =
  | 'tenant.created'
  | 'tenant.updated'
  | 'tenant.locked'
  | 'tenant.unlocked'
  | 'tenant.deleted'
  | 'tenant.owner_setup.resend'
  | 'device.locked'
  | 'device.unlocked';

export interface WebhookPayload {
  event: WebhookEvent;
  eventId: string;
  timestamp: string;
  data: Record<string, unknown>;
}

export interface WebhookTarget {
  url: string;
  apiKey: string;
}

/**
 * Hasil lengkap pemanggilan webhook (lihat dispatchWithResult).
 *  - NOT_CONFIGURED: URL / API key tenant kosong, request tidak dikirim.
 *  - HTTP_ERROR: POS merespons non-2xx (`errorCode` dari body jika ada).
 *  - NETWORK_ERROR: timeout / koneksi gagal.
 *  - INVALID_RESPONSE: respons 2xx tapi body bukan JSON object.
 */
export type WebhookDispatchResult =
  | { ok: true; statusCode: number; data: Record<string, unknown> | null }
  | {
      ok: false;
      reason:
        'NOT_CONFIGURED' | 'HTTP_ERROR' | 'NETWORK_ERROR' | 'INVALID_RESPONSE';
      statusCode?: number;
      errorCode?: string;
    };

interface RawWebhookResponse {
  statusCode: number;
  body: string;
}

@Injectable()
export class WebhookDispatcherService {
  private readonly logger = new Logger(WebhookDispatcherService.name);
  private readonly defaultTimeout = 5000;

  /**
   * Dispatch event ke ERP tenant via HTTP POST.
   * Fire-and-forget — tidak throw error supaya tidak ganggu flow utama.
   *
   * @param target  - URL dan API key milik tenant (dari DB)
   * @param event   - Nama event
   * @param data    - Payload data
   */
  async dispatch(
    target: WebhookTarget,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ): Promise<void> {
    await this.send(target, event, data);
  }

  /**
   * Sama seperti dispatch(), tapi menunggu respons ERP dan mengembalikan
   * object `data` dari body JSON respons 2xx.
   * Tidak pernah throw — semua kegagalan (URL/key kosong, non-2xx, timeout,
   * network error, JSON invalid) di-log dan menghasilkan `null`.
   */
  async dispatchAndRead(
    target: WebhookTarget,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const result = await this.dispatchWithResult(target, event, data);
    return result.ok ? result.data : null;
  }

  /**
   * Seperti dispatchAndRead(), tapi mengembalikan detail kegagalan
   * (alasan, status HTTP, `code` dari body error POS) supaya pemanggil bisa
   * memetakan error ke pesan yang jelas. Tidak pernah throw.
   */
  async dispatchWithResult(
    target: WebhookTarget,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ): Promise<WebhookDispatchResult> {
    const response = await this.send(target, event, data);
    if (response === 'NOT_CONFIGURED' || response === 'NETWORK_ERROR') {
      return { ok: false, reason: response };
    }

    const parsed = this.parseJsonObject(response.body);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      const code = parsed?.code;
      return {
        ok: false,
        reason: 'HTTP_ERROR',
        statusCode: response.statusCode,
        errorCode:
          typeof code === 'string' ? code.substring(0, 100) : undefined,
      };
    }

    if (!parsed) {
      this.logger.warn(
        `[Webhook] Invalid JSON response for event "${this.sanitizeEvent(event)}"`,
      );
      return {
        ok: false,
        reason: 'INVALID_RESPONSE',
        statusCode: response.statusCode,
      };
    }

    const responseData = parsed.data;
    return {
      ok: true,
      statusCode: response.statusCode,
      data: this.isPlainObject(responseData) ? responseData : null,
    };
  }

  private parseJsonObject(body: string): Record<string, unknown> | null {
    try {
      const parsed: unknown = JSON.parse(body);
      return this.isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * Kirim webhook. Mengembalikan status + body respons (2xx maupun non-2xx),
   * atau alasan kegagalan jika di-skip / gagal terkirim. Tidak pernah throw.
   */
  private async send(
    target: WebhookTarget,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ): Promise<RawWebhookResponse | 'NOT_CONFIGURED' | 'NETWORK_ERROR'> {
    const safeEvent = this.sanitizeEvent(event);
    const safeUrl = (target.url ?? '')
      .replace(/[\r\n\t]/g, ' ')
      .substring(0, 500);

    if (!target.url) {
      this.logger.debug(
        `[Webhook] erpWebhookUrl not set for this tenant, skipping event "${safeEvent}"`,
      );
      return 'NOT_CONFIGURED';
    }

    if (!target.apiKey) {
      this.logger.warn(
        `[Webhook] erpWebhookKey not set for this tenant, skipping event "${safeEvent}"`,
      );
      return 'NOT_CONFIGURED';
    }

    const payload: WebhookPayload = {
      event,
      eventId: randomUUID(),
      timestamp: new Date().toISOString(),
      data,
    };

    try {
      const response = await this.sendRequest(target, payload);
      if (response.statusCode >= 200 && response.statusCode < 300) {
        this.logger.log(
          `[Webhook] Event "${safeEvent}" dispatched to ${safeUrl}`,
        );
      } else {
        const detail = response.body
          ? ` - Details: ${response.body.substring(0, 1000)}`
          : '';
        this.logger.warn(
          `[Webhook] Failed to dispatch event "${safeEvent}" to ${safeUrl}: ERP returned HTTP ${response.statusCode}${detail}`,
        );
      }
      return response;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[Webhook] Failed to dispatch event "${safeEvent}" to ${safeUrl}: ${msg}`,
      );
      return 'NETWORK_ERROR';
    }
  }

  private sanitizeEvent(event: string): string {
    return event.replace(/[\r\n\t]/g, ' ').substring(0, 100);
  }

  private isPlainObject(value: unknown): value is Record<string, unknown> {
    return (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype
    );
  }

  private sendRequest(
    target: WebhookTarget,
    payload: WebhookPayload,
  ): Promise<RawWebhookResponse> {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify(payload);
      const url = new URL(target.url);
      const isHttps = url.protocol === 'https:';
      const transport = isHttps ? https : http;

      const options = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'x-agilix-api-key': target.apiKey,
          'X-Api-Key': target.apiKey,
          'X-Source': 'agilix-console',
        },
        timeout: this.defaultTimeout,
      };

      const req = transport.request(options, (res) => {
        let resData = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          resData += chunk;
        });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode ?? 0, body: resData });
        });
      });

      req.on('timeout', () => {
        req.destroy();
        reject(new Error(`Request timed out after ${this.defaultTimeout}ms`));
      });

      req.on('error', (err) => reject(err));

      req.write(body);
      req.end();
    });
  }
}
