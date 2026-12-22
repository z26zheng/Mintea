import type Svg from 'react-native-svg';

import { reportImageFilename, reportImageHeight, reportImageWidth } from '../components/reports/reportImage';
import { sharePrivateFile } from './nativeFiles';

export async function saveReportImage(_xml: string, preview: Svg, isCurrent: () => boolean) {
  if (!isCurrent()) return;
  const png = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Could not render report image.')), 5000);
    try {
      preview.toDataURL((data) => {
        clearTimeout(timeout);
        if (!data?.startsWith('iVBORw0KGgo')) reject(new Error('Could not create a PNG.'));
        else resolve(data);
      }, { width: reportImageWidth, height: reportImageHeight });
    } catch (error) {
      clearTimeout(timeout);
      reject(error);
    }
  });
  if (!isCurrent()) return;
  await sharePrivateFile(reportImageFilename, png, 'image/png', { encoding: 'base64', isCurrent });
}
