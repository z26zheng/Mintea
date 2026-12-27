export class ReceiptCameraPermissionError extends Error {
  readonly canAskAgain: boolean;

  constructor(canAskAgain: boolean) {
    super(canAskAgain
      ? 'Camera access wasn’t granted. Try again, or choose a photo or file.'
      : 'Allow camera access in your device settings, then try again. You can also choose a photo or file.');
    this.canAskAgain = canAskAgain;
  }
}
