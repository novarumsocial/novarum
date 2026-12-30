import { render } from 'react-email';
import OTPEmail from './otp';
import { transporter } from '../../utils/services/email';
import { getConfig } from '../../utils/config';

const subjects = {
  login: '(novarum) sign-in verification code',
  'reset-password': '(novarum) password reset request',
  'verify-email': '(novarum) verify your email',
} as const;

// Kept apart and imported lazily so react-email (and react) only load when an email is actually
// sent, instead of adding ~50 MB to the server's memory at boot.
export async function sendOtpEmail(to: string, otp: number, intent: keyof typeof subjects) {
  const html = await render(<OTPEmail otp={otp} intent={intent} />);
  await transporter.sendMail({
    from: getConfig().email.from_email,
    to,
    subject: subjects[intent],
    html,
  });
}
