import { PlaidBankReturn } from '../../components/PlaidBankReturn';
import { RequireAuth } from '../../components/RequireAuth';

export default function BankReturnRoute() {
  return <RequireAuth><PlaidBankReturn /></RequireAuth>;
}
