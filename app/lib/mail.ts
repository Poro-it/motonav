// Mail from the app to the person who runs it: a notice when something
// happens that they want to hear about. It goes out through the same mail
// server Keycloak uses (SMTP_* settings) to the address in NOTIFY_TO. With
// either one missing nothing is sent.
import nodemailer, { type Transporter } from 'nodemailer';

let transport: Transporter | null = null;
const sender = () =>
  (transport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? '' } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  }));

export const noticesOn = () => !!process.env.SMTP_HOST && !!process.env.NOTIFY_TO;

// A short mail to a rider at the address their account is under. One a day per address at most,
// so nobody can use our server to fill someone's inbox. Never throws.
const told = new Map<string, number>();
export async function tellRider(to: string, subject: string, lines: string[]): Promise<boolean> {
  if (!process.env.SMTP_HOST) return false;
  const now = Date.now();
  if (now - (told.get(to) ?? 0) < 86400_000) return false;
  if (told.size > 5000) told.clear();
  told.set(to, now);
  try {
    await sender().sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject: subject.slice(0, 150), text: lines.join('\n') });
    return true;
  } catch (e) {
    console.error('rider mail failed:', e instanceof Error ? e.message : e);
    return false;
  }
}

// A crash alert to a rider's emergency contact. No once-a-day rule here: the caller caps how many go out.
export async function tellContact(to: string, subject: string, lines: string[]): Promise<boolean> {
  if (!process.env.SMTP_HOST) return false;
  try {
    await sender().sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 150), text: lines.join('\n') });
    return true;
  } catch (e) {
    console.error('contact mail failed:', e instanceof Error ? e.message : e);
    return false;
  }
}

// Never throws: a notice that cannot be sent must not break what it is about.
export async function tellOwner(subject: string, lines: string[]): Promise<boolean> {
  if (!noticesOn()) return false;
  try {
    await sender().sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: process.env.NOTIFY_TO,
      subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 150),
      text: lines.join('\n'),
    });
    return true;
  } catch (e) {
    console.error('notice mail failed:', e instanceof Error ? e.message : e);
    return false;
  }
}
