import { defineScreen } from '../types';

export const itemsFlags = defineScreen({
  key: 'items',
  name: 'Items list & new item',
  paths: ['/items', '/items/new'],
  flags: [],
});
