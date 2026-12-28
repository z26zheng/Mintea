// Mintea's account-linked collection. Review dependency API reasons and SDK
// manifests separately as described in docs/store/apple.en-US.md.
const accountDataTypes = [
  'Name',
  'EmailAddress',
  'PhoneNumber', // Existing connection owners can save a label even when new bank linking is paused.
  'UserID',
  'OtherFinancialInfo',
  'PurchaseHistory',
  'CreditInfo',
  'PhysicalAddress',
  'PhotosorVideos',
  'OtherUserContent',
  'SearchHistory',
  'ProductInteraction', // Read, snooze and dismiss choices sync even when push is off.
];

module.exports = function iosStorePrivacy(env) {
  const types = [...accountDataTypes];
  if (env.EXPO_PUBLIC_MINTEA_NATIVE_PUSH === 'true') types.push('DeviceID');

  return {
    NSPrivacyTracking: false,
    NSPrivacyCollectedDataTypes: types.map((type) => ({
      NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${type}`,
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    })),
  };
};
