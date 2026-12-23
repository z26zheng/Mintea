import { useEffect, useRef, useState } from 'react';
import { Image, Platform, ScrollView, Text, View } from 'react-native';
import { receiptPdfRenderer, type ReceiptPdfPage } from '../lib/receiptPdf';
import { Button, ErrorNotice, IconButton } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const unavailable = 'Can’t preview this PDF in Mintea. You can share the original file.';
const maxFittedHeight = 1800;
const previewAccessibility = Platform.OS === 'android'
  ? { accessible: false, accessibilityRole: 'image', importantForAccessibility: 'yes', screenReaderFocusable: true } as const
  : { accessible: true, accessibilityRole: 'image' } as const;

type Frame = { file: Blob; number: number; image: ReceiptPdfPage | null };

export function PdfReceiptPreview({ file, label, isCurrent }: { file: Blob; label: string; isCurrent?: (() => boolean) | undefined }) {
  const [number, setNumber] = useState(1);
  const selected = useRef(number);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [document, setDocument] = useState<{ file: Blob; pageCount: number } | null>(null);
  const [zoom, setZoom] = useState(false);
  const [width, setWidth] = useState(0);
  const displayed = frame?.file === file && frame.number === number ? frame : null;
  const pageCount = document?.file === file ? document.pageCount : undefined;

  useEffect(() => {
    let active = true;
    const canPublish = () => active && selected.current === number && (isCurrent?.() ?? true);
    setFrame(null);
    if (receiptPdfRenderer.available && canPublish()) {
      void receiptPdfRenderer.render(file, number, canPublish).then((image) => {
        if (!image || !canPublish()) return;
        setDocument({ file, pageCount: image.pageCount });
        setFrame({ file, number, image });
      }).catch(() => {
        if (canPublish()) setFrame({ file, number, image: null });
      });
    }
    return () => { active = false; };
  }, [file, number, isCurrent]);

  function move(delta: number) {
    const next = number + delta;
    if (!pageCount || next < 1 || next > pageCount || selected.current !== number || isCurrent?.() === false) return;
    selected.current = next;
    setFrame(null);
    setZoom(false);
    setNumber(next);
  }

  if (isCurrent?.() === false) return null;
  if (!receiptPdfRenderer.available) return <ErrorNotice message={unavailable} />;

  const image = displayed?.image;
  const displayWidth = image ? Math.min(width, maxFittedHeight * image.width / image.height) * (zoom ? 2 : 1) : 0;
  return (
    <View className="min-w-0 gap-2" onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
      {pageCount ? (
        <View className="flex-row items-center justify-between gap-2">
          {pageCount > 1 ? <IconButton name="chevron-back" label="Previous page" disabled={number <= 1} onPress={() => move(-1)} /> : null}
          <Text className={`${detail} min-w-0 flex-1 text-center`} accessibilityLiveRegion="polite">Page {number} of {pageCount}</Text>
          {pageCount > 1 ? <IconButton name="chevron-forward" label="Next page" disabled={number >= pageCount} onPress={() => move(1)} /> : null}
        </View>
      ) : null}
      {!displayed ? <Text accessibilityLiveRegion="polite" className={detail}>Preparing page {number}…</Text>
        : !image ? <ErrorNotice message={unavailable} />
        : width > 0 ? (
          <>
            <ScrollView key={number + (zoom ? ' zoomed' : ' fitted')} horizontal nestedScrollEnabled
              className="rounded-xl bg-white" scrollEnabled={zoom}>
              <Image {...previewAccessibility} accessibilityLabel={`Preview of ${label}, page ${number} of ${pageCount}`}
                source={{ uri: image.uri, cache: 'reload' }} resizeMode="contain" fadeDuration={0}
                style={{ width: displayWidth, height: displayWidth * image.height / image.width }}
                onError={() => {
                  if (isCurrent?.() !== false && selected.current === number) {
                    setFrame((current) => current === displayed ? { file, number, image: null } : current);
                  }
                }} />
            </ScrollView>
            <View className="self-start">
              <Button label={zoom ? 'Fit width' : 'Zoom in'} variant="secondary" onPress={() => setZoom(!zoom)} />
            </View>
          </>
        ) : null}
    </View>
  );
}
