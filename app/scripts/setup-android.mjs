// Run after `npm run tauri android init`: adds the app's Kotlin classes, keep
// rules and manifest entries to the generated Android project. Safe to re-run.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tauri = fileURLToPath(new URL('../src-tauri/', import.meta.url));
const source = join(tauri, 'android-src');
const app = process.argv[2] ?? join(tauri, 'gen', 'android', 'app');
const manifestPath = join(app, 'src', 'main', 'AndroidManifest.xml');
if (!existsSync(manifestPath)) {
    console.error('No Android project found. Run "npm run tauri android init" first.');
    process.exit(1);
}

const target = join(app, 'src', 'main', 'java', 'com', 'nfsprogramming', 'telegramdrive');
mkdirSync(target, { recursive: true });
for (const file of readdirSync(join(source, 'java'))) copyFileSync(join(source, 'java', file), join(target, file));
copyFileSync(join(source, 'proguard-telegramdrive.pro'), join(app, 'proguard-telegramdrive.pro'));

let manifest = readFileSync(manifestPath, 'utf8');
const permissions = ['INTERNET', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_DATA_SYNC', 'POST_NOTIFICATIONS']
    .map(name => `android.permission.${name}`)
    .filter(name => !manifest.includes(`"${name}"`))
    .map(name => `    <uses-permission android:name="${name}" />\n`)
    .join('');
manifest = manifest.replace(/([ \t]*<application\b)/, `${permissions}$1`);
if (!manifest.includes('.TransferService')) {
    manifest = manifest.replace(/([ \t]*<\/application>)/, `        <service
            android:name=".TransferService"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
$1`);
}
writeFileSync(manifestPath, manifest);
console.log('Android project updated.');
