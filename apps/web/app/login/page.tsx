// COM-01 Sign in (/login).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AuthFrame } from '@/components/auth-frame';
import { SignInForm } from './sign-in-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: `${t('sign-in')} · ELISAPART` };
}

export default function SignInPage() {
  return (
    <AuthFrame>
      <SignInForm />
    </AuthFrame>
  );
}
