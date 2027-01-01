import { extensionOf, inCategory } from '../fileTypes';

/** A small "document" tile labelled with the extension: orange for media, ink for everything else. */
export function FileTypeIcon({ filename, size = 'md' }: { filename: string; size?: 'sm' | 'md' }) {
    const media = (['photos', 'videos', 'audio'] as const).some(c => inCategory(filename, c));
    const label = (extensionOf(filename) || 'file').slice(0, 4).toUpperCase();
    const tone = media ? 'bg-telegram-primary text-telegram-on-primary' : 'bg-telegram-ink text-telegram-on-ink';
    const box = size === 'sm' ? 'w-7 h-9 rounded-md text-[8px]' : 'w-12 h-16 rounded-xl text-[11px]';
    return (
        <span aria-hidden="true" className={`${box} ${tone} flex items-center justify-center font-bold pointer-events-none select-none shrink-0`}>
            {label}
        </span>
    );
}
