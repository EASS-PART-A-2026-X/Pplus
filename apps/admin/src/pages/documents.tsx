/**
 * Receipts, shipments, adjustments and transfers: the lists and the one document editor. The code lives in
 * src/features/documents/ (list.tsx, editor.tsx, lines.tsx, extras.tsx, logic.ts).
 */
import { DocumentsList } from '@/features/documents/list';

export { DocumentPage, NewDocumentPage } from '@/features/documents/editor';
export { StatusChip } from '@/features/documents/shared';

export const ReceiptsPage = () => <DocumentsList kind="receipt" />;
export const ShipmentsPage = () => <DocumentsList kind="shipment" />;
export const AdjustmentsPage = () => <DocumentsList kind="adjustment" />;
export const TransfersPage = () => <DocumentsList kind="transfer" />;
