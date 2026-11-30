import { defineScreen } from '../types';

export const docEditorFlags = defineScreen({
  key: 'doc-editor',
  name: 'Document editor',
  paths: ['/receipts/new', '/shipments/new', '/adjustments/new', '/transfers/new', '/documents/'],
  flags: [],
});
