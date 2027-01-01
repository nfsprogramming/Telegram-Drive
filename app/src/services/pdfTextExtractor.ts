// Legacy build and a bundled worker: the CSP blocks CDN scripts and the modern
// build does not run in the system WebView.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * Extracts native text from a PDF file.
 * Useful for indexing PDF documents into the SQLite FTS5 database.
 * 
 * @param data The bytes of the PDF
 * @returns The concatenated text content of the PDF
 */
export const extractTextFromPdf = async (data: Uint8Array): Promise<string> => {
    try {
        const loadingTask = pdfjsLib.getDocument({ data });
        const pdf = await loadingTask.promise;
        
        let fullText = "";
        
        // Iterate through each page
        for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            const textContent = await page.getTextContent();
            
            // Extract the strings from the text items
            const pageText = textContent.items
                .map((item: any) => item.str)
                .join(' ');
                
            fullText += pageText + "\n";
        }
        
        return fullText;
    } catch (e) {
        console.error("PDF Text Extraction failed:", e);
        return "";
    }
};
