import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkMarkdownForFormatFix,
  classifyFileForIngestion,
  computePdfRenderScale,
  convertDocxHtmlToMarkdown,
  extractTextFromRtf,
  inferImageMimeFromName,
  isDocxFile,
  isImageFile,
  isLegacyDocFile,
  isPdfFile,
  isPlainTextDocumentFile,
  needsCanvasTranscoding,
  normalizeImageMimeType,
} from './docExtractor';

test('classifies every image format including uncommon extensions and empty MIME', () => {
  const imageNames = [
    'photo.png',
    'scan.JPG',
    'portrait.jpeg',
    'web.jfif',
    'anim.gif',
    'modern.webp',
    'bitmap.bmp',
    'apple.HEIC',
    'apple2.heif',
    'nextgen.avif',
    'vector.svg',
    'scan.tiff',
    'scan2.tif',
    'favicon.ico',
    'raw.dng',
  ];
  for (const name of imageNames) {
    assert.equal(isImageFile({ name, type: '' }), true, `expected ${name} to be image`);
    assert.equal(classifyFileForIngestion({ name, type: '' }), 'image');
  }
  assert.equal(isImageFile({ name: 'clipboard-blob', type: 'image/x-custom-raw' }), true);
  assert.equal(classifyFileForIngestion({ name: 'clipboard-blob', type: 'image/tiff' }), 'image');
});

test('classifies PDF, DOCX, legacy DOC, plain text, and unsupported files accurately', () => {
  assert.equal(classifyFileForIngestion({ name: 'chapter1.pdf', type: '' }), 'pdf');
  assert.equal(classifyFileForIngestion({ name: 'blob', type: 'application/pdf' }), 'pdf');
  assert.equal(isPdfFile({ name: 'NOTES.PDF', type: 'application/octet-stream' }), true);

  assert.equal(classifyFileForIngestion({ name: 'essay.docx', type: '' }), 'docx');
  assert.equal(
    isDocxFile({
      name: 'upload',
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }),
    true
  );

  assert.equal(classifyFileForIngestion({ name: 'old.doc', type: 'application/msword' }), 'legacy_doc');
  assert.equal(isLegacyDocFile({ name: 'letter.doc', type: '' }), true);

  for (const name of ['notes.txt', 'readme.md', 'data.csv', 'config.json', 'paper.rtf', 'main.ts']) {
    assert.equal(isPlainTextDocumentFile({ name, type: '' }), true, `expected ${name} to be text`);
    assert.equal(classifyFileForIngestion({ name, type: '' }), 'text');
  }

  assert.equal(classifyFileForIngestion({ name: 'archive.zip', type: 'application/zip' }), 'unsupported');
  assert.equal(classifyFileForIngestion({ name: 'video.mp4', type: 'video/mp4' }), 'unsupported');
});

test('normalizes image MIME types and flags non-Gemini raster formats for canvas transcoding', () => {
  assert.equal(inferImageMimeFromName('pic.JFIF'), 'image/jpeg');
  assert.equal(inferImageMimeFromName('diagram.svgz'), 'image/svg+xml');
  assert.equal(normalizeImageMimeType('image/jpg', 'a.jpg'), 'image/jpeg');
  assert.equal(normalizeImageMimeType('', 'scan.avif'), 'image/avif');

  assert.equal(needsCanvasTranscoding('image/png'), false);
  assert.equal(needsCanvasTranscoding('image/jpeg'), false);
  assert.equal(needsCanvasTranscoding('image/webp'), false);
  assert.equal(needsCanvasTranscoding('image/heic'), false);

  assert.equal(needsCanvasTranscoding('image/gif'), true);
  assert.equal(needsCanvasTranscoding('image/bmp'), true);
  assert.equal(needsCanvasTranscoding('image/avif'), true);
  assert.equal(needsCanvasTranscoding('image/svg+xml'), true);
  assert.equal(needsCanvasTranscoding('image/tiff'), true);
});

test('convertDocxHtmlToMarkdown preserves headings, formatting, lists, tables, blockquotes, and embedded images', () => {
  const html = `
    <h1>Chapter 1: Cell Biology</h1>
    <p>Cells contain <strong>organelles</strong> and <em>DNA</em> with <code>ATP</code>.</p>
    <ul>
      <li>Mitochondria
        <ol>
          <li>Outer membrane</li>
          <li>Inner membrane</li>
        </ol>
      </li>
      <li>Ribosomes</li>
    </ul>
    <blockquote><p>Key takeaway for exam review.</p></blockquote>
    <table>
      <tr><th>Term</th><th>Role</th></tr>
      <tr><td>ATP</td><td>Energy</td></tr>
    </table>
    <p><img src="data:image/png;base64,AAAA" alt="Cell diagram" /></p>
    <p>See <a href="https://example.com">reference</a>.</p>
  `;

  const result = convertDocxHtmlToMarkdown(html);
  assert.match(result.markdown, /# Chapter 1: Cell Biology/);
  assert.match(result.markdown, /\*\*organelles\*\*/);
  assert.match(result.markdown, /\*DNA\*/);
  assert.match(result.markdown, /`ATP`/);
  assert.match(result.markdown, /- Mitochondria/);
  assert.match(result.markdown, /  1\. Outer membrane/);
  assert.match(result.markdown, /> Key takeaway for exam review\./);
  assert.match(result.markdown, /\| Term \| Role \|/);
  assert.match(result.markdown, /\[\[DOCX_IMG_0\]\]/);
  assert.match(result.markdown, /\[reference\]\(https:\/\/example\.com\)/);

  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].placeholder, '[[DOCX_IMG_0]]');
  assert.equal(result.images[0].alt, 'Cell diagram');
  assert.equal(result.plainText.includes('[[DOCX_IMG_0]]'), false);
});

test('extractTextFromRtf strips RTF control headers and decodes escaped text', () => {
  const rtf = String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}{\colortbl;\red0\green0\blue0;}\pard Hello\tab World!\par Second line\emdash end}`;
  assert.equal(extractTextFromRtf(rtf), 'Hello\tWorld!\nSecond line—end');
});

test('chunkMarkdownForFormatFix splits large packages cleanly at paragraph boundaries', () => {
  const p1 = 'A'.repeat(60);
  const p2 = 'B'.repeat(60);
  const p3 = 'C'.repeat(60);
  const combined = `${p1}\n\n${p2}\n\n${p3}`;
  const chunks = chunkMarkdownForFormatFix(combined, 130);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0], `${p1}\n\n${p2}`);
  assert.equal(chunks[1], p3);
});

test('computePdfRenderScale keeps small PDFs crisp (~2x) and caps large pages to maxEdge', () => {
  assert.equal(computePdfRenderScale(612, 792, 2000), 2.25);
  assert.ok(Math.abs(computePdfRenderScale(2000, 1000, 2000) - 1) < 1e-6);
  assert.equal(computePdfRenderScale(4000, 3000, 2000), 1);
});
