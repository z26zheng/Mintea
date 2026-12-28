import { authActionHtml } from '../../scripts/auth-email-action.mjs';

export const actionHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

export const actionResponse = () => new Response(authActionHtml(), { headers: actionHeaders });
