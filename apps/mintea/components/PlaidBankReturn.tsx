import { Redirect } from 'expo-router';
import { bankConnectionsHref } from '../lib/bankConnectionNavigation';

// Native bank callbacks belong to the native SDK. A web return opened in
// the app cannot resume the browser's session or start a second connection.
export function PlaidBankReturn() {
  return <Redirect href={bankConnectionsHref} />;
}
