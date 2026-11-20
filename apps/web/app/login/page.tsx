// COM-01 Sign in (/login).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AuthFrame } from '@/components/auth-frame';
import { SignInForm } from './sign-in-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: `${t('sign-in')} · ELISAPART` };
}

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string; unsaved?: string }> }) {
  const { next, unsaved } = await searchParams;
  return (
    <AuthFrame>
      <SignInForm next={next} unsaved={unsaved === '1'} />
    </AuthFrame>
  );
}
