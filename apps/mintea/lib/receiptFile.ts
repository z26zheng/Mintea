import { Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat, type ImageRef } from 'expo-image-manipulator';
import { receiptFileSizeLimit, receiptFileTypes, type ReceiptContentType } from '@mintea/core';
import type { FileHandoff, FileVerification } from './fileHandoff';
import { checkFileSize, receiptFormat } from './filePolicy';
import { discardPickerCopy, readPickedDocument, sharePrivateFile } from './nativeFiles';
import { ReceiptCameraPermissionError } from './receiptCameraAccess';
import type { ReceiptScanImage } from './receiptScanData';

export type ReceiptSource = 'file' | 'camera' | 'photos';
export type CameraRequestState = 'ready' | 'waiting' | 'canceled';
export type PickedReceiptFile = {
  // Expo File is not a global Blob on Hermes. An ArrayBuffer avoids JSON
  // serialization by the Functions client and keeps the original bytes.
  file: Blob | ArrayBuffer;
  name: string;
  contentType: ReceiptContentType;
  thumbnail?: string;
};

export const canUseReceiptFiles = true;
// Earlier Android camera intents require broad storage access. File and
// system photo selection still work without this permission.
export const canCaptureReceipt = Platform.OS === 'ios' || (Platform.OS === 'android' && Number(Platform.Version) >= 29);
// The image manipulator decodes before resizing. Use the same source bounds
// as receipt recognition before asking it to load a selected photo.
const maxReceiptPhotoEdge = 12_000;
const maxReceiptPhotoPixels = 50_000_000;
const cameraReturnTimeoutMs = 3_000;

function waitForCameraScene(check: () => CameraRequestState): Promise<boolean> {
  const state = check();
  if (state !== 'waiting') return Promise.resolve(state === 'ready');
  const deadline = performance.now() + cameraReturnTimeoutMs;
  return new Promise((resolve) => {
    const interval = setInterval(() => {
      if (performance.now() >= deadline) { finish(false); return; }
      const state = check();
      if (state !== 'waiting') finish(state === 'ready');
    }, 50);
    const timeout = setTimeout(() => finish(false), cameraReturnTimeoutMs);
    function finish(ready: boolean) {
      clearInterval(interval);
      clearTimeout(timeout);
      resolve(ready);
    }
  });
}

async function readReceipt(copy: File, name: string, mime?: string): Promise<PickedReceiptFile> {
  checkFileSize(copy.size, receiptFileSizeLimit, 'receipt');
  const bytes = await copy.bytes().catch(() => { throw new Error('Could not read the selected receipt.'); });
  checkFileSize(bytes.byteLength, receiptFileSizeLimit, 'receipt');
  const contentType = receiptFormat(bytes, mime);
  return { file: bytes.buffer, name, contentType };
}

async function thumbnail(image: ImageRef) {
  const context = ImageManipulator.manipulate(image);
  let small: ImageRef | undefined;
  try {
    context.resize(image.width > image.height ? { width: 420 } : { height: 420 });
    small = await context.renderAsync();
    const result = await small.saveAsync({ format: SaveFormat.JPEG, compress: 0.8, base64: true });
    discardPickerCopy(result.uri);
    return result.base64 ? 'data:image/jpeg;base64,' + result.base64 : undefined;
  } finally {
    small?.release();
    context.release();
  }
}

async function preparePhoto(asset: ImagePicker.ImagePickerAsset) {
  // Encode the selected pixels as JPEG, without forwarding a source filename
  // or EXIF data. This also handles HEIC from iPhone cameras.
  const context = ImageManipulator.manipulate(asset.uri);
  let image: ImageRef | undefined;
  let rendered: string | undefined;
  try {
    if (Math.max(asset.width, asset.height) > 2400) {
      context.resize(asset.width > asset.height ? { width: 2400 } : { height: 2400 });
    }
    image = await context.renderAsync();
    const result = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
    rendered = result.uri;
    const picked = await readReceipt(new File(rendered), 'receipt.jpg', 'image/jpeg');
    return { ...picked, thumbnail: await thumbnail(image).catch(() => undefined) };
  } finally {
    if (rendered) discardPickerCopy(rendered);
    image?.release();
    context.release();
  }
}

