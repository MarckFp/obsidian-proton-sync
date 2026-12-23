import { ALWAYS_EXCLUDED, codeExclusions, configExclusions } from '../settings';

/**
 * Path handling for the vault side of the sync.
 *
 * Vault paths are `/`-separated, relative to the vault root, with no leading
 * slash — the form Obsidian's `Vault` API uses everywhere. Keeping that the
 * only representation in the engine avoids a class of bug where a path
 * round-trips through the OS separator and stops matching its own sync record.
 */

export function parentPath(path: string): string {
    const index = path.lastIndexOf('/');
    return index === -1 ? '' : path.slice(0, index);
}

export function basename(path: string): string {
    const index = path.lastIndexOf('/');
    return index === -1 ? path : path.slice(index + 1);
}

export function joinPath(parent: string, name: string): string {
    return parent === '' ? name : `${parent}/${name}`;
}

/** Every ancestor of a path, root first, excluding the path itself. */
export function ancestorPaths(path: string): string[] {
    const segments = path.split('/').slice(0, -1);
    const ancestors: string[] = [];
    let current = '';
    for (const segment of segments) {
        current = current === '' ? segment : `${current}/${segment}`;
        ancestors.push(current);
    }
    return ancestors;
}

/**
 * Whether a name from Drive can be one segment of a vault path, on every
 * device the vault might sync to.
 *
 * Names on Drive are end-to-end encrypted, so Proton's servers cannot check
 * them, and the SDK only checks their length: anyone who can write to the
 * folder can give a file or folder any name at all. `..`, or a name with a
 * `/` in it, would make a path that leads out of the vault, or around the
 * exclusions that keep code out of a shared one. `\` separates segments on
 * Windows, which also drops a segment's trailing dots and spaces, so a name
 * made only of dots and spaces is no safer there; and Node refuses NUL in a
 * path. A name like these could not be written on every device anyway.
 */
export function isSafeName(name: string): boolean {
    return name !== '' && !/^[. ]+$/.test(name) && !/[/\\\0]/.test(name);
}

/**
 * Whether a vault path stays inside the vault once the operating system
 * resolves it: relative, and with no segment that is empty, `.` or `..`. On
 * Windows, where `\` separates segments too, a segment's trailing dots and
 * spaces are dropped, and `C:` names a drive, none made only of dots and
 * spaces, and no drive. The last check before anything touches the disk; see
 * {@link isSafeName} for where names from Drive are checked first.
 */
export function staysInVault(path: string, windows: boolean): boolean {
    if (path === '') {
        return true;
    }
    if (path.includes('\0') || (windows && /^[a-z]:/i.test(path))) {
        return false;
    }
    const outside = windows ? /^[. ]*$/ : /^\.{0,2}$/;
    return path.split(windows ? /[\\/]/ : '/').every((segment) => !outside.test(segment));
}

/**
 * A path as a case-insensitive filesystem, and Windows, would take it: letter
 * case folded, and each segment's trailing dots and spaces dropped, as Windows
 * drops them. There `.Obsidian/plugins./x` is the same folder as
 * `.obsidian/plugins/x`, so an exclusion that keeps code out must catch both;
 * see {@link PathFilter}.
 *
 * Folded generously, since a key that merges too much only excludes more:
 * compatibility forms are unified (`ſ` is `s`), case goes through upper case
 * first (`ı` is `i`), and characters some filesystems ignore are dropped.
 */
export function aliasKey(path: string): string {
    return path
        .split('/')
        .map((segment) =>
            segment
                .normalize('NFKC')
                .replace(IGNORABLE, '')
                .toUpperCase()
                .toLowerCase()
                .replace(/[. ]+$/, ''),
        )
        .join('/');
}

/** Zero-width and direction marks, which macOS has ignored in names. */
const IGNORABLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/**
 * Shaped like a Windows short (8.3) name, `OBSIDI~1` or `NOTES~2.MD`, which
 * Windows resolves to whatever long name it was generated for. A file synced
 * under such a name could land inside a folder the exclusions keep out.
 */
