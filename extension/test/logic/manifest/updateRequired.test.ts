import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8')) as {
    publisher: string;
    name: string;
    contributes: {
        views: Record<string, { id: string; when?: string }[]>;
        viewsWelcome: { view: string; contents: string }[];
    };
};

const views = Object.values(manifest.contributes.views).flat();

describe('the view for an extension that is too old', () => {
    it('replaces every other view', () => {
        for (const view of views) {
            if (view.id === 'artemis.updateRequiredView') {
                expect(view.when).toBe('iris:updateRequired');
            } else {
                expect(view.when, view.id).toContain('!iris:updateRequired');
            }
        }
    });

    it('links the page of this extension and the way to another server', () => {
        const contents = manifest.contributes.viewsWelcome.find(w => w.view === 'artemis.updateRequiredView')?.contents ?? '';
        const argument = encodeURIComponent(JSON.stringify([`${manifest.publisher}.${manifest.name}`]));
        expect(contents).toContain(`(command:extension.open?${argument})`);
        expect(contents).toContain('(command:artemis.setServerUrl)');
    });
});
