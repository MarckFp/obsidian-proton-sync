import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { mediaTypeOf } from '../src/sync/media';
import {
    PathFilter,
    aliasKey,
    ancestorPaths,
    checkExcludePatterns,
    conflictCopyOriginal,
    conflictCopyPath,
    basename,
    isSafeName,
    isConflictCopyOf,
    isWithin,
    replacePrefix,
    splitExtension,
    staysInVault,
    nameProblem,
    needsWindowsName,
    portableName,
    unportablePrefix,
    vaultSpelling,
    windowsName,
} from '../src/sync/paths';

describe('vaultSpelling', () => {
    it('spells names as Obsidian does, in NFC with plain spaces', () => {
        assert.equal(vaultSpelling('Café.md'), 'Café.md');
        assert.equal(vaultSpelling('Meeting notes .md'), 'Meeting notes .md');
        assert.equal(vaultSpelling('Café.md'), 'Café.md');
    });
});

describe('windowsName', () => {
    it('leaves names Windows can store alone', () => {
        for (const name of ['Note.md', 'auxiliary.md', 'console.log', 'COM10.md', '.obsidian', 'a.b.c']) {
            assert.equal(windowsName(name), null, name);
        }
    });

    it('renames reserved device names, with or without an extension', () => {
        assert.equal(windowsName('aux.md'), 'aux (renamed for Windows).md');
        assert.equal(windowsName('CON'), 'CON (renamed for Windows)');
        assert.equal(windowsName('com1.tar.gz'), 'com1 (renamed for Windows).tar.gz');
        assert.equal(windowsName('LPT9 .txt'), 'LPT9  (renamed for Windows).txt');
    });

    it('gives names it does not rename again (issue #40)', () => {
        for (const name of ['aux.md', 'CON', 'com1.tar.gz', 'aux.a.b.c', 'LPT9 .txt', 'a?b.md', 'note.']) {
            const renamed = windowsName(name);
            assert.notEqual(renamed, null, name);
            assert.equal(windowsName(renamed!), null, renamed!);
        }
    });

    it('replaces characters Windows refuses, and drops trailing dots and spaces', () => {
        assert.equal(windowsName('Meeting 10:30.md'), 'Meeting 10-30 (renamed for Windows).md');
        assert.equal(windowsName('note.'), 'note (renamed for Windows)');
        assert.equal(windowsName('Notes. '), 'Notes (renamed for Windows)');
        assert.equal(windowsName('a?b*.md', 2), 'a-b- (renamed for Windows 2).md');
    });

    it('finds such a name anywhere in a path', () => {
        assert.equal(needsWindowsName('Projects/aux/plan.md'), true);
        assert.equal(needsWindowsName('Projects/plan.md'), false);
    });
});

describe('names not every device can store', () => {
    it('says which characters Windows and Android refuse, a trailing dot or space, or a reserved name', () => {
        assert.deepEqual(nameProblem('What? Why?.md'), { kind: 'characters', characters: ['?'] });
        assert.deepEqual(nameProblem('a:b*c.md'), { kind: 'characters', characters: [':', '*'] });
        assert.deepEqual(nameProblem('note.'), { kind: 'trailing' });
        assert.deepEqual(nameProblem('aux.md'), { kind: 'reserved' });
        assert.equal(nameProblem('Plain note.md'), null);
        assert.equal(nameProblem('Café, déjà vu.md'), null);
    });

    it('finds the shallowest folder or file that needs another name', () => {
        assert.equal(unportablePrefix('Ideas/What?.md'), 'Ideas/What?.md');
        assert.equal(unportablePrefix('Q&A?/What?.md'), 'Q&A?');
        assert.equal(unportablePrefix('Ideas/plain.md'), null);
    });

    it('suggests a name every device can store, keeping the extension', () => {
        assert.equal(portableName('What?.md'), 'What-.md');
        assert.equal(portableName('Meeting 10:30.md'), 'Meeting 10-30.md');
        assert.equal(portableName('note.'), 'note');
        assert.equal(portableName('aux.md'), 'aux_.md');
        assert.equal(portableName('con.tar.gz'), 'con_.tar.gz');
        assert.equal(portableName('???'), '---');
        assert.equal(portableName(' . '), 'unnamed');
        for (const name of ['What?.md', 'note.', 'aux.md', '<|>.md']) {
            assert.equal(nameProblem(portableName(name)), null, name);
        }
    });
});

