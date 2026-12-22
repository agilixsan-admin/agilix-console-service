export const EMAIL_NOTIFICATION_JOB = 'email.notification.send';

export const EMAIL_NOTIFICATION_QUEUE = 'email-notification';

export interface EmailAttachment {
  filename: string;
  content: string;
  encoding: string;
  contentType: string;
}

export interface EmailNotificationJobPayload {
  /**
   * Opsional: email non-tenant (mis. undangan user Console) tidak dicatat
   * di tabel notifications karena tidak punya tenant dan kontennya memuat
   * token rahasia. Tanpa notificationId, processor tidak update status.
   */
  notificationId?: string;
  tenantId?: string;
  recipient: string;
  subject: string;
  content: string;
  attachments?: EmailAttachment[];
}
