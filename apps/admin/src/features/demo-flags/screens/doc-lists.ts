import { defineScreen } from '../types';

export const docListsFlags = defineScreen({
  key: 'doc-lists',
  name: 'Document lists',
  paths: ['/receipts', '/shipments', '/adjustments', '/transfers'],
  flags: [],
});
