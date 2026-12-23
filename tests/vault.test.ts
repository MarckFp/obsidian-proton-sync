import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';

import { LARGE_FILE_BYTES, VaultIO } from '../src/sync/vault';
import { Logger } from '../src/util/logger';
import { diskVault, exposeNodeRequire } from './support/diskAdapter';
import { MemoryVault } from './support/fakes';

const SILENT = new Logger('error');

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
    const chunks: Uint8Array[] = [];
    const reader = stream.getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
        chunks.push(read.value);
    }
    return Buffer.concat(chunks);
}

describe('VaultIO — paths that would lead out of the vault', () => {
    const disk = diskVault();
    let vault: VaultIO;

    before(() => {
        exposeNodeRequire();
        vault = new VaultIO(disk.app, SILENT);
    });
    after(() => disk.cleanup());

    it('refuses to stream, write, read or move anything outside the vault', async () => {
        const name = `escaped-${process.pid}.txt`;
        const outside = disk.full(`../${name}`);
        writeFileSync(disk.full('note.md'), 'in the vault');

        for (const attempt of [
            () => vault.openDownload(`../${name}`),
            () => vault.writeBinary(`a/../../${name}`, new ArrayBuffer(4)),
            () => vault.getState(`../${name}`),
            () => vault.openUpload(`x/../../${name}`),
            () => vault.ensureFolder('..'),
            () => vault.rename('note.md', `../${name}`),
            () => vault.copy('note.md', `../${name}`),
        ]) {
            await assert.rejects(attempt, /outside the vault/);
        }
        assert.equal(existsSync(outside), false);
        assert.equal(readFileSync(disk.full('note.md'), 'utf8'), 'in the vault');
    });
});

describe('VaultIO on desktop', () => {
    const disk = diskVault();
    let vault: VaultIO;

    before(() => {
        exposeNodeRequire();
        vault = new VaultIO(disk.app, SILENT);
    });
    after(() => disk.cleanup());

    it('streams a large file up in chunks, with the digest of what is sent', async () => {
        const bytes = Buffer.alloc(LARGE_FILE_BYTES + 12_345, 7);
        bytes.write('video', 0);
        writeFileSync(disk.full('clip.mp4'), bytes);

        const { source, local } = await vault.openUpload('clip.mp4');

        assert.equal(source.replay, false, 'streamed, not buffered');
        assert.equal(source.mediaType, 'video/mp4');
        assert.equal(source.size, bytes.byteLength);
        assert.equal(source.sha1, createHash('sha1').update(bytes).digest('hex'));
        assert.equal(local.hash, source.sha1);
        assert.ok((await readAll(source.stream())).equals(bytes));
        assert.equal((await vault.getState('clip.mp4'))?.hash, source.sha1);
    });

    it('buffers a small file, so an upload can be retried from it', async () => {
        writeFileSync(disk.full('note.md'), 'hello');
        const { source } = await vault.openUpload('note.md');
        assert.equal(source.replay, true);
        assert.equal((await readAll(source.stream())).toString(), 'hello');
        assert.equal((await readAll(source.stream())).toString(), 'hello');
    });

    it('lands a download only once complete, with the requested mtime', async () => {
        const file = await vault.openDownload('media/movie.mkv');
        assert.ok(file);
        const writer = file.sink.getWriter();
        await writer.write(new TextEncoder().encode('part one, '));
        assert.equal(existsSync(disk.full('media/movie.mkv')), false, 'nothing at the target mid-download');
        await writer.write(new TextEncoder().encode('part two'));
        await writer.close();

        const state = await file.commit(1_700_000_000_000);

        assert.equal(readFileSync(disk.full('media/movie.mkv'), 'utf8'), 'part one, part two');
        assert.equal(state.hash, createHash('sha1').update('part one, part two').digest('hex'));
        assert.equal(Math.round(statSync(disk.full('media/movie.mkv')).mtimeMs), 1_700_000_000_000);
        assert.deepEqual(readdirSync(disk.full('media')), ['movie.mkv'], 'temp file gone');
    });

    it('leaves nothing behind when a download is abandoned', async () => {
        writeFileSync(disk.full('keep.pdf'), 'original');
        const file = await vault.openDownload('keep.pdf');
        const writer = file!.sink.getWriter();
        await writer.write(new TextEncoder().encode('partial'));
        await file!.abort();

        assert.equal(readFileSync(disk.full('keep.pdf'), 'utf8'), 'original');
        assert.equal(
            readdirSync(disk.root).some((name) => name.endsWith('.tmp')),
            false,
        );
    });
});

describe('VaultIO — unfinished downloads (issue #6)', () => {
    const disk = diskVault();
    const DOWNLOADS = '.obsidian/plugins/proton-drive-sync/downloads';
    let vault: VaultIO;

    before(() => {
        exposeNodeRequire();
        vault = new VaultIO(disk.app, SILENT, DOWNLOADS);
    });
    after(() => disk.cleanup());

    it('writes a download in progress to the plugin’s folder, not beside its target', async () => {
        const file = await vault.openDownload('media/talk.mp4');
        const writer = file!.sink.getWriter();
        await writer.write(new TextEncoder().encode('partial'));

        assert.equal(readdirSync(disk.full(DOWNLOADS)).length, 1);
        assert.deepEqual(readdirSync(disk.full('media')), []);

        await writer.close();
        await file!.commit();
        assert.equal(readFileSync(disk.full('media/talk.mp4'), 'utf8'), 'partial');
        assert.deepEqual(readdirSync(disk.full(DOWNLOADS)), []);
    });

    it('clears downloads a crash left unfinished', async () => {
        writeFileSync(disk.full(`${DOWNLOADS}/left-behind.tmp`), 'half a video');
        await vault.sweepDownloads();
        assert.deepEqual(readdirSync(disk.full(DOWNLOADS)), []);
    });

    it('removes partial downloads older versions left beside their targets', async () => {
        writeFileSync(disk.full('.big.mov.proton-sync.tmp'), 'half');
        writeFileSync(disk.full('keep.tmp'), 'not ours');
        await vault.removeLegacyPartialDownloads(['.big.mov.proton-sync.tmp', 'keep.tmp']);
        assert.equal(existsSync(disk.full('.big.mov.proton-sync.tmp')), false);
        assert.equal(existsSync(disk.full('keep.tmp')), true);
    });
});

describe('VaultIO — deleting a file another device deleted (issue #44)', () => {
    /** A vault whose file manager reports, as Obsidian 1.16 can, that it left the file where it was. */
    function refusingVault() {
        const memory = new MemoryVault();
        memory.write('note.md', 'hello');
        const app = memory.app();
        app.fileManager.trashFile = async () => false;
        return { memory, app };
    }

    it('moves the file to the trash itself when Obsidian reports it did not', async () => {
        const { memory, app } = refusingVault();
        await new VaultIO(app, SILENT).trash('note.md');
        assert.equal(memory.read('note.md'), undefined);
    });

    it('fails, rather than resolving, when the file is still there afterwards', async () => {
        const { memory, app } = refusingVault();
        const adapter = app.vault.adapter as unknown as Record<string, unknown>;
        adapter.trashSystem = async () => false;
        adapter.trashLocal = async () => undefined;
        adapter.remove = async () => undefined;
        await assert.rejects(new VaultIO(app, SILENT).trash('note.md'), /could not be deleted/);
        assert.equal(memory.read('note.md'), 'hello');
    });
});
