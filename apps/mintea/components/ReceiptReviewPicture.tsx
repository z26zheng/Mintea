import { useState } from 'react';
import { Image, ScrollView, View, useWindowDimensions } from 'react-native';

import type { ReceiptScanPicture } from '../lib/receiptScanData';
import { ReceiptEntryControl } from './ReceiptDialogContent';
import { Button, ErrorNotice } from './ui';

function PictureViewport({ picture }: { picture: ReceiptScanPicture }) {
  const { height: windowHeight } = useWindowDimensions();
  const [paneWidth, setPaneWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  const width = paneWidth * zoom;
  const height = width * picture.height / picture.width;

  if (failed) return <ErrorNotice message="Could not display the source picture." />;

  return (
    <View className="gap-2" onLayout={({ nativeEvent }) => setPaneWidth(nativeEvent.layout.width)}>
      <View className="flex-row flex-wrap gap-2">
        <Button label="Zoom in" accessibilityLabel="Zoom in on receipt picture" variant="secondary" disabled={zoom === 4}
          onPress={() => setZoom((prior) => Math.min(4, prior * 2))} />
        <Button label="Zoom out" accessibilityLabel="Zoom out on receipt picture" variant="secondary" disabled={zoom === 1}
          onPress={() => setZoom((prior) => Math.max(1, prior / 2))} />
        <Button label="Fit width" accessibilityLabel="Fit receipt picture to width" variant="ghost" disabled={zoom === 1}
          onPress={() => setZoom(1)} />
      </View>
      {paneWidth > 0 ? (
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" className="rounded-lg bg-ink-50 dark:bg-ink-800"
          style={{ height: Math.min(340, windowHeight * 0.38, height) }}>
          <ScrollView horizontal nestedScrollEnabled keyboardShouldPersistTaps="handled" scrollEnabled={zoom > 1}>
            <Image accessible accessibilityRole="image" accessibilityLabel="Source receipt picture" source={{ uri: picture.uri, cache: 'reload' }}
              resizeMode="contain" resizeMethod="scale" fadeDuration={0} style={{ width, height }} onError={() => setFailed(true)} />
          </ScrollView>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function ReceiptReviewPicture({ picture }: { picture: ReceiptScanPicture }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <View className="gap-2">
      <ReceiptEntryControl>
        <Button label={expanded ? 'Hide source picture' : 'Show source picture'} variant="secondary" expanded={expanded}
          className="self-start" onPress={() => setExpanded((prior) => !prior)} />
      </ReceiptEntryControl>
      {expanded ? <PictureViewport picture={picture} /> : null}
    </View>
  );
}