describe('names and paths that could lead out of the vault', () => {
    it('takes ordinary names, and refuses ones that would leave the vault or split into several', () => {
        for (const name of ['Note.md', '.obsidian', 'Meeting 10:30.md', 'a..b', '...md', 'Ünïcödé', '.trash']) {
            assert.equal(isSafeName(name), true, name);
        }
        for (const name of ['', '.', '..', '...', '. .', ' ', 'a/b', '.obsidian/plugins/evil/main.js', '..\\x', 'a\\b', 'nul\0']) {
            assert.equal(isSafeName(name), false, JSON.stringify(name));
        }
    });

    it('keeps a path inside the vault, as each system would resolve it', () => {
        for (const path of ['', 'Note.md', 'Folder/Note.md', '.obsidian/app.json', 'a\\b.md']) {
            assert.equal(staysInVault(path, false), true, path);
        }
        for (const path of ['..', '../x', 'a/../../x', '/etc/passwd', 'a//b', './x', 'x\0']) {
            assert.equal(staysInVault(path, false), false, path);
        }
        // On Windows `\` separates too, trailing dots and spaces go, and a drive is absolute.
        assert.equal(staysInVault('a\\b.md', true), true);
        for (const path of ['..\\x', 'a\\..\\..\\x', 'C:/Windows/x', 'c:x', '... /x', 'a/. /x']) {
            assert.equal(staysInVault(path, true), false, path);
        }
    });

    it('spells a path as a system that ignores case and trailing dots would', () => {
        assert.equal(aliasKey('.Obsidian/Plugins./evil /main.js'), '.obsidian/plugins/evil/main.js');
    });
});

describe('PathFilter — other spellings of an excluded path', () => {
    const shared = new PathFilter([], true, '.obsidian', '.obsidian/plugins/proton-drive-sync', true);

    it('keeps code out of a shared vault however the path is spelled', () => {
        for (const path of [
            '.obsidian/plugins/evil/main.js',
            '.Obsidian/plugins/evil/main.js',
            '.obsidian./plugins/evil/main.js',
            '.OBSIDIAN/PLUGINS /evil/main.js',
            '.obsidian/community-plugins.json.',
        ]) {
            assert.equal(shared.isExcludedWithAncestors(path), true, path);
        }
        assert.equal(shared.isExcluded('.obsidian/app.json'), false);
    });

    it('also catches look-alike letters and invisible characters (issue #40)', () => {
        for (const path of [
            '.obſidian/plugins/evil/main.js',
            '.obsıdian/plugins/evil/main.js',
            '.ＯＢＳＩＤＩＡＮ/plugins/evil/main.js',
            '.obsi\u200Bdian/plugins/evil/main.js',
            '.obsidian/plug\u00ADins/evil/main.js',
        ]) {
            assert.equal(shared.isExcludedWithAncestors(path), true, path);
        }
    });

    it('keeps out Windows short names that could stand for the config folder (issue #40)', () => {
        const own = new PathFilter([], true, '.obsidian', '.obsidian/plugins/proton-drive-sync');
        for (const path of ['OBSIDI~1/plugins/evil/main.js', 'obsidi~1/app.json', '.obsidian/PLUGIN~1/evil/main.js']) {
            assert.equal(own.isExcludedWithAncestors(path), true, path);
        }
        for (const path of ['Projects/draft~2.md', 'Notes/OBSIDI~1.md', 'a~b.md', 'Daily notes/2024~01~02.md']) {
            assert.equal(own.isExcludedWithAncestors(path), false, path);
        }
    });

    it('matches the user’s own patterns exactly as written', () => {
        const filter = new PathFilter(['Private/'], true, '.obsidian');
        assert.equal(filter.isExcluded('Private/a.md'), true);
        assert.equal(filter.isExcluded('private/a.md'), false);
    });
});

