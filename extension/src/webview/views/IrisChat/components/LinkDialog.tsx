import clsx from 'clsx';
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@webview/components';
import buttonStyles from '@webview/components/Button/Button.module.css';

import styles from './LinkDialog.module.css';

export interface LinkDialogProps {
    url: string;
    isOpen: boolean;
    onClose: () => void;
}

/** Shows the full address of a link in an Iris answer before the student opens it. */
export function LinkDialog({ url, isOpen, onClose }: LinkDialogProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();

    useEffect(() => {
        if (isOpen) {
            dialogRef.current?.showModal();
        }
    }, [isOpen]);

    if (!isOpen) {
        return null;
    }

    return createPortal(
        <dialog ref={dialogRef} className={styles.dialog} aria-labelledby={titleId} onClose={onClose}>
            <p id={titleId} className={styles.title}>Open external link?</p>
            <p className={styles.url}>{url}</p>
            <div className={styles.actions}>
                <Button variant="secondary" onClick={onClose}>Cancel</Button>
                {/* An anchor, because VS Code blocks window.open in a webview but opens clicked anchors. */}
                <a
                    className={clsx(buttonStyles.btn, buttonStyles.btnPrimary, styles.open)}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={onClose}
                >
                    Open link
                </a>
            </div>
        </dialog>,
        document.body,
    );
}
