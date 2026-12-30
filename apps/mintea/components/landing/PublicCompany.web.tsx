import { publicContactSafety, publicProviderNotice, type getPublicSupportContact } from '../../lib/publicResources';
import { LandingLink } from './LandingLink.web';
import { Arrow } from './MoneyStories.web';

export function PublicCompany({ contact }: { contact: NonNullable<ReturnType<typeof getPublicSupportContact>> }) {
  return (
    <section className="mt-shell mt-company" id="about" tabIndex={-1} aria-labelledby="about-title">
      <div className="mt-company-intro">
        <h2 id="about-title">About Mintea</h2>
        <p>Mintea is operated by <strong>{contact.publisher}</strong>.</p>
        <p>Mintea is a free personal finance app for tracking balances and spending, creating budgets, and planning for bills and savings. You can enter balances and transactions yourself. New accounts and new bank connections are paused.</p>
      </div>
      <div className="mt-company-contact">
        <h3>Support and account information</h3>
        <p>{publicProviderNotice}</p>
        <a className="mt-company-email" href={contact.href}>{contact.email}</a>
        <p>{publicContactSafety}</p>
        <nav aria-label="Mintea support and account information" className="mt-company-links">
          <LandingLink href="/help">Help center<Arrow /></LandingLink>
          <LandingLink href="/privacy">Privacy policy<Arrow /></LandingLink>
          <LandingLink href="/delete-account">Delete your Mintea account<Arrow /></LandingLink>
        </nav>
      </div>
    </section>
  );
}