export function isShortNameAlias(segment: string): boolean {
    return /^[^.~]{1,6}~\d{1,6}(\.[^.]{1,3})?$/.test(segment);
}

/** True when `path` is `folder` itself or anything below it. */
export function isWithin(path: string, folder: string): boolean {
    return folder === '' || path === folder || path.startsWith(`${folder}/`);
}

/** Re-root a path that sits within `fromFolder` under `toFolder` instead. */
export function replacePrefix(path: string, fromFolder: string, toFolder: string): string {
    return path === fromFolder ? toFolder : `${toFolder}${path.slice(fromFolder.length)}`;
}

/**
 * A name as Obsidian spells it in the vault: Unicode NFC, with non-breaking
 * spaces made plain, as its `normalizePath` does.
 *
 * Drive keeps names byte for byte, so the same title can be stored there
 * decomposed (NFD, as macOS hands names out) or with a non-breaking space.
 * The vault can only hold Obsidian's spelling, so a Drive name spelled
 * otherwise would never match its own file, and the sync would upload a twin.
 * Such a node is renamed on Drive to this spelling, which looks the same.
 */
export function vaultSpelling(name: string): string {
    return name.normalize('NFC').replace(/[\u00A0\u202F]/g, ' ');
}

/** Device names Windows reserves, with or without an extension: `aux.md` is not a file it can create. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
/**
 * Whether Windows refuses a character in a name: control characters and
 * `< > : " | ? *`. `:` would write to a hidden stream of another file instead.
 */
function windowsForbids(char: string): boolean {
    return char.charCodeAt(0) < 32 || '<>:"|?*'.includes(char);
}

/**
 * A name Windows can store in place of `name`, or null when `name` is fine
 * there as it is.
 *
 * Drive, Linux, Android and macOS take names Windows cannot: `aux.md`, which
 * it reserves for a device; `Meeting 10:30.md`, where `:` would write to a
 * hidden stream of a file called `Meeting 10`; and `note.`, whose trailing dot
 * it drops, so the file would land on `note` and overwrite it. A Windows
 * device renames such a file on Drive to the name returned here, numbered by
 * `n` when that is taken, so every device then syncs it under a name all of
 * them can store. Forbidden characters become `-`, trailing dots and spaces
 * go, and the suffix says why the name changed.
 */
export function windowsName(name: string, n = 1): string | null {
    const reserved = WINDOWS_RESERVED.test(name.split('.')[0].trimEnd());
    if (!reserved && ![...name].some(windowsForbids) && !/[. ]$/.test(name)) {
        return null;
    }
    const cleaned = [...name]
        .map((char) => (windowsForbids(char) ? '-' : char))
        .join('')
        .replace(/[. ]+$/, '');
    // A reserved name is the part before the first dot, so the suffix goes
    // there: `com1.tar (renamed…).gz` would still start with `com1.` and be
    // renamed again on every pass.
    const dot = reserved ? cleaned.indexOf('.') : -1;
    const { stem, extension } =
        dot > 0 ? { stem: cleaned.slice(0, dot), extension: cleaned.slice(dot) } : splitExtension(cleaned);
    return `${stem || 'unnamed'} (renamed for Windows${n === 1 ? '' : ` ${n}`})${extension}`;
}

/**
 * What keeps some devices from storing a name, or null when every device can.
 *
 * The same rules as {@link windowsName}, and they matter beyond Windows:
 * Android keeps vaults in shared storage, which refuses the same characters,
 * so a note named `What?.md` on a Mac or Linux uploads fine and then cannot
 * be written on the phone.
 */
export type NameProblem =
    | { kind: 'characters'; characters: string[] }
    | { kind: 'trailing' }
    | { kind: 'reserved' };

