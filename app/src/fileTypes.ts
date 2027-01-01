export type Category = 'all' | 'photos' | 'videos' | 'audio' | 'documents';

export const CATEGORIES: { id: Category; label: string }[] = [
    { id: 'all', label: 'All files' },
    { id: 'photos', label: 'Photos' },
    { id: 'videos', label: 'Videos' },
    { id: 'audio', label: 'Audio' },
    { id: 'documents', label: 'Documents' },
];

const EXTENSIONS: Record<Exclude<Category, 'all'>, string[]> = {
    photos: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'heic'],
    videos: ['mp4', 'mov', 'avi', 'mkv', 'webm'],
    audio: ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'],
    documents: ['pdf', 'doc', 'docx', 'txt', 'rtf', 'md', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'key'],
};

export const extensionOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

export const inCategory = (name: string, category: Category) =>
    category === 'all' || EXTENSIONS[category].includes(extensionOf(name));
