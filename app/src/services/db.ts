import initSqlJs, { Database } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { BaseDirectory, readFile, writeFile } from '@tauri-apps/plugin-fs';

// The bundled SQLite build has no FTS5 module, so this is a plain table
// searched with LIKE. Rows are scoped to the account that uploaded them.
const DB_FILENAME = 'search_index.sqlite';

let dbPromise: Promise<Database> | null = null;

export const getDb = (): Promise<Database> => {
    dbPromise ??= openDb().catch(error => {
        dbPromise = null;
        throw error;
    });
    return dbPromise;
};

const openDb = async () => {
    const SQL = await initSqlJs({ locateFile: () => sqlWasmUrl });
    let db: Database;
    try {
        db = new SQL.Database(await readFile(DB_FILENAME, { baseDir: BaseDirectory.AppData }));
    } catch {
        db = new SQL.Database();
    }
    db.run(`
        CREATE TABLE IF NOT EXISTS file_index(
            account TEXT NOT NULL,
            folder_id INTEGER NOT NULL,
            id INTEGER NOT NULL,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            PRIMARY KEY (account, folder_id, id)
        );
    `);
    return db;
};

const saveDb = (db: Database) => writeFile(DB_FILENAME, db.export(), { baseDir: BaseDirectory.AppData });

const HOME = -1;

export const indexFile = async (account: string, id: number, folderId: number | null, name: string, content: string) => {
    const db = await getDb();
    db.run(
        `INSERT OR REPLACE INTO file_index (account, folder_id, id, name, content) VALUES (?, ?, ?, ?, ?)`,
        [account, folderId ?? HOME, id, name, content],
    );
    await saveDb(db);
};

/** Files whose indexed text matches. Names are searched by Telegram itself. */
export const searchFiles = async (account: string, query: string) => {
    const db = await getDb();
    const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    const stmt = db.prepare(
        `SELECT id, folder_id, name FROM file_index
         WHERE account = ? AND content LIKE ? ESCAPE '\\' LIMIT 50`,
    );
    const results: { id: number; folder_id: number | null; name: string }[] = [];
    try {
        stmt.bind([account, pattern]);
        while (stmt.step()) {
            const row = stmt.getAsObject();
            const folder = Number(row.folder_id);
            results.push({ id: Number(row.id), folder_id: folder === HOME ? null : folder, name: String(row.name) });
        }
    } finally {
        stmt.free();
    }
    return results;
};

export const removeFileFromIndex = async (account: string, folderId: number | null, id: number) => {
    const db = await getDb();
    db.run(`DELETE FROM file_index WHERE account = ? AND folder_id = ? AND id = ?`, [account, folderId ?? HOME, id]);
    await saveDb(db);
};

export const clearIndex = async (account: string) => {
    const db = await getDb();
    db.run(`DELETE FROM file_index WHERE account = ?`, [account]);
    await saveDb(db);
};