export function nameProblem(name: string): NameProblem | null {
    const characters = [...new Set([...name].filter(windowsForbids))];
    if (characters.length > 0) {
        return { kind: 'characters', characters };
    }
    if (/[. ]$/.test(name)) {
        return { kind: 'trailing' };
    }
    return WINDOWS_RESERVED.test(name.split('.')[0].trimEnd()) ? { kind: 'reserved' } : null;
}

/**
 * The shallowest part of a path, folder or file, whose name not every device
 * can store; see {@link nameProblem}. Null when the whole path is fine.
 */
export function unportablePrefix(path: string): string | null {
    return [...ancestorPaths(path), path].find((prefix) => nameProblem(basename(prefix)) !== null) ?? null;
}

/**
 * A name every device can store, for the user to rename a file or folder to:
 * like {@link windowsName}, without the suffix, since the user chose it.
 */
export function portableName(name: string): string {
    const cleaned = [...name]
        .map((char) => (windowsForbids(char) ? '-' : char))
        .join('')
        .replace(/[. ]+$/, '');
    if (cleaned === '') {
        return 'unnamed';
    }
    // Windows reserves `aux` whatever follows the first dot: `aux.md`, `aux.tar.gz`.
    const [first, ...rest] = cleaned.split('.');
    return WINDOWS_RESERVED.test(first.trimEnd()) ? [`${first}_`, ...rest].join('.') : cleaned;
}

/** Whether Windows cannot store a vault path as it is: some name in it would need {@link windowsName}. */
export function needsWindowsName(path: string): boolean {
    return path.split('/').some((segment) => windowsName(segment) !== null);
}

export function splitExtension(path: string): { stem: string; extension: string } {
    const name = basename(path);
    const dot = name.lastIndexOf('.');
    if (dot <= 0) {
        return { stem: path, extension: '' };
    }
    return { stem: path.slice(0, path.length - (name.length - dot)), extension: name.slice(dot) };
}

/**
 * Decides which vault paths take part in the sync.
 *
 * Built once per settings change rather than per path, because the exclusion
 * list is consulted for every file in the vault on every full reconciliation.
 */
export class PathFilter {
    /**
     * The plugin's own exclusions: matched against {@link aliasKey}, so that
     * no other spelling of an excluded path, such as `.Obsidian/plugins` on a
     * filesystem that ignores letter case, gets past the ones that keep code
     * out of a shared vault.
     */
    private readonly builtIn: RegExp[];
    private readonly configAlias: string;
    /** The user's own patterns, matched as written. */
    private readonly user: RegExp[];

    constructor(
        userPatterns: string[],
        syncObsidianConfig: boolean,
        private readonly configDir: string,
        pluginDir: string | null = null,
        /** The vault is shared with others: never sync config that runs code; see {@link codeExclusions}. */
        sharedWithOthers = false,
    ) {
        const patterns = [...ALWAYS_EXCLUDED, ...configExclusions(configDir, pluginDir)];
        if (!syncObsidianConfig) {
            patterns.push(`${configDir}/**`, configDir);
        }
        if (sharedWithOthers) {
            patterns.push(...codeExclusions(configDir));
        }
        this.builtIn = patterns.map((pattern) => globToRegExp(aliasKey(pattern)));
        this.configAlias = aliasKey(configDir);
        this.user = userPatterns
            .map((p) => p.trim())
            .filter(Boolean)
            .map(globToRegExp);
    }

    /** Whether the path lives in the vault's config folder. */
    isConfigPath(path: string): boolean {
        return path === this.configDir || path.startsWith(`${this.configDir}/`);
    }

    isExcluded(path: string): boolean {
        const alias = aliasKey(path);
        return (
            this.builtIn.some((matcher) => matcher.test(alias)) ||
            this.reachesByShortName(alias) ||
            this.user.some((matcher) => matcher.test(path))
        );
    }

