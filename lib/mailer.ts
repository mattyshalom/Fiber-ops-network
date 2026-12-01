import nodemailer, { type Transporter } from "nodemailer";

/**
 * Outgoing e-mail over SMTP (any provider: Google Workspace, Microsoft 365,
 * Zoho, your own mail server). Configured with SMTP_HOST, SMTP_PORT,
 * SMTP_SECURE (true for port 465), SMTP_USER, SMTP_PASSWORD and SMTP_FROM.
 */
export type SmtpConfig = { host: string; port: number; secure: boolean; user: string | null; password: string | null; from: string };

export function smtpConfig(env: Record<string, string | undefined> = process.env): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  const from = env.SMTP_FROM?.trim();
  if (!host || !from) return null;
  const port = Number(env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {
    host, port, from,
    secure: (env.SMTP_SECURE ?? (port === 465 ? "true" : "false")).trim().toLowerCase() === "true",
    user: env.SMTP_USER?.trim() || null,
    password: env.SMTP_PASSWORD ?? null,
  };
}

let cached: { key: string; transport: Transporter } | null = null;

export function mailTransport(config: SmtpConfig): Transporter {
  const key = `${config.host}:${config.port}:${config.secure}:${config.user}`;
  if (cached?.key === key) return cached.transport;
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // Port 587: require STARTTLS rather than silently sending in plain text.
    requireTLS: !config.secure,
    auth: config.user ? { user: config.user, pass: config.password ?? "" } : undefined,
    // Message content is ours; never let it read local files or fetch URLs.
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  cached = { key, transport };
  return transport;
}

export type MailMessage = {
  to: string; subject: string; text: string; html?: string;
  /** Where the customer's reply goes (the organization's own address; the From stays the server's). */
  replyTo?: string;
  /** Files made in memory (e.g. an invoice PDF); never paths or URLs. */
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
};

export async function sendMail(config: SmtpConfig, message: MailMessage, transport: Transporter = mailTransport(config)) {
  await transport.sendMail({ from: config.from, to: message.to, subject: message.subject, text: message.text, html: message.html,
    ...(message.replyTo ? { replyTo: message.replyTo } : {}), ...(message.attachments?.length ? { attachments: message.attachments } : {}) });
}
