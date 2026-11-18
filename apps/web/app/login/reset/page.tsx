// COM-02 Password reset (/login/reset), also the landing page of an invitation link (decision 16).
import { signInSettings } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AuthFrame } from '@/components/auth-frame';
import { ResetFlow } from './reset-flow';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: `${t('reset-password')} · ELISAPART` };
}

export default async function ResetPage() {
  return (
    <AuthFrame>
      <ResetFlow settings={await signInSettings()} />
    </AuthFrame>
  );
}