    /**
     * A short-name segment where it could stand for the config folder or
     * something in it: at the top of the vault, or anywhere inside the config
     * folder. Excluded on every device, so all of them agree on what syncs.
     */
    private reachesByShortName(alias: string): boolean {
        const segments = alias.split('/');
        if (isShortNameAlias(segments[0])) {
            return true;
        }
        return isWithin(alias, this.configAlias) && segments.some(isShortNameAlias);
    }

    /** True when the path itself, or any folder above it, is excluded. */
    isExcludedWithAncestors(path: string): boolean {
        if (this.isExcluded(path)) {
            return true;
        }
        return ancestorPaths(path).some((ancestor) => this.isExcluded(ancestor));
    }
}

/**
 * Translate a glob to a regular expression.
 *
 * Supports the subset users reach for in an ignore list: `*` within a segment,
 * `**` across segments, `?` for one character, and a trailing `/` to mean "this
 * folder and everything under it".
 */
function globToRegExp(pattern: string): RegExp {
    const normalized = pattern.endsWith('/') ? `${pattern}**` : pattern;
    let source = '';

    for (let i = 0; i < normalized.length; i++) {
        const char = normalized[i];
        if (char === '*') {
            if (normalized[i + 1] === '*') {
                // `a/**` should also match `a` itself, so the preceding
                // separator is folded into the optional group.
                if (source.endsWith('/')) {
                    source = `${source.slice(0, -1)}(?:/.*)?`;
                } else {
                    source += '.*';
                }
                i++;
                if (normalized[i + 1] === '/') {
                    i++;
                }
            } else {
                source += '[^/]*';
            }
            continue;
        }
        if (char === '?') {
            source += '[^/]';
            continue;
        }
        source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }

    return new RegExp(`^${source}$`);
}

/**
 * Name for the copy written when a conflict cannot be merged away.
 *
 * The device name and timestamp are in the filename because that is the only
 * place they survive: the file has to be recognisable months later, from any
 * device, without consulting the plugin's own state.
 *
 * The name is capped so that writing it cannot fail on the filesystem's own
 * limit — see {@link NAME_MAX_BYTES}. The suffix and the extension are what
 * makes the copy recognisable, so the stem is what gives way. The device
 * name is kept whole when the note's name still fits beside it, and cut to
 * {@link MAX_DEVICE_BYTES} only when it does not.
 */
export function conflictCopyPath(path: string, deviceName: string, when: Date): string {
    const { stem, extension } = splitExtension(path);
    const stamp = formatConflictTimestamp(when);
    const tailFor = (device: string) => ` (conflict ${device ? `${stamp} from ${device}` : stamp})${extension}`;
    const fullDevice = sanitiseForFilename(deviceName);
    const fits = byteLength(basename(stem)) + byteLength(tailFor(fullDevice)) <= NAME_MAX_BYTES - DEDUPE_RESERVE_BYTES;
    const tail = tailFor(fits ? fullDevice : truncateToBytes(fullDevice, MAX_DEVICE_BYTES));
    const room = NAME_MAX_BYTES - byteLength(tail) - DEDUPE_RESERVE_BYTES;
    const name = truncateToBytes(basename(stem), Math.max(room, MIN_STEM_BYTES));
    return joinPath(parentPath(stem), `${name}${tail}`);
}

/**
 * Longest a single name may be, in bytes, on the filesystems Obsidian runs on:
 * `NAME_MAX` is 255 on ext4, APFS, F2FS and XFS. NTFS counts UTF-16 characters
 * rather than bytes, so a byte limit is the stricter of the two and is what this
 * uses — the same number, one rule.
 */
export const NAME_MAX_BYTES = 255;

/** Room left for the ` 2`, ` 3`… {@link SyncEngine} appends when a copy name is taken. */
const DEDUPE_RESERVE_BYTES = 8;

/** How much of the device name a copy keeps when the note's own name leaves too little room for all of it. */
const MAX_DEVICE_BYTES = 32;

/** Never shorten a stem to nothing, even when the device name alone nearly fills the name. */
const MIN_STEM_BYTES = 8;

const utf8 = new TextEncoder();

