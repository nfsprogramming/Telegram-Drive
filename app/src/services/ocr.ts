import { createWorker } from 'tesseract.js';

// No ML Kit plugin exists yet, so phones skip OCR.
const isMobile = /Android|iPhone|iPad/.test(navigator.userAgent);

/** Text found in an image, using the engine bundled with the app. */
export const extractTextFromImage = async (image: Blob): Promise<string> => {
    if (isMobile) return '';
    const base = new URL('/tesseract', window.location.href).href;
    const worker = await createWorker('eng', 1, {
        workerPath: `${base}/worker.min.js`,
        corePath: base,
        langPath: base,
        workerBlobURL: false,
    });
    try {
        return (await worker.recognize(image)).data.text;
    } finally {
        await worker.terminate();
    }
};
