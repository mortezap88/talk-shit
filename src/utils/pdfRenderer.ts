import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { computePdfRenderScale } from './docExtractor';

let workerConfigured = false;

function ensurePdfWorker(): void {
  if (workerConfigured) return;
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  workerConfigured = true;
}

export interface RenderedPdfPage {
  pageNumber: number;
  totalPages: number;
  fileName: string;
  dataUrl: string;
  mimeType: string;
}

export { computePdfRenderScale };

export async function renderPdfToPageImages(
  file: File,
  options?: {
    maxEdge?: number;
    onPageProgress?: (current: number, total: number) => void;
  }
): Promise<RenderedPdfPage[]> {
  ensurePdfWorker();
  const maxEdge = options?.maxEdge ?? 2000;
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
  });

  const rendered: RenderedPdfPage[] = [];

  try {
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages;
    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      options?.onPageProgress?.(pageNum, totalPages);
      const page = await pdf.getPage(pageNum);
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = computePdfRenderScale(
          baseViewport.width,
          baseViewport.height,
          maxEdge
        );
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error(`Could not create canvas context for PDF page ${pageNum}.`);
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({
          canvas,
          canvasContext: ctx,
          viewport,
          background: '#ffffff',
        }).promise;

        const dataUrl = canvas.toDataURL('image/jpeg', 0.91);
        rendered.push({
          pageNumber: pageNum,
          totalPages,
          fileName: file.name || 'document.pdf',
          dataUrl,
          mimeType: 'image/jpeg',
        });
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await loadingTask.destroy().catch(() => {});
  }

  return rendered;
}