describe('PathFilter — built-in exclusions', () => {
    const filter = new PathFilter([], true, '.obsidian');

    it('excludes the workspace layout but keeps the rest of .obsidian', () => {
        assert.equal(filter.isExcluded('.obsidian/workspace.json'), true);
        assert.equal(filter.isExcluded('.obsidian/appearance.json'), false);
    });

    it('excludes the trash and git directories at any depth', () => {
        assert.equal(filter.isExcluded('.trash/old note.md'), true);
        assert.equal(filter.isExcluded('.git/objects/ab/cdef'), true);
    });

    it('excludes OS and editor droppings anywhere in the tree', () => {
        assert.equal(filter.isExcluded('.DS_Store'), true);
        assert.equal(filter.isExcluded('notes/.DS_Store'), true);
        assert.equal(filter.isExcluded('notes/~$draft.docx'), true);
        assert.equal(filter.isExcluded('notes/scratch.tmp'), true);
    });

    it('keeps ordinary notes and attachments', () => {
        assert.equal(filter.isExcluded('Daily/2026-09-18.md'), false);
        assert.equal(filter.isExcluded('attachments/diagram.png'), false);
    });
});

describe('PathFilter — the config folder', () => {
    const filter = new PathFilter([], true, '.obsidian', '.obsidian/plugins/proton-drive-sync');

    it('never syncs this plugin’s own folder: its per-device files or its code', () => {
        assert.equal(filter.isExcluded('.obsidian/plugins/proton-drive-sync/data.json'), true);
        assert.equal(filter.isExcluded('.obsidian/plugins/proton-drive-sync/sync-state.json'), true);
        assert.equal(filter.isExcludedWithAncestors('.obsidian/plugins/proton-drive-sync/main.js'), true);
    });

    it('still syncs other plugins, code and settings alike', () => {
        assert.equal(filter.isExcluded('.obsidian/plugins/dataview/main.js'), false);
        assert.equal(filter.isExcluded('.obsidian/plugins/dataview/data.json'), false);
    });

    it('follows a vault that keeps its config somewhere else', () => {
        const custom = new PathFilter([], true, '.config');
        assert.equal(custom.isExcluded('.config/workspace.json'), true);
        assert.equal(custom.isExcluded('.obsidian/workspace.json'), false);
        assert.equal(custom.isConfigPath('.config/app.json'), true);
        assert.equal(custom.isConfigPath('.configured/app.json'), false);
    });
});

describe('PathFilter — .obsidian toggle', () => {
    it('excludes the whole config directory when config sync is off', () => {
        const filter = new PathFilter([], false, '.obsidian');
        assert.equal(filter.isExcluded('.obsidian'), true);
        assert.equal(filter.isExcluded('.obsidian/appearance.json'), true);
        assert.equal(filter.isExcluded('.obsidian/plugins/dataview/main.js'), true);
    });
});

describe('PathFilter — user patterns', () => {
    it('matches a bare folder name and everything below it', () => {
        const filter = new PathFilter(['Private/'], true, '.obsidian');
        assert.equal(filter.isExcluded('Private'), true);
        assert.equal(filter.isExcluded('Private/secret.md'), true);
        assert.equal(filter.isExcluded('Private/deep/secret.md'), true);
        assert.equal(filter.isExcluded('Public/secret.md'), false);
    });

    it('matches an extension glob at one level only', () => {
        const filter = new PathFilter(['*.pdf'], true, '.obsidian');
        assert.equal(filter.isExcluded('manual.pdf'), true);
        assert.equal(filter.isExcluded('docs/manual.pdf'), false);
    });

    it('matches an extension glob at any depth with a double star', () => {
        const filter = new PathFilter(['**/*.pdf'], true, '.obsidian');
        assert.equal(filter.isExcluded('docs/deep/manual.pdf'), true);
    });

    it('does not treat pattern punctuation as a regular expression', () => {
        const filter = new PathFilter(['notes (old)/**'], true, '.obsidian');
        assert.equal(filter.isExcluded('notes (old)/a.md'), true);
        assert.equal(filter.isExcluded('notesXold/a.md'), false);
    });

    it('excludes a file whose parent folder is excluded', () => {
        const filter = new PathFilter(['Archive/'], true, '.obsidian');
        assert.equal(filter.isExcludedWithAncestors('Archive/2024/note.md'), true);
        assert.equal(filter.isExcludedWithAncestors('Active/2024/note.md'), false);
    });
});

describe('path helpers', () => {
    it('lists ancestors root first', () => {
        assert.deepEqual(ancestorPaths('a/b/c/note.md'), ['a', 'a/b', 'a/b/c']);
        assert.deepEqual(ancestorPaths('note.md'), []);
    });

    it('splits an extension without mangling dotfiles or folder dots', () => {
        assert.deepEqual(splitExtension('a/b/note.md'), { stem: 'a/b/note', extension: '.md' });
        assert.deepEqual(splitExtension('a/b/README'), { stem: 'a/b/README', extension: '' });
        assert.deepEqual(splitExtension('a.b/.gitignore'), { stem: 'a.b/.gitignore', extension: '' });
    });
});