export async function pickReceiptFile(source: ReceiptSource = 'file',
  cameraRequestState: () => CameraRequestState = () => 'ready'): Promise<PickedReceiptFile | null> {
  if (source === 'file') {
    return readPickedDocument({
      types: Object.keys(receiptFileTypes), limit: receiptFileSizeLimit, kind: 'receipt',
    }, (copy, asset) => readReceipt(copy, asset.name, asset.mimeType));
  }
  if (source === 'camera') {
    if (!canCaptureReceipt) throw new Error('The camera is unavailable on this device. Choose a photo or file.');
    if (cameraRequestState() !== 'ready') return null;
    let permission = await ImagePicker.getCameraPermissionsAsync().catch(() => {
      throw new Error('Could not check camera access. Try again, or choose a photo or file.');
    });
    if (!await waitForCameraScene(cameraRequestState) || cameraRequestState() !== 'ready') return null;
    if (!permission.granted && permission.canAskAgain) {
      permission = await ImagePicker.requestCameraPermissionsAsync().catch(() => {
        throw new Error('Could not request camera access. Try again, or choose a photo or file.');
      });
      // The system prompt may return before Mintea has reverified or shown
      // the transaction scene again. Launch only from the same visible scene.
      if (!await waitForCameraScene(cameraRequestState) || cameraRequestState() !== 'ready') return null;
    }
    if (!permission.granted) throw new ReceiptCameraPermissionError(permission.canAskAgain);
  }
  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'], allowsEditing: false, allowsMultipleSelection: false, quality: 1, exif: false, base64: false,
  };
  const result = await (source === 'camera'
    ? ImagePicker.launchCameraAsync(options)
    : ImagePicker.launchImageLibraryAsync(options)
  ).catch(() => { throw new Error(source === 'camera'
    ? 'Could not open the camera. Choose a photo or file instead.'
    : 'Could not open photos. Choose a receipt file instead.'); });
  if (result.canceled) return null;
  try {
    const [asset] = result.assets;
    if (!asset || result.assets.length !== 1 || (asset.type && asset.type !== 'image')) {
      throw new Error('Choose one receipt photo.');
    }
    const { width, height } = asset;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error('Could not check this photo’s size. Choose another photo or pick it as a file.');
    }
    if (width > maxReceiptPhotoEdge || height > maxReceiptPhotoEdge || width * height > maxReceiptPhotoPixels) {
      throw new Error('This photo is too large to prepare. Crop it or choose a smaller picture.');
    }
    try {
      return await preparePhoto(asset);
    } catch {
      throw new Error('Could not prepare that photo. Try a smaller image or choose a file up to 5 MB.');
    }
  } finally {
    for (const { uri } of result.assets) discardPickerCopy(uri);
  }
}

// React Native's built-in Blob can lack arrayBuffer(). FileReader is
// supported by both native platforms.
async function receiptBytes(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new Error('Could not read the receipt download.'));
    reader.onerror = fail;
    reader.onabort = fail;
    reader.onload = () => reader.result instanceof ArrayBuffer ? resolve(reader.result) : fail();
    reader.readAsArrayBuffer(file);
  });
}

async function checkedReceiptBytes(file: Blob, contentType: ReceiptContentType) {
  checkFileSize(file.size, receiptFileSizeLimit, 'receipt');
  const bytes = new Uint8Array(await receiptBytes(file));
  checkFileSize(bytes.length, receiptFileSizeLimit, 'receipt');
  if (receiptFormat(bytes) !== contentType) throw new Error('The receipt download does not match its saved format.');
  return bytes;
}

export async function saveReceiptFile(filename: string, file: Blob, contentType: ReceiptContentType,
  isCurrent?: () => boolean, verifyBeforeHandoff?: FileVerification, handoff?: FileHandoff) {
  if (handoff && (handoff.signal.aborted || isCurrent?.() === false)) return false;
  const bytes = await checkedReceiptBytes(file, contentType);
  return sharePrivateFile(filename, bytes, contentType, { isCurrent, verifyBeforeHandoff, handoff });
}

export async function prepareReceiptView(file: Blob, contentType: ReceiptContentType) {
  await checkedReceiptBytes(file, contentType);
  if (contentType === 'application/pdf') return { pdfFile: file };

  const imageUri = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new Error('Could not prepare a receipt preview.'));
    reader.onerror = fail;
    reader.onabort = fail;
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const separator = result.indexOf(';base64,');
      if (separator < 0) fail();
      else resolve(`data:${contentType}${result.slice(separator)}`);
    };
    reader.readAsDataURL(file);
  });
  return { imageUri, loadScanImage: async (): Promise<ReceiptScanImage> => {
    const bytes = await checkedReceiptBytes(file, contentType);
    return { file: bytes.buffer, contentType };
  } };
}
