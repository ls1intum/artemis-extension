import FileText from 'lucide-react/dist/esm/icons/file-text';
import HelpCircle from 'lucide-react/dist/esm/icons/help-circle';
import Video from 'lucide-react/dist/esm/icons/video';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { IrisCitation, IrisCitationMeta } from '@shared/irisCitations';
import { citationKind, citationLabel, citationLocation } from '@shared/irisCitations';

import styles from './CitationChip.module.css';
import type { CitationGroup } from './citationMarkdown';

/**
 * Three icons: slides, video, FAQ. `FileText` and `HelpCircle` are the ones the
 * rest of the webview already uses (`iconMap.ts`); lecture material without a
 * page or timestamp shows as a document too.
 */
const ICONS = { slide: FileText, source: FileText, video: Video, faq: HelpCircle } as const;

/** Gap between the chip and its popover, and the popover's minimum distance to the view's edges. */
const GAP = 4;
const MARGIN = 8;
const MAX_WIDTH = 320;

interface CitationChipProps {
    group: CitationGroup;
    /** Unit titles for the message; looked up by lecture unit id. */
    meta: IrisCitationMeta[] | undefined;
}

/**
 * An inline source reference in an Iris answer: an icon, the citation's
 * keyword and, for adjacent citations, a "+N" count. Clicking it opens a small
 * popover listing every citation in the group with its summary, then
 * lecture, unit, and slide or video position.
 *
 * Click rather than hover: the chat lives in a narrow sidebar and in Theia,
 * where a hover card is hard to reach with a keyboard or touch and clips at the
 * view's edge. The popover is portalled and fixed-positioned so the message
 * list's overflow cannot cut it off, and it closes on outside click, Escape,
 * scroll and resize rather than drifting away from its chip.
 */
export function CitationChip({ group, meta }: CitationChipProps) {
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
    const chipRef = useRef<HTMLButtonElement>(null);
    const popoverRef = useRef<HTMLDivElement>(null);
    const popoverId = useId();

    const first = group.citations[0];
    const Icon = ICONS[citationKind(first)];
    const label = citationLabel(first);
    const more = group.citations.length - 1;
    const metaById = useMemo(() => new Map((meta ?? []).map((entry) => [entry.entityId, entry])), [meta]);
    const width = Math.min(MAX_WIDTH, window.innerWidth - 2 * MARGIN);

    // Placed after the popover has rendered (hidden) so its real height decides
    // whether it fits below the chip or has to flip above it.
    useLayoutEffect(() => {
        if (!open) { setPosition(null); return; }
        const anchor = chipRef.current?.getBoundingClientRect();
        const height = popoverRef.current?.offsetHeight ?? 0;
        if (!anchor) { return; }
        const below = anchor.bottom + GAP;
        const above = anchor.top - GAP - height;
        const fitsBelow = below + height <= window.innerHeight - MARGIN;
        setPosition({
            top: fitsBelow || above < MARGIN ? below : above,
            left: Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - width - MARGIN)),
        });
    }, [open, width]);

    useEffect(() => {
        if (!open) { return; }
        const close = () => setOpen(false);
        const onPointerDown = (event: MouseEvent) => {
            const target = event.target as Node;
            if (chipRef.current?.contains(target) || popoverRef.current?.contains(target)) { return; }
            close();
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') { return; }
            event.stopPropagation();
            close();
            chipRef.current?.focus();
        };
        const onScroll = (event: Event) => {
            if (popoverRef.current?.contains(event.target as Node)) { return; }
            close();
        };
        document.addEventListener('mousedown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', close);
        return () => {
            document.removeEventListener('mousedown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('scroll', onScroll, true);
            window.removeEventListener('resize', close);
        };
    }, [open]);

    const ariaLabel = `Source: ${label}${more > 0 ? ` and ${more} more` : ''}`;

    return (
        <>
            <button
                ref={chipRef}
                type="button"
                className={styles.chip}
                aria-label={ariaLabel}
                aria-expanded={open}
                aria-controls={open ? popoverId : undefined}
                aria-haspopup="dialog"
                onClick={() => setOpen((value) => !value)}
            >
                <Icon size={11} aria-hidden="true" className={styles.icon} />
                <span className={styles.label}>{label}</span>
                {more > 0 && <span className={styles.count}>+{more}</span>}
            </button>
            {open && createPortal(
                <div
                    ref={popoverRef}
                    id={popoverId}
                    role="dialog"
                    aria-label={group.citations.length > 1 ? 'Sources' : 'Source'}
                    className={styles.popover}
                    style={{
                        width,
                        top: position?.top ?? 0,
                        left: position?.left ?? 0,
                        visibility: position ? 'visible' : 'hidden',
                    }}
                >
                    {group.citations.map((citation, index) => (
                        <CitationDetails
                            key={index}
                            citation={citation}
                            meta={citation.type === 'L' ? metaById.get(Number(citation.entityId)) : undefined}
                        />
                    ))}
                </div>,
                document.body,
            )}
        </>
    );
}

function CitationDetails({ citation, meta }: { citation: IrisCitation; meta: IrisCitationMeta | undefined }) {
    const Icon = ICONS[citationKind(citation)];
    const location = citationLocation(citation);
    const unit = meta?.lectureUnitTitle?.trim();
    const lecture = meta?.lectureTitle?.trim();

    return (
        <div className={styles.entry} data-testid="citation-entry">
            <div className={styles.entryHeader}>
                <Icon size={13} aria-hidden="true" className={styles.icon} />
                <span className={styles.entryTitle}>{citationLabel(citation)}</span>
            </div>
            {citation.summary && <p className={styles.summary}>{citation.summary}</p>}
            {(unit || location || lecture || citation.type === 'F') && (
                <dl className={styles.meta}>
                    {citation.type === 'F' && (<><dt>Source</dt><dd>FAQ</dd></>)}
                    {lecture && (<><dt>Lecture</dt><dd>{lecture}</dd></>)}
                    {unit && (<><dt>Unit</dt><dd>{unit}</dd></>)}
                    {location && (<><dt>{location.label}</dt><dd>{location.value}</dd></>)}
                </dl>
            )}
        </div>
    );
}