describe('conflictCopyPath', () => {
    const when = new Date(2026, 8, 18, 14, 31);

    it('keeps the extension so Obsidian still treats the copy as a note', () => {
        assert.equal(
            conflictCopyPath('Daily/2026-09-18.md', 'laptop', when),
            'Daily/2026-09-18 (conflict 2026-09-18 1431 from laptop).md',
        );
    });

    it('omits the device when none is configured', () => {
        assert.equal(conflictCopyPath('note.md', '', when), 'note (conflict 2026-09-18 1431).md');
    });

    it('strips characters that are illegal in filenames', () => {
        assert.equal(
            conflictCopyPath('note.md', 'work/laptop:1', when),
            'note (conflict 2026-09-18 1431 from work-laptop-1).md',
        );
    });

    const bytes = (value: string) => new TextEncoder().encode(value).length;

    it('keeps a long name inside what the filesystem allows, suffix and extension intact', () => {
        const copy = conflictCopyPath(`${'N'.repeat(240)}.md`, 'ThinkPad-X13', when);
        assert.ok(bytes(copy) <= 255, `name is ${bytes(copy)} bytes`);
        assert.ok(copy.endsWith(' (conflict 2026-09-18 1431 from ThinkPad-X13).md'));
        const stem = copy.slice(0, copy.indexOf(' (conflict'));
        assert.equal(stem, 'N'.repeat(stem.length), 'only the stem gives way');
        assert.ok(stem.length > 180, `kept most of the title (${stem.length} chars)`);
    });

    it('counts bytes, not characters, so Czech titles are cut early enough', () => {
        const stem = 'Příliš žluťoučký kůň úpěl ďábelské ódy '.repeat(6);
        const copy = conflictCopyPath(`${stem}.md`, 'laptop', when);
        assert.ok(bytes(copy) <= 255, `name is ${bytes(copy)} bytes`);
        assert.ok(copy.endsWith(' (conflict 2026-09-18 1431 from laptop).md'));
        // A cut through a multi-byte character would leave U+FFFD behind.
        assert.ok(!copy.includes('\uFFFD'), 'cut on a character boundary');
        assert.equal(bytes(copy), bytes(copy.normalize('NFC')));
    });

    it('leaves room for the " 2" the engine adds when the copy name is taken', () => {
        const copy = conflictCopyPath(`${'N'.repeat(250)}.md`, 'laptop', when);
        const deduped = copy.replace('.md', ' 2.md');
        assert.ok(bytes(deduped) <= 255, `deduped name is ${bytes(deduped)} bytes`);
    });

    it('keeps the folder, and shortens only the name', () => {
        const copy = conflictCopyPath(`Deep/Nested/Folder/${'N'.repeat(240)}.md`, 'laptop', when);
        assert.ok(copy.startsWith('Deep/Nested/Folder/'));
        assert.ok(bytes(basename(copy)) <= 255);
    });

    it('keeps a long device name whole when the note’s name fits beside it', () => {
        const device = 'Office ThinkPad X1 Carbon Gen 11 at work';
        assert.equal(
            conflictCopyPath('note.md', device, when),
            `note (conflict 2026-09-18 1431 from ${device}).md`,
        );
    });

    it('cuts a long device name before the note’s name', () => {
        const device = 'Office ThinkPad X1 Carbon Gen 11 at work';
        const copy = conflictCopyPath(`${'N'.repeat(200)}.md`, device, when);
        assert.ok(bytes(copy) <= 255, `name is ${bytes(copy)} bytes`);
        assert.ok(copy.endsWith(` (conflict 2026-09-18 1431 from ${device.slice(0, 32)}).md`));
    });

    it('caps an absurd device name instead of the note', () => {
        const copy = conflictCopyPath('note.md', 'D'.repeat(300), when);
        assert.ok(bytes(copy) <= 255, `name is ${bytes(copy)} bytes`);
        assert.ok(copy.startsWith('note (conflict 2026-09-18 1431 from DDD'));
    });
});

