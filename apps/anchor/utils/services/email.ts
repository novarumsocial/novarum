import nodemailer from 'nodemailer';
import { getConfig } from '../config';
import { emails, timed } from '../metrics';

const { email } = getConfig();
const transporter = nodemailer.createTransport({
  host: email.smtp_host,
  port: email.smtp_port,
  secure: email.smtp_secure,
  auth: {
    user: email.smtp_user,
    pass: email.smtp_pass,
  },
});

export const sendMail = (mail: { to: string; subject: string; html: string }) =>
  timed(emails, {}, () => transporter.sendMail({ from: email.from_email, ...mail }));
