import type Svg from 'react-native-svg';
import { reportImageFilename, reportImageHeight, reportImageWidth } from '../components/reports/reportImage';

export async function saveReportImage(xml: string, _preview: Svg, isCurrent: () => boolean) {
  if (!isCurrent()) return;
  const source = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
  let blob: Blob | null;
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    if (!isCurrent()) return;
    const canvas = document.createElement('canvas');
    canvas.width = reportImageWidth * 2;
    canvas.height = reportImageHeight * 2;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not render report image.');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  } finally {
    URL.revokeObjectURL(source);
  }
  if (!isCurrent()) return;
  if (!blob) throw new Error('Could not create a PNG.');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = reportImageFilename;
  link.href = url;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
