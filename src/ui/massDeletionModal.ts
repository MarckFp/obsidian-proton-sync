import { type App, Modal, Setting } from 'obsidian';

import type { PlannedDeletions } from '../sync/engine/types';

/**
 * Before a sync that would delete a large share of the synced files: go ahead,
 * or pause syncing to look first. Closing the dialog any other way pauses too,
 * since that is the choice that can be undone.
 */
export class MassDeletionModal extends Modal {
    private decided = false;

    constructor(
        app: App,
        private readonly deletions: PlannedDeletions,
        private readonly resolve: (goAhead: boolean) => void,
    ) {
        super(app);
    }

    override onOpen(): void {
        const { inVault, onDrive, recorded } = this.deletions;
        this.setTitle('Delete many files?');
        const lines: string[] = [];
        if (onDrive > 0) {
            lines.push(`${count(onDrive)} of ${recorded} are gone from this vault and would be deleted from Proton Drive.`);
        }
        if (inVault > 0) {
            lines.push(`${count(inVault)} of ${recorded} are gone from Proton Drive and would be deleted from this vault.`);
        }
        for (const line of lines) {
            this.contentEl.createEl('p', { text: line });
        }
        this.contentEl.createEl('p', {
            text:
                'If you deleted them, go ahead; deleted files go to the trash. If not, a folder may have gone ' +
                'missing or not be mounted: pause, check, and resume syncing when the files are back.',
        });
        new Setting(this.contentEl)
            .addButton((button) => button.setButtonText('Pause syncing').onClick(() => this.decide(false)))
            .addButton((button) =>
                button
                    .setButtonText('Delete them')
                    .setDestructive()
                    .onClick(() => this.decide(true)),
            );
    }

    override onClose(): void {
        this.contentEl.empty();
        if (!this.decided) {
            this.decided = true;
            this.resolve(false);
        }
    }

    private decide(goAhead: boolean): void {
        this.decided = true;
        this.resolve(goAhead);
        this.close();
    }
}

function count(n: number): string {
    return n === 1 ? '1 file' : `${n} files`;
}