describe('isConflictCopyOf', () => {
    const when = new Date(2026, 8, 18, 14, 31);

    it('pairs a copy with its note', () => {
        const copy = conflictCopyPath('Daily/note.md', 'laptop', when);
        assert.equal(isConflictCopyOf(copy, 'Daily/note.md'), true);
        assert.equal(isConflictCopyOf(`${copy.slice(0, -3)} 2.md`, 'Daily/note.md'), true, 'numbered when taken');
        assert.equal(isConflictCopyOf(copy, 'Daily/other.md'), false);
        assert.equal(isConflictCopyOf('Daily/note.md', 'Daily/note.md'), false);
    });

    it('pairs a copy whose name was cut to fit with its note', () => {
        const note = `Deep/${'N'.repeat(240)}.md`;
        const copy = conflictCopyPath(note, 'laptop', when);
        assert.equal(isConflictCopyOf(copy, note), true);
        assert.equal(isConflictCopyOf(copy, copy), false, 'not with itself');
        assert.equal(isConflictCopyOf(copy, `Other/${'N'.repeat(240)}.md`), false, 'not in another folder');
        assert.equal(isConflictCopyOf(copy, `Deep/${'N'.repeat(240)}.txt`), false, 'not with another extension');
    });

    it('does not pair a copy with a longer note whose name would have fitted', () => {
        const copy = conflictCopyPath('Plan.md', 'laptop', when);
        assert.equal(isConflictCopyOf(copy, 'Plan for 2027.md'), false);
    });
});

describe('isWithin / replacePrefix', () => {
    it('matches a folder and what is inside it, not siblings sharing a prefix', () => {
        assert.equal(isWithin('Projects', 'Projects'), true);
        assert.equal(isWithin('Projects/a.md', 'Projects'), true);
        assert.equal(isWithin('Projects old/a.md', 'Projects'), false);
    });

    it('re-roots a path under a renamed folder', () => {
        assert.equal(replacePrefix('Projects/2026/a.md', 'Projects', 'Work'), 'Work/2026/a.md');
        assert.equal(replacePrefix('Projects', 'Projects', 'Work'), 'Work');
    });
});

describe('mediaTypeOf', () => {
    it('gives Drive a real type for common attachments', () => {
        assert.equal(mediaTypeOf('assets/Photo.JPG'), 'image/jpeg');
        assert.equal(mediaTypeOf('clips/demo.mov'), 'video/quicktime');
        assert.equal(mediaTypeOf('audio/memo.m4a'), 'audio/mp4');
        assert.equal(mediaTypeOf('docs/report.pdf'), 'application/pdf');
    });

    it('falls back to a generic type for unknown or missing extensions', () => {
        assert.equal(mediaTypeOf('data/blob.xyz'), 'application/octet-stream');
        assert.equal(mediaTypeOf('Makefile'), 'application/octet-stream');
        assert.equal(mediaTypeOf('.hidden'), 'application/octet-stream');
    });
});

describe('conflictCopyOriginal', () => {
    it('finds the note a conflict copy was made from', () => {
        const copy = conflictCopyPath('Notes/Plan.md', 'laptop', new Date(2026, 8, 30, 14, 5));
        assert.equal(conflictCopyOriginal(copy), 'Notes/Plan.md');
    });

    it('copes with a numbered copy and a device name with parentheses', () => {
        assert.equal(conflictCopyOriginal('Plan (conflict 2026-09-30 1405 from Work (old)) 2.md'), 'Plan.md');
    });

    it('works without a device name or an extension', () => {
        assert.equal(conflictCopyOriginal('Folder/README (conflict 2026-09-30 1405)'), 'Folder/README');
    });

    it('returns null for an ordinary file', () => {
        assert.equal(conflictCopyOriginal('Notes/Plan (draft).md'), null);
        assert.equal(conflictCopyOriginal('(conflict 2026-09-30 1405).md'), null);
    });
});

describe('checkExcludePatterns', () => {
    it('accepts ordinary patterns', () => {
        assert.equal(checkExcludePatterns(['Private/', '**/*.pdf', '']), undefined);
    });

    it('explains patterns that would not match what they look like', () => {
        assert.match(checkExcludePatterns(['Private\\Notes'])!, /use \//);
        assert.match(checkExcludePatterns(['/Private'])!, /leading \//);
        assert.match(checkExcludePatterns(['./Private'])!, /\.\//);
        assert.match(checkExcludePatterns(['**'])!, /whole vault/);
    });
});
