import { Clipboard } from 'react-native';

export async function copyBillRequest(value: string) {
  Clipboard.setString(value);
}
