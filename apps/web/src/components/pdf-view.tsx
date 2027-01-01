'use client';

import { useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist';
import { useIsPhone, useIsTouch } from '@/lib/use-is-phone';
import { Spinner } from './ui';

const ZOOMS = [1, 1.5, 2, 3];
/** Screens have up to 3 dots per point; 2 is sharp enough and much lighter on memory. */
const MAX_DOTS = 2;

/** One page, drawn when it comes near the screen and let go again when it is far. */
function Page({
  doc,
  no,
  width,
  ratio,
}: {
  doc: PDFDocumentProxy;
  no: number;
  width: number;
  /** Height over width of the first page, until this one is known. */
  ratio: number;
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [shape, setShape] = useState(ratio);

  useEffect(() => {
    const seen = new IntersectionObserver(([e]) => setNear(!!e?.isIntersecting), {
      rootMargin: '800px 0px',
    });
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let gone = false;
    let task: RenderTask | undefined;
    let drawn: PDFPageProxy | undefined;
    const canvas = document.createElement('canvas');
    const draw = (page: PDFPageProxy): void => {
      if (gone) return;
      drawn = page;
      const size = page.getViewport({ scale: 1 });
      setShape(size.height / size.width);
      const dots = Math.min(window.devicePixelRatio || 1, MAX_DOTS);
      const viewport = page.getViewport({ scale: (width / size.width) * dots });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = '100%';
      box.current?.replaceChildren(canvas);
      task = page.render({ canvasContext: canvas.getContext('2d')!, viewport });
      task.promise.catch(() => undefined); // Cancelled: scrolled away or zoomed.
    };
    doc.getPage(no).then(draw, () => undefined); // Refused: the PDF was closed meanwhile.
    return () => {
      gone = true;
      task?.cancel();
      drawn?.cleanup(); // Its decoded pictures, kept by pdf.js otherwise: a long scan adds up.
      canvas.width = 0; // An iPhone gives the memory back only then.
      canvas.remove();
    };
  }, [doc, no, near, width]);

  return (
    <div
      ref={box}
      role="img"
      aria-label={`Page ${no}`}
      className="mx-auto mb-2 bg-white shadow"
      style={{ width, height: width * shape }}
    />
  );
}

/**
 * A PDF drawn page by page, for phones: their browsers show nothing (Android)
 * or only the first page (iPhone) of a PDF placed inside a page.
 */
function PhonePdf({ url, title }: { url: string; title: string }): JSX.Element {
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [ratio, setRatio] = useState(1.414);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    let task: PDFDocumentLoadingTask | undefined;
    let gone = false;
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        if (gone) return;
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        task = pdfjs.getDocument({ url, isEvalSupported: false });
        const loaded = await task.promise;
        const first = (await loaded.getPage(1)).getViewport({ scale: 1 });
        if (gone) return;
        setRatio(first.height / first.width);
        setDoc(loaded);
      } catch (err) {
        if (gone) return;
        setError(
          (err as Error).name === 'PasswordException'
            ? 'This PDF has a password. Download it to open it.'
            : 'This PDF could not be shown here. Download it to open it.',
        );
      }
    })();
    return () => {
      gone = true;
      setDoc(null);
      setError('');
      void task?.destroy();
    };
  }, [url]);

  useEffect(() => {
    const el = scroller.current!;
    const fit = (): void => setWidth(el.clientWidth - 16);
    fit();
    const sized = new ResizeObserver(fit);
    sized.observe(el);
    return () => sized.disconnect();
  }, []);

  const step = (by: number): void => {
    const el = scroller.current!;
    const at = el.scrollTop / Math.max(1, el.scrollHeight);
    setZoom((z) => z + by);
    // Stay on the same page.
    requestAnimationFrame(() => (el.scrollTop = at * el.scrollHeight));
  };
  const button =
    'flex h-11 w-11 items-center justify-center rounded-full bg-slate-900/80 text-white disabled:opacity-40';

  return (
    <div className="relative h-full w-full">
      <div
        ref={scroller}
        aria-label={title}
        className="h-full w-full overflow-auto bg-surface-sunken p-2"
      >
        {error && <p className="p-6 text-center text-sm text-ink-muted">{error}</p>}
        {!doc && !error && (
          <div className="flex h-full items-center justify-center">
            <Spinner label="Opening the PDF…" />
          </div>
        )}
        {doc &&
          width > 0 &&
          Array.from({ length: doc.numPages }, (_, i) => (
            <Page key={i} doc={doc} no={i + 1} width={width * ZOOMS[zoom]!} ratio={ratio} />
          ))}
      </div>
      {doc && (
        <div className="absolute bottom-4 right-4 flex gap-2">
          <button
            type="button"
            className={button}
            aria-label="Zoom out"
            disabled={zoom === 0}
            onClick={() => step(-1)}
          >
            <Minus className="h-5 w-5" />
          </button>
          <button
            type="button"
            className={button}
            aria-label="Zoom in"
            disabled={zoom === ZOOMS.length - 1}
            onClick={() => step(1)}
          >
            <Plus className="h-5 w-5" />
          </button>
        </div>
      )}
    </div>
  );
}

/** A PDF: the browser's own viewer on a computer, drawn page by page on a phone. */
export function PdfView({
  url,
  title,
  className,
}: {
  url: string;
  title: string;
  className: string;
}): JSX.Element {
  const phone = useIsPhone();
  const touch = useIsTouch(); // Turned sideways a phone is wider than one.
  if (!phone && !touch) return <iframe title={title} src={url} className={className} />;
  return (
    <div className={className}>
      <PhonePdf url={url} title={title} />
    </div>
  );
}
