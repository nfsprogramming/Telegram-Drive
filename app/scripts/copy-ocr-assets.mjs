// Copies the OCR engine, English model, and PDF.js font/CMap assets into
// public/ so OCR and PDF rendering run offline within the Content Security Policy.
// Runs before `dev` and `build`.
import { cpSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = (name) => dirname(require.resolve(`${name}/package.json`));

const ocrOut = fileURLToPath(new URL('../public/tesseract/', import.meta.url));
mkdirSync(ocrOut, { recursive: true });
const copyOcr = (from, name) => cpSync(from, join(ocrOut, name));
copyOcr(join(root('tesseract.js'), 'dist/worker.min.js'), 'worker.min.js');
for (const variant of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
    const file = `tesseract-core-${variant}.wasm.js`;
    copyOcr(join(root('tesseract.js-core'), file), file);
}
copyOcr(join(root('@tesseract.js-data/eng'), '4.0.0_best_int/eng.traineddata.gz'), 'eng.traineddata.gz');

const pdfRoot = root('pdfjs-dist');
const pdfOut = fileURLToPath(new URL('../public/pdfjs/', import.meta.url));
mkdirSync(pdfOut, { recursive: true });
cpSync(join(pdfRoot, 'cmaps'), join(pdfOut, 'cmaps'), { recursive: true });
cpSync(join(pdfRoot, 'standard_fonts'), join(pdfOut, 'standard_fonts'), { recursive: true });
