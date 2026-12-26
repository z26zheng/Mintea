// @ts-check

/**
 * Validates the same contact for a store build and the app’s public pages.
 * @param {{ publisherName?: string, email?: string }} contact
 * @returns {{ publisher: string, email: string, href: `mailto:${string}` } | null}
 */
function validatePublicSupportContact({ publisherName = '', email = '' }) {
  const publisher = publisherName.trim();
  if (publisher.length > 120 || !/[\p{L}\p{N}]/u.test(publisher)
      || /[<>@\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(publisherName)) return null;

  const address = email.trim();
  // Accept one conventional mailbox. URL delimiters, recipient lists and
  // encoded control characters are outside this format.
  if (address.length > 254 || /\p{Cc}/u.test(email)
      || !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(address)) return null;
  const [local, domain] = address.split('@');
  if (local.length > 64) return null;

  return { publisher, email: address, href: `mailto:${encodeURIComponent(local)}@${domain}` };
}

exports.validatePublicSupportContact = validatePublicSupportContact;
