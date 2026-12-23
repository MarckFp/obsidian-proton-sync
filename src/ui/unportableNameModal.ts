import { App, Modal, Notice, Setting } from 'obsidian';

import { basename, nameProblem, portableName, type NameProblem } from '../sync/paths';

/**
 * Notes and folders whose names Windows and Android cannot store, offered a
 * rename to a name they can.
 *
 * Obsidian lets a Mac, Linux or iOS user call a note `What?.md`, and Drive
 * keeps it. But a Windows device has to rename it on Drive, and an Android
 * one, whose vault sits in shared storage, cannot write it and fails to
 * download it on every pass. Renaming it where it was made fixes it for all.
 */
export class UnportableNameModal extends Modal {
    constructor(
        app: App,
        private readonly paths: string[],
        /** Rename every path to its suggested name; resolves once done. */
        private readonly rename: (paths: string[]) => Promise<void>,
    ) {
        super(app);
    }

    override onOpen(): void {
        const { contentEl, paths } = this;
        const single = paths.length === 1;
        this.setTitle(single ? `"${basename(paths[0])}" won't sync to every device` : "Some names won't sync to every device");

        contentEl.createEl('p', {
            text:
                (single ? `Its name ${describe(nameProblem(basename(paths[0])))}. ` : '') +
                "Windows and Android don't allow such names. A Windows device renames it on Proton Drive, " +
                "and an Android one can't download it at all.",
        });

        const list = contentEl.createEl('ul');
        for (const path of paths.slice(0, MAX_LISTED)) {
            const name = basename(path);
            const item = list.createEl('li');
            item.createSpan({ text: `${name} → ${portableName(name)}` });
            if (!single) {
                item.createSpan({ cls: 'proton-drive-sync-muted', text: ` (${describe(nameProblem(name))})` });
            }
        }
        if (paths.length > MAX_LISTED) {
            list.createEl('li', { cls: 'proton-drive-sync-muted', text: `and ${paths.length - MAX_LISTED} more` });
        }

        contentEl.createEl('p', {
            cls: 'proton-drive-sync-muted',
            text: 'Renaming updates the links to it, and every device follows the new name.',
        });

        new Setting(contentEl)
            .addButton((button) => button.setButtonText(single ? 'Keep the name' : 'Keep the names').onClick(() => this.close()))
            .addButton((button) =>
                button
                    .setButtonText(single ? 'Rename' : 'Rename all')
                    .setCta()
                    .onClick(async () => {
                        button.setDisabled(true);
                        try {
                            await this.rename(paths);
                            this.close();
                        } catch (error) {
                            new Notice(`Could not rename: ${error instanceof Error ? error.message : String(error)}`);
                            button.setDisabled(false);
                        }
                    }),
            );
    }

    override onClose(): void {
        this.contentEl.empty();
    }
}

/** More than this many and the list ends with "and N more". */
const MAX_LISTED = 10;

/** "has ?", "ends with a dot or a space"… as the reason follows "Its name". */
function describe(problem: NameProblem | null): string {
    switch (problem?.kind) {
        case 'characters':
            return `has ${problem.characters.map(quote).join(' ')}`;
        case 'trailing':
            return 'ends with a dot or a space';
        case 'reserved':
            return 'is one Windows reserves for a device';
        default:
            return 'is fine';
    }
}

/** A character as the user can see it: control characters have no glyph. */
function quote(char: string): string {
    return char.charCodeAt(0) < 32 ? `U+${char.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}` : char;
}
