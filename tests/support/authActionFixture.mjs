import { authActionHtml } from '../../scripts/auth-email-action.mjs';
import { optionalEmailWithdrawalHtml } from '../../scripts/optional-email-withdrawal-page.mjs';
import project from '../../scripts/production-supabase.json' with { type: 'json' };

export const actionHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

export const actionResponse = () => new Response(authActionHtml(), { headers: actionHeaders });
export const withdrawalDocument = (supportEmail = 'support@mintea-ai.app') =>
  optionalEmailWithdrawalHtml({ projectUrl: `https://${project.projectRef}.supabase.co`, supportEmail });
export const withdrawalResponse = (supportEmail) => new Response(withdrawalDocument(supportEmail), { headers: actionHeaders });
