import type { ComponentProps } from 'react';
import { Link, type Href } from 'expo-router';

type AnchorProps = ComponentProps<'a'>;

function Anchor({ onPress: _onPress, ...props }: AnchorProps & { onPress?: unknown }) {
  // Expo supplies onClick for web. Its React Native onPress has no DOM counterpart.
  return <a {...props} />;
}

export function LandingLink({ href, ...props }: Omit<AnchorProps, 'href'> & { href: Href }) {
  const path = typeof href === 'string' ? href.split('?')[0] : href.pathname;
  return <Link href={href} push asChild><Anchor {...props}
    data-landing-preview={path === '/preview' ? '' : undefined}
    data-landing-resource={path === '/help' || path === '/privacy' || path === '/terms' || path === '/delete-account' ? '' : undefined}
    data-landing-auth={path === '/sign-in' || path === '/forgot-password' || path === '/reset-password' ? '' : undefined} /></Link>;
}