function byteLength(value: string): number {
    return utf8.encode(value).length;
}

/**
 * `value` cut to at most `maxBytes` of UTF-8, on a character boundary so the
 * result is still valid text.
 */
function truncateToBytes(value: string, maxBytes: number): string {
    if (byteLength(value) <= maxBytes) {
        return value;
    }
    let used = 0;
    let out = '';
    // Iterating the string yields whole code points, so a surrogate pair is
    // never split down the middle.
    for (const char of value) {
        const size = byteLength(char);
        if (used + size > maxBytes) {
            break;
        }
        out += char;
        used += size;
    }
    return out;
}


function formatConflictTimestamp(when: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return (
        `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ` +
        `${pad(when.getHours())}${pad(when.getMinutes())}`
    );
}

/** Strip characters that are illegal in a filename on Windows, macOS or Linux. */
function sanitiseForFilename(value: string): string {
    return value.replace(/[\\/:*?"<>|]/g, '-').trim();
}

/**
 * `(conflict 2026-09-30 1412 from laptop)` as written by
 * {@link conflictCopyPath}, plus the ` 2`, ` 3`… that the engine adds when
 * that name is already taken. The device name may contain anything but a path
 * separator, parentheses included, so the match is anchored on the timestamp.
 */
const CONFLICT_SUFFIX = / \(conflict \d{4}-\d{2}-\d{2} \d{4}(?: from [^/]*)?\)(?: \d+)?$/;

/** The note a conflict copy was made from, or null when `path` is not a conflict copy. */
export function conflictCopyOriginal(path: string): string | null {
    const { stem, extension } = splitExtension(path);
    const match = CONFLICT_SUFFIX.exec(stem);
    if (!match || match.index === 0 || stem.lastIndexOf('/') >= match.index) {
        return null;
    }
    return `${stem.slice(0, match.index)}${extension}`;
}

/**
 * Whether `copy` is a conflict copy of `note`. Besides the plain case, it
 * recognises a copy of a note whose name was too long to keep whole beside
 * the suffix: {@link conflictCopyPath} then cut the name, and
 * {@link conflictCopyOriginal} can only give the cut one back.
 */
export function isConflictCopyOf(copy: string, note: string): boolean {
    const original = conflictCopyOriginal(copy);
    if (original === null || original === note) {
        return original === note;
    }
    if (conflictCopyOriginal(note) !== null) {
        // Another copy, or `copy` itself, whose name also starts with the cut one.
        return false;
    }
    const cut = splitExtension(original);
    const whole = splitExtension(note);
    if (parentPath(copy) !== parentPath(note) || cut.extension !== whole.extension) {
        return false;
    }
    const cutName = basename(cut.stem);
    const noteName = basename(whole.stem);
    const tail = basename(copy).slice(cutName.length);
    // Only a name that could not have fitted beside the suffix was cut.
    return (
        noteName.length > cutName.length &&
        noteName.startsWith(cutName) &&
        byteLength(noteName) + byteLength(tail) > NAME_MAX_BYTES - DEDUPE_RESERVE_BYTES
    );
}

/**
 * A reason the exclusion list will not do what it looks like it does, or
 * undefined when it is fine. Shown under the setting as the user types.
 */
export function checkExcludePatterns(patterns: string[]): string | undefined {
    for (const raw of patterns) {
        const pattern = raw.trim();
        if (pattern === '') {
            continue;
        }
        if (pattern.includes('\\')) {
            return `"${pattern}": use / between folders, even on Windows.`;
        }
        if (pattern.startsWith('/')) {
            return `"${pattern}": patterns are relative to the vault, so drop the leading /.`;
        }
        if (pattern.startsWith('./')) {
            return `"${pattern}": patterns are relative to the vault already, so drop the ./.`;
        }
        if (/^\*+\/?$/.test(pattern) || pattern === '**/*') {
            return `"${pattern}" would exclude the whole vault.`;
        }
    }
    return undefined;
}
