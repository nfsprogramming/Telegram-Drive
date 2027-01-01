import { invoke } from '../api';
import { indexFile } from './db';

const TEXT = /\.(txt|md|csv|json)$/i;
const IMAGE = /\.(jpg|jpeg|png|webp|bmp)$/i;
const PDF = /\.pdf$/i;

export const MAX_INDEX_BYTES = 5 * 1024 * 1024;
export const isIndexable = (name: string) => TEXT.test(name) || IMAGE.test(name) || PDF.test(name);

// One file at a time: OCR is heavy and the index is saved as a whole.
let queue: Promise<void> = Promise.resolve();

/**
 * Makes an uploaded local file searchable by its contents. Callers must not pass
 * vault uploads: the index is stored unencrypted.
 */
export const runBackgroundIndexing = (account: string, file: { id: number, folder_id: number | null, name: string }, path: string) => {
    queue = queue.then(async () => {
        try {
            const bytes = new Uint8Array(await invoke<ArrayBuffer>('cmd_read_for_index', { path }));
            let text = '';
            // Parsers are loaded only when needed; they are large.
            if (PDF.test(file.name)) {
                const { extractTextFromPdf } = await import('./pdfTextExtractor');
                text = await extractTextFromPdf(bytes);
            } else if (IMAGE.test(file.name)) {
                const { extractTextFromImage } = await import('./ocr');
                text = await extractTextFromImage(new Blob([bytes]));
            } else if (TEXT.test(file.name)) {
                text = new TextDecoder().decode(bytes);
            }
            if (text.trim()) await indexFile(account, file.id, file.folder_id, file.name, text);
        } catch (e) {
            console.error(`[Indexer] Failed to index ${file.name}:`, e);
        }
    });
    return queue;
};
