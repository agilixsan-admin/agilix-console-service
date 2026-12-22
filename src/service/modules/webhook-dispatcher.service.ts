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
    const body = await this.send(target, event, data);
    if (body === null) return null;

    const safeEvent = this.sanitizeEvent(event);
    try {
      const parsed: unknown = JSON.parse(body);
      if (!this.isPlainObject(parsed)) return null;
      const responseData = parsed.data;
      return this.isPlainObject(responseData) ? responseData : null;
    } catch {
      this.logger.warn(
        `[Webhook] Invalid JSON response for event "${safeEvent}"`,
      );
      return null;
    }
  }

  /**
   * Kirim webhook. Mengembalikan body respons (string) jika sukses 2xx,
   * atau `null` jika di-skip / gagal. Tidak pernah throw.
   */
  private async send(
    target: WebhookTarget,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ): Promise<string | null> {
    const safeEvent = this.sanitizeEvent(event);
    const safeUrl = (target.url ?? '')
      .replace(/[\r\n\t]/g, ' ')
      .substring(0, 500);

    if (!target.url) {
      this.logger.debug(
        `[Webhook] erpWebhookUrl not set for this tenant, skipping event "${safeEvent}"`,
      );
      return null;
    }

    if (!target.apiKey) {
      this.logger.warn(
        `[Webhook] erpWebhookKey not set for this tenant, skipping event "${safeEvent}"`,
      );
      return null;
    }

    const payload: WebhookPayload = {
      event,
      eventId: randomUUID(),
      timestamp: new Date().toISOString(),
      data,
    };

    try {
      const body = await this.sendRequest(target, payload);
      this.logger.log(
        `[Webhook] Event "${safeEvent}" dispatched to ${safeUrl}`,
      );
      return body;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[Webhook] Failed to dispatch event "${safeEvent}" to ${safeUrl}: ${msg}`,
      );
      return null;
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
  ): Promise<string> {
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
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(resData);
          } else {
            const detail = resData ? ` - Details: ${resData}` : '';
            reject(
              new Error(
                `ERP returned HTTP ${res.statusCode ?? 'unknown'}${detail}`,
              ),
            );
          }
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
