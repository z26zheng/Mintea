import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Text, View } from 'react-native';
import { loadReceiptPdf, renderReceiptPage } from '../lib/receiptPdf.web';
import { Button, ErrorNotice, IconButton } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

function Unavailable() {
  return <ErrorNotice message="Can’t preview this PDF. Choose Download to save a copy." />;
}

function ReceiptPage({ pdf, number, label }: { pdf: PDFDocumentProxy; number: number; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [zoom, setZoom] = useState(false);
  const [text, setText] = useState('');
  const [reading, setReading] = useState(false);

  useLayoutEffect(() => {
    if (!canvas.current) return;
    setState('loading');
    setText('');
    setReading(false);
    return renderReceiptPage(pdf, number, canvas.current, () => setState('ready'), setText, () => setState('error'));
  }, [pdf, number]);

  return (
    <View className="gap-2">
      {state === 'error' ? <Unavailable /> : state === 'loading' ? (
        <Text className={detail} accessibilityLiveRegion="polite">Preparing page {number}…</Text>
      ) : null}
      <div role="region" aria-label={`${label}, page ${number} of ${pdf.numPages}`} tabIndex={0}
        style={{ display: state === 'ready' ? 'block' : 'none', maxHeight: 'min(46vh, 500px)', overflow: 'auto',
          backgroundColor: 'white', color: '#111916', borderRadius: 10 }}>
        <canvas ref={canvas} role="img" aria-label={`Preview of ${label}, page ${number}`}
          style={{ display: reading ? 'none' : 'block', width: zoom ? '200%' : '100%', height: 'auto' }} />
        {reading ? <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: '16px/1.5 system-ui', padding: 14 }}>{text}</div> : null}
      </div>
      {state === 'ready' ? (
        <View className="flex-row flex-wrap gap-2">
          {!reading ? <Button label={zoom ? 'Fit width' : 'Zoom in'} variant="secondary" onPress={() => setZoom(!zoom)} /> : null}
          {text ? <Button label={reading ? 'Show page' : 'Show text'} variant="secondary" onPress={() => setReading(!reading)} /> : null}
        </View>
      ) : null}
    </View>
  );
}

export function PdfReceiptPreview({ file, label }: { file: Blob; label: string }) {
  const [doc, setDoc] = useState<{ file: Blob; pdf: PDFDocumentProxy | null } | null>(null);
  const [page, setPage] = useState(1);
  const pagination = useRef<Text>(null);
  const previous = useRef(page);
  useEffect(() => {
    // At the first and last page, disabling the active arrow can drop
    // keyboard focus. Keep it at the counter unless the reader moved on.
    if (previous.current !== page && document.activeElement === document.body) pagination.current?.focus();
    previous.current = page;
  }, [page]);
  // Suspense disconnects layout effects when it hides the preview. Restart
  // the document and pagination before a revealed preview can paint.
  useLayoutEffect(() => {
    setDoc(null);
    setPage(1);
    return loadReceiptPdf(file, (pdf) => setDoc({ file, pdf }), () => setDoc({ file, pdf: null }));
  }, [file]);
  if (doc?.file !== file) return <Text className={detail} accessibilityLiveRegion="polite">Opening PDF…</Text>;
  if (!doc.pdf) return <Unavailable />;
  const { pdf } = doc;
  return (
    <View className="gap-2">
      {pdf.numPages > 1 ? (
        <View className="flex-row items-center justify-between gap-2">
          <IconButton name="chevron-back" label="Previous page" disabled={page <= 1} onPress={() => setPage(page - 1)} />
          <Text ref={pagination} tabIndex={-1} className={`${detail} min-w-0 shrink text-center`} accessibilityLiveRegion="polite">
            Page {page} of {pdf.numPages}
          </Text>
          <IconButton name="chevron-forward" label="Next page" disabled={page >= pdf.numPages} onPress={() => setPage(page + 1)} />
        </View>
      ) : null}
      <ReceiptPage key={page} pdf={pdf} number={page} label={label} />
    </View>
  );
}
